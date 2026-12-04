import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {probeVideo} from '../assemble.ts'
import {finishFilter, finishVideo, MILD_FINISH, NEUTRAL_FINISH} from '../finish.ts'
import {parseSound, POSTWORK_DEFAULTS, postworkProblem} from './config.ts'
import {askedFinish} from './finish-plan.ts'
import {finishSetting} from './finish-settings.ts'
import {applyMix, changesSound, mixGraph} from './mix.ts'
import {fcpxml} from './resolve.ts'

// #1274: colour and sound of a finished video with ffmpeg, and the cut as a timeline for Resolve.
const dir = mkdtempSync(join(tmpdir(), 'postwork-finish-'))
afterAll(() => rmSync(dir, {recursive: true, force: true}))
const mix = POSTWORK_DEFAULTS.mix

describe('the colour', () => {
    test('a project without the new options is finished exactly as before', () => {
        expect(finishFilter(MILD_FINISH)).toBe(
            'colorlevels=rimin=0.025:gimin=0.025:bimin=0.025:rimax=0.98:gimax=0.98:bimax=0.98,eq=contrast=1.03:saturation=1.03,cas=strength=0.4',
        )
    })
    test('a preset, a LUT, exposure, temperature and a vignette each add their filter', () => {
        const filter = finishFilter({...NEUTRAL_FINISH, look: 'black-white', lut: '/x/my look.cube', exposure: 0.5, temperature: 0.4, vignette: 0.5})
        for (const part of ['exposure=exposure=0.5', 'colortemperature=temperature=5500', 'hue=s=0', 'lut3d=file=/x/my\\ look.cube', 'vignette=angle=0.450'])
            expect(filter).toContain(part)
    })
    test("what is asked is put into the project's finish; a sound alone leaves the picture", () => {
        expect(askedFinish(false, {look: 'warm'}).sharpen).toBe(MILD_FINISH.sharpen)
        expect(askedFinish(false, {}, {soundOnly: true})).toEqual(NEUTRAL_FINISH)
        expect(askedFinish({sharpen: 0.2}, {look: 'film'}, {plain: true}).sharpen).toBe(0)
        expect(() => askedFinish(false, {vignette: 3})).toThrow('vignette')
        expect(finishSetting(MILD_FINISH)).toBe(true)
        expect(finishSetting({...MILD_FINISH, look: 'warm', grain: 4, vignette: 0})).toEqual({look: 'warm', grain: 4})
    })
})

describe('the sound', () => {
    test('a sound is a file, a second and a volume', () => {
        expect(parseSound('input/a.wav@12.5')).toEqual({file: 'input/a.wav', at: 12.5, volume: 1})
        expect(parseSound('input/a.wav@3@0.5')).toEqual({file: 'input/a.wav', at: 3, volume: 0.5})
        expect(parseSound('input/a.wav')).toBeUndefined()
        expect(postworkProblem({mix: {sounds: ['x.wav']}})).toContain('sounds')
    })
    test('the song of a music video is never moved, and ducking needs something to duck under', () => {
        const song = {song: true, seconds: 10, clips: [], sounds: []}
        expect(() => mixGraph({...mix, musicOffset: 2}, song)).toThrow('timing does not move')
        expect(() => mixGraph({...mix, duck: true}, song)).toThrow('extra sounds')
        expect(() => mixGraph({...mix, duck: true}, {...song, song: false})).toThrow('--music')
        expect(changesSound(mix)).toBe(false)
    })
})

describe('the timeline for Resolve', () => {
    test('clips in their places, a gap of its length for a missing one, the song under them', () => {
        const xml = fcpxml({
            name: 'a & b',
            width: 1920,
            height: 1080,
            clips: [
                {id: 'slot-001', frameStart: 0, frames: 48, file: '/p/videos/slot-001.mp4', hasAudio: true},
                {id: 'slot-002', frameStart: 48, frames: 36},
                {id: 'slot-003', frameStart: 96, frames: 24, file: '/p/videos/slot-003.mp4'},
            ],
            song: {file: '/p/input/song.wav', seconds: 5},
        })
        expect(xml).toContain('name="a &amp; b"')
        expect(xml).toContain('<gap name="slot-002 not rendered" offset="2s" start="0s" duration="36/24s"/>')
        expect(xml).toContain('<gap name="no clip" offset="84/24s" start="0s" duration="12/24s"/>')
        expect(xml).toContain('name="slot-003" offset="4s" start="0s" duration="1s"')
        expect(xml).toContain('<asset-clip ref="song" lane="-1" offset="0s" name="song" start="0s" duration="5s"/>')
        expect(xml).toContain('file:///p/videos/slot-001.mp4')
    })
})

describe.skipIf(Bun.which('ffmpeg') === null || Bun.which('ffprobe') === null)('with ffmpeg', () => {
    const video = join(dir, 'x.mp4')
    const bell = join(dir, 'bell.wav')
    const ffmpeg = (...args: string[]) => {
        const done = Bun.spawnSync(['ffmpeg', '-y', '-v', 'error', ...args])
        if (done.exitCode !== 0) throw new Error(done.stderr.toString())
    }
    /** The mean volume in dB of a stretch of a file. */
    const level = (file: string, from: number, seconds: number, filter = 'anull') => {
        const done = Bun.spawnSync([
            'ffmpeg',
            '-v',
            'info',
            '-ss',
            String(from),
            '-t',
            String(seconds),
            '-i',
            file,
            '-af',
            `${filter},volumedetect`,
            '-f',
            'null',
            '-',
        ])
        return Number(/mean_volume: (-?[\d.]+) dB/.exec(done.stderr.toString())![1])
    }
    beforeAll(() => {
        mkdirSync(dir, {recursive: true})
        // a video with a steady low tone as its song, and a loud high one as an extra sound
        ffmpeg(
            '-f',
            'lavfi',
            '-i',
            'testsrc2=size=160x90:rate=24:duration=6',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=200:duration=6',
            '-pix_fmt',
            'yuv420p',
            '-shortest',
            video,
        )
        ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=3000:duration=2', '-af', 'volume=6', bell)
    })
    test('a LUT and a preset change the picture without a render', async () => {
        const lut = join(dir, 'invert.cube')
        const rows = [0, 1].flatMap(b => [0, 1].flatMap(g => [0, 1].map(r => `${1 - r} ${1 - g} ${1 - b}`)))
        writeFileSync(lut, `LUT_3D_SIZE 2\n${rows.join('\n')}\n`)
        const done = await finishVideo(video, {...NEUTRAL_FINISH, lut: 'invert.cube', look: 'warm'})
        expect(readFileSync(done.file).equals(readFileSync(video))).toBe(false)
        expect((await probeVideo(done.file)).frames).toBe(144)
    })
    test('fades and ducking are heard in the file', async () => {
        const mixed = join(dir, 'mixed.mp4')
        writeFileSync(mixed, readFileSync(video))
        await applyMix(mixed, {...mix, fadeOut: 2, duck: true, sounds: ['bell.wav@2']}, {dir, song: true, spans: []})
        // the song alone: only its low band
        const low = 'lowpass=f=400,lowpass=f=400'
        expect(level(mixed, 2.7, 1, low)).toBeLessThan(level(mixed, 0.5, 1, low) - 4)
        expect(level(mixed, 5.7, 0.3)).toBeLessThan(level(mixed, 0.5, 1) - 10)
        expect((await probeVideo(mixed)).frames).toBe(144)
    })
})
