import {PUBLISHED_ENDING} from '../../shared/postwork.ts'
import {readdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {probeVideo} from '../assemble.ts'
import {runProcess, SHORT_PROCESS_TIMEOUT_MS} from '../process.ts'
import type {CreditsSettings, IntroSettings, LabelSettings} from './config.ts'
import {creditsFilter, creditsPlan, withCreditTexts, type CreditCards, type CreditFiles} from './credits.ts'
import {introFilter, introProblem} from './intro.ts'
import {labelFilter} from './label.ts'
import {encode, finalParts, postworkName, sourceVideo, VIDEO_ENCODE} from './video.ts'

/** The highest-frame-rate finished master, or an explicitly selected finished master of the project. */
export function publicationSource(dir: string, id: string, from?: string): string {
    if (from !== undefined) {
        const parts = finalParts(id, from)
        if (!parts?.finished || parts.preview || parts.endings.length) throw Error('Choose a finished master for the publication export.')
        return sourceVideo(dir, id, from)
    }
    const candidates = readdirSync(dir, {withFileTypes: true})
        .filter(file => file.isFile())
        .flatMap(file => {
            const parts = finalParts(id, file.name)
            return parts?.finished && !parts.preview && !parts.endings.length ? [{file: file.name, ...parts}] : []
        })
    candidates.sort((a, b) => b.fps - a.fps || Number(!!a.variant) - Number(!!b.variant) || a.file.localeCompare(b.file))
    const master = candidates[0]
    if (!master) throw Error('No finished master. Finish the video before exporting it for publication.')
    return sourceVideo(dir, id, master.file)
}

const COLOUR_FIELDS = {
    color_range: 'range',
    color_space: 'colorspace',
    color_transfer: 'color_trc',
    color_primaries: 'color_primaries',
} as const

async function masterMetadata(master: string): Promise<{colours: string; audioSeconds: number}> {
    const result = await runProcess(
        ['ffprobe', '-v', 'error', '-show_entries', `stream=codec_type,duration,${Object.keys(COLOUR_FIELDS).join(',')}`, '-of', 'json', master],
        {timeoutMs: SHORT_PROCESS_TIMEOUT_MS, errorMessage: err => `ffprobe failed for ${master}:\n${err}`},
    )
    const {streams} = JSON.parse(result) as {streams: Record<string, string>[]}
    const stream = streams.find(stream => stream.codec_type === 'video') ?? {}
    const range = stream.color_range === 'tv' ? 'limited' : stream.color_range === 'pc' ? 'full' : 'unknown'
    const colours = Object.entries(COLOUR_FIELDS)
        .map(([key, field]) => `${field}=${field === 'range' ? range : (stream[key] ?? 'unknown')}`)
        .join(':')
    return {colours, audioSeconds: Number(streams.find(stream => stream.codec_type === 'audio')?.duration)}
}

type PublicationEdit = {
    label: LabelSettings
    marker: string
    intro: IntroSettings
    credits: CreditsSettings
    lines: CreditCards
    creditFiles: CreditFiles
}

// Packet PTS covers the actual picture timeline of a VFR intro. Its nominal frame rate can differ from its average.
async function introPictureDuration(file: string, fps: number, fallback: number): Promise<number> {
    const result = await runProcess(
        ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pts_time,duration_time,flags', '-of', 'json', file],
        {timeoutMs: SHORT_PROCESS_TIMEOUT_MS, errorMessage: err => `ffprobe failed for ${file}:\n${err}`},
    )
    const {packets} = JSON.parse(result) as {packets?: {pts_time?: string; duration_time?: string; flags?: string}[]}
    let start = Infinity
    let end = -Infinity
    for (const packet of packets ?? []) {
        const time = Number(packet.pts_time)
        if (!Number.isFinite(time) || packet.flags?.includes('D')) continue
        start = Math.min(start, time)
        end = Math.max(end, time + (Number(packet.duration_time) || 1 / fps))
    }
    return end > start ? end - start : fallback
}

/** Process the marker, credits and intro in one filter graph. Only its final picture and sound are encoded. */
export async function publicationVideo(master: string, intro: string, edit: PublicationEdit): Promise<string> {
    master = resolve(master)
    intro = resolve(intro)
    const [main, clip, {colours, audioSeconds}] = await Promise.all([probeVideo(master), probeVideo(intro), masterMetadata(master)])
    const lines = {
        ...(edit.credits.opening ? {opening: edit.lines.opening} : {}),
        ...(edit.credits.end ? {end: edit.lines.end} : {}),
    }
    const plan = creditsPlan(main, lines, edit.credits, edit.creditFiles)
    const introSeconds = await introPictureDuration(intro, clip.fps, clip.frames / clip.fps)
    const introFrames = Math.round(introSeconds * main.fps)
    const join = {
        width: main.width,
        height: main.height,
        fps: plan.fps,
        introSeconds: introFrames / main.fps,
        introFrames,
        introAudio: clip.hasAudio,
        videoAudio: main.hasAudio,
    }
    const wrong = introProblem(join, edit.intro)
    if (wrong) throw Error(wrong)
    const fadeFrames = Math.min(introFrames - 1, Math.round(edit.intro.fade * main.fps))

    const paths = [intro, master, resolve(edit.marker)]
    const at = {video: 'labeled', audio: '1:a', marker: undefined as number | undefined, sound: undefined as number | undefined}
    // Older FFmpeg AAC decoders can pass padding beyond the stream's declared duration to concat.
    const masterAudio = main.hasAudio && Number.isFinite(audioSeconds) && audioSeconds > 0
    if (masterAudio) at.audio = 'trimmedMasterA'
    if (plan.opening && edit.creditFiles.marker) at.marker = paths.push(resolve(edit.creditFiles.marker)) - 1
    if (plan.end && main.hasAudio && edit.creditFiles.sound) at.sound = paths.push(resolve(edit.creditFiles.sound)) - 1
    const withCredits = {video: 'withCreditsV', audio: 'withCreditsA'}
    const credits = creditsFilter(plan, at, withCredits)
    const filter = [
        labelFilter(edit.label, main.height, {video: 1, marker: 2, output: at.video}),
        ...(masterAudio ? [`[1:a]atrim=duration=${audioSeconds}[trimmedMasterA]`] : []),
        credits.filter,
        introFilter(join, {...edit.intro, fade: fadeFrames / main.fps}, withCredits),
        `[v]setparams=${colours}[published]`,
    ].join(';')
    const lead = (introFrames - fadeFrames) / main.fps + (plan.opening?.seconds ?? 0)
    const frames = main.frames + Math.round((lead + (plan.end?.seconds ?? 0)) * join.fps)
    const subtitles = paths.length
    const target = postworkName(master, PUBLISHED_ENDING)
    await withCreditTexts(edit.creditFiles, credits.files, work =>
        encode(
            [
                ...paths.flatMap(file => ['-i', file]),
                '-itsoffset',
                lead.toFixed(6),
                '-i',
                master,
                '-filter_complex',
                filter,
                '-map',
                '[published]',
                ...(main.hasAudio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '320k'] : []),
                '-map',
                `${subtitles}:s?`,
                '-c:s',
                'copy',
                ...VIDEO_ENCODE,
                '-r',
                String(main.fps),
            ],
            target,
            frames,
            'exporting the publication video',
            work,
        ),
    )
    return target
}
