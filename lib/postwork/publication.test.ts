import {describe, expect, test} from 'bun:test'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {probeVideo} from '../assemble.ts'
import {removeHeld} from '../previous-output.ts'
import {POSTWORK_DEFAULTS, markerFile} from './config.ts'
import {fontFiles} from './credits.ts'
import {publicationSource, publicationVideo} from './publication.ts'

describe('publication export', () => {
    test('chooses the highest frame rate finished master, with explicit selection when requested', () => {
        const dir = mkdtempSync(join(tmpdir(), 'publication-source-'))
        try {
            for (const file of ['demo-finished.mp4', 'demo-48fps-finished.mp4', 'demo-60fps.mp4', 'demo-96fps-finished-published.mp4'])
                writeFileSync(join(dir, file), '')
            expect(publicationSource(dir, 'demo')).toBe(join(dir, 'demo-48fps-finished.mp4'))
            expect(publicationSource(dir, 'demo', 'demo-finished.mp4')).toBe(join(dir, 'demo-finished.mp4'))
            expect(() => publicationSource(dir, 'demo', 'demo-96fps-finished-published.mp4')).toThrow('finished master')
        } finally {
            removeHeld(dir)
        }
    })

    test.each([
        {rate: '48', fps: 48, opening: 1, fade: 0.25, frames: 180, cue: '00:00:02,000 --> 00:00:02,500'},
        {rate: '48', fps: 48, opening: 1, fade: 0, audio: 2, frames: 240, cue: '00:00:02,250 --> 00:00:02,750'},
        {rate: '30000/1001', fps: 30000 / 1001, opening: 1, fade: 0.25},
        {rate: '48', fps: 48, opening: 1.529, fade: 0, variableIntro: true, frames: 265, cue: '00:00:03,771 --> 00:00:04,271'},
        {rate: '48', fps: 48, opening: 1.529, fade: 0.1, variableIntro: true, frames: 260, cue: '00:00:03,667 --> 00:00:04,167', firstFrame: 164},
    ])('exports at $rate fps with a $opening s title and $fade s fade', async ({rate, fps, opening, fade, audio, variableIntro, frames, cue, firstFrame}) => {
        const dir = mkdtempSync(join(tmpdir(), 'publication-video-'))
        const master = join(dir, 'demo-48fps-finished.mp4')
        const intro = join(dir, 'intro.mp4')
        const subtitles = join(dir, 'main.srt')
        const ffmpeg = (...args: string[]) => {
            const result = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', ...args])
            if (result.exitCode !== 0) throw Error(result.stderr.toString())
            return result.stdout.toString()
        }
        try {
            writeFileSync(subtitles, '1\n00:00:00,250 --> 00:00:00,750\nMain\n')
            ffmpeg(
                '-f',
                'lavfi',
                '-i',
                `color=red:s=320x180:r=${rate}:d=1`,
                '-f',
                'lavfi',
                '-i',
                `sine=d=${audio ?? 1}`,
                '-i',
                subtitles,
                '-c:v',
                'libx264',
                '-vf',
                'setparams=range=limited:colorspace=bt709:color_trc=bt709:color_primaries=bt709',
                '-c:a',
                'aac',
                '-c:s',
                'mov_text',
                master,
            )
            if (variableIntro) {
                ffmpeg(
                    '-f',
                    'lavfi',
                    '-i',
                    'color=blue:s=160x120:r=30:d=1.333333',
                    '-c:v',
                    'libx264',
                    '-vf',
                    "setpts='if(lt(N,20),N,21+2*(N-20))'",
                    // Keep the 2 s VFR fixture's last packet duration stable across FFmpeg versions.
                    '-bf',
                    '0',
                    '-fps_mode',
                    'vfr',
                    intro,
                )
            } else {
                ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=160x120:r=24:d=1', '-c:v', 'libx264', '-vf', 'setparams=color_trc=iec61966-2-1', intro)
            }
            const marker = markerFile(POSTWORK_DEFAULTS.label.marker, dir)
            const done = await publicationVideo(master, intro, {
                label: POSTWORK_DEFAULTS.label,
                marker,
                intro: {file: intro, fade},
                credits: {...POSTWORK_DEFAULTS.credits, openingSeconds: opening, endSeconds: 1},
                lines: {opening: [{text: 'Title', size: 'title'}], end: [{text: 'Credits', size: 'normal'}]},
                creditFiles: {...fontFiles('', dir), marker},
            })
            expect(done).toBe(join(dir, 'demo-48fps-finished-published.mp4'))
            const info = await probeVideo(done)
            expect(info).toMatchObject({width: 320, height: 180, hasAudio: true})
            expect(info.fps).toBeCloseTo(fps, 8)
            if (frames !== undefined) expect(info.frames).toBe(frames)
            const colour = Bun.spawnSync([
                'ffprobe',
                '-v',
                'error',
                '-select_streams',
                'v:0',
                '-show_entries',
                'stream=color_range,color_space,color_transfer,color_primaries',
                '-of',
                'json',
                done,
            ])
            expect(JSON.parse(colour.stdout.toString()).streams).toEqual([
                {color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709'},
            ])
            const srt = ffmpeg('-i', done, '-map', '0:s:0', '-f', 'srt', 'pipe:1')
            expect(srt).toContain('Main')
            if (cue) expect(srt).toContain(cue)
            if (firstFrame) {
                const pixels = ffmpeg(
                    '-i',
                    done,
                    '-frames:v',
                    '2',
                    '-vf',
                    `select='eq(n,${firstFrame - 1})+eq(n,${firstFrame})',crop=4:4:10:120,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
                    '-f',
                    'null',
                    '-',
                )
                const luma = Array.from(pixels.matchAll(/YAVG=([\d.]+)/g), match => Number(match[1]))
                expect(luma).toHaveLength(2)
                expect(luma[0]).toBeLessThan(32)
                expect(luma[1]).toBeGreaterThan(50)
            }
        } finally {
            removeHeld(dir)
        }
    })
})
