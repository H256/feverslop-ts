import {existsSync, renameSync, rmSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {colorMatchFilter, type Span} from './colormatch.ts'
import {probeVideo} from './assemble.ts'
import {startSpinner, styles} from './log.ts'

// The finishing pass of the final video (issue #291): the clips come out a little milky - the darkest tenth of a frame sits at
// level ~29 instead of 16 (measured on tides-261017, turbo and two-pass alike, with and without "haze" in the prompt) - and
// soft. A light grade and a contrast-adaptive sharpen (ffmpeg cas: least halos and artifacts of the sharpeners tried) are
// done on the joined video, written next to it; the video itself stays as it is.

export type Finish = {
    blackLevel: number // 0-1 of the range taken as black (colorlevels *imin): 0.025 = the "mild" grade
    whiteLevel: number // 0-1 of the range taken as white (colorlevels *imax)
    contrast: number // ffmpeg eq: 1 = unchanged
    saturation: number // ffmpeg eq: 1 = unchanged
    sharpen: number // ffmpeg cas strength 0-1, 0 = off
    // every clip this part of the way (0-1) to one reference in black, white and mean color, so the cuts do not jump - 0 = off
    colorMatch: number
    colorReference: string // the clip id of that reference, e.g. "slot-014" - '' = the median of all clips
    grain: number // film grain over everything, last (ffmpeg noise strength, 0-100), 0 = off
    // the colour of post-work (#1274), each off when absent: a preset, a LUT of one's own (.cube), exposure in stops,
    // colour temperature from -1 (cool) to 1 (warm), a vignette from 0 to 1
    look?: LookPreset
    lut?: string // the path of a .cube file, absolute or relative to the project
    exposure?: number
    temperature?: number
    vignette?: number
}

export const LOOK_PRESETS = ['none', 'film', 'warm', 'cool', 'teal-orange', 'black-white'] as const
export type LookPreset = (typeof LOOK_PRESETS)[number]
const PRESET_FILTERS: Record<LookPreset, string[]> = {
    none: [],
    // lifted blacks, soft whites, a little less colour
    film: ["curves=master='0/0.03 0.25/0.22 0.75/0.79 1/0.96'", 'eq=saturation=0.9'],
    warm: ['colorbalance=rs=0.06:gs=0.01:bs=-0.06:rm=0.06:bm=-0.06'],
    cool: ['colorbalance=rs=-0.05:bs=0.06:rm=-0.05:bm=0.06'],
    // cool shadows, warm highlights
    'teal-orange': ['colorbalance=rs=-0.1:gs=0.02:bs=0.12:rh=0.1:gh=0.02:bh=-0.1'],
    'black-white': ['hue=s=0', 'eq=contrast=1.06'],
}

/** A finish that changes nothing of the picture: for a video whose sound alone is mixed (lib/postwork/mix.ts). */
export const NEUTRAL_FINISH: Finish = {blackLevel: 0, whiteLevel: 1, contrast: 1, saturation: 1, sharpen: 0, colorMatch: 0, colorReference: '', grain: 0}

export const changesPicture = (f: Finish) =>
    f.blackLevel !== 0 ||
    f.whiteLevel !== 1 ||
    f.contrast !== 1 ||
    f.saturation !== 1 ||
    f.sharpen > 0 ||
    f.colorMatch > 0 ||
    f.grain > 0 ||
    (f.look ?? 'none') !== 'none' ||
    !!f.lut ||
    !!f.exposure ||
    !!f.temperature ||
    !!f.vignette

/** "mild" - the strongest grade that still looked right on tides-261017 (black level, contrast, saturation, CAS 0.4). */
export const MILD_FINISH: Finish = {
    blackLevel: 0.025,
    whiteLevel: 0.98,
    contrast: 1.03,
    saturation: 1.03,
    sharpen: 0.4,
    colorMatch: 0,
    colorReference: '',
    grain: 0,
}

/** The finish of a config value: true = the mild one, an object = the mild one with its fields replaced. */
export const finishOf = (value: boolean | Partial<Finish>): Finish | undefined =>
    value === false ? undefined : value === true ? MILD_FINISH : {...MILD_FINISH, ...value}

/** What is wrong with a finish setting - ffmpeg refuses these values - or undefined. */
export function finishProblem(f: Finish): string | undefined {
    for (const key of ['blackLevel', 'whiteLevel', 'sharpen', 'colorMatch'] as const) {
        if (!Number.isFinite(f[key]) || f[key] < 0 || f[key] > 1) return `${key} must be between 0 and 1, got ${JSON.stringify(f[key])}`
    }
    if (f.blackLevel >= f.whiteLevel) return `blackLevel (${f.blackLevel}) must be below whiteLevel (${f.whiteLevel})`
    for (const key of ['contrast', 'saturation'] as const) {
        if (!Number.isFinite(f[key]) || f[key] <= 0) return `${key} must be a positive number, 1 = unchanged, got ${JSON.stringify(f[key])}`
    }
    if (!Number.isFinite(f.grain) || f.grain < 0 || f.grain > 100) return `grain must be between 0 and 100, got ${JSON.stringify(f.grain)}`
    if (typeof f.colorReference !== 'string') return `colorReference must be a clip id like "slot-014" or "", got ${JSON.stringify(f.colorReference)}`
    if (f.look !== undefined && !(LOOK_PRESETS as readonly string[]).includes(f.look))
        return `look must be one of ${LOOK_PRESETS.join(', ')}, got ${JSON.stringify(f.look)}`
    if (f.lut !== undefined && (typeof f.lut !== 'string' || (f.lut && !/\.cube$/i.test(f.lut)) || /[\n\r\0]/.test(f.lut)))
        return `lut must be the path of a .cube file or "", got ${JSON.stringify(f.lut)}`
    for (const [key, min, max] of [
        ['exposure', -2, 2],
        ['temperature', -1, 1],
        ['vignette', 0, 1],
    ] as const) {
        const value = f[key]
        if (value !== undefined && !(Number.isFinite(value) && value >= min && value <= max))
            return `${key} must be between ${min} and ${max}, got ${JSON.stringify(value)}`
    }
    return undefined
}

/**
 * The ffmpeg filter chain of a finish: the clips matched to each other first (`match`, colorMatchFilter), then the grade
 * and the sharpen, the grain last - sharpened grain is harsh.
 */
export function finishFilter(f: Finish, match?: string, lutFile?: string): string {
    const lv = (k: 'imin' | 'imax', v: number) => ['r', 'g', 'b'].map(c => `${c}${k}=${v}`).join(':')
    const lut = lutFile ?? f.lut
    return [
        ...(match ? [match] : []),
        ...(f.exposure ? [`exposure=exposure=${f.exposure}`] : []),
        `colorlevels=${lv('imin', f.blackLevel)}:${lv('imax', f.whiteLevel)}`,
        `eq=contrast=${f.contrast}:saturation=${f.saturation}`,
        // below 6500 K the filter turns the picture warmer
        ...(f.temperature ? [`colortemperature=temperature=${Math.round(6500 - f.temperature * 2500)}`] : []),
        ...PRESET_FILTERS[f.look ?? 'none'],
        ...(lut ? [`lut3d=file=${filterPath(lut)}`] : []),
        ...(f.vignette ? [`vignette=angle=${(f.vignette * 0.9).toFixed(3)}`] : []),
        ...(f.sharpen > 0 ? [`cas=strength=${f.sharpen}`] : []),
        ...(f.grain > 0 ? [`noise=alls=${f.grain}:allf=t+u`] : []),
    ].join(',')
}

/** A path as a value inside an ffmpeg filter graph: what the graph and the option would read as their own is escaped. */
export const filterPath = (path: string) =>
    path
        .replace(/\\/g, '/')
        .replace(/[:']/g, '\\\\$&')
        .replace(/[[\],; ]/g, '\\$&')

/** The LUT of a finish as a file: absolute, or relative to the folder of the video. Throws when it is not there. */
export function lutFile(f: Finish, dir: string): string | undefined {
    if (!f.lut) return undefined
    const file = resolve(dir, f.lut)
    if (!existsSync(file)) throw new Error(`lut: no file ${f.lut} - a .cube file, absolute or relative to the project`)
    return file
}

/** `<name>.mp4` -> `<name>-finished.mp4` */
export const finishedName = (video: string) => video.replace(/\.mp4$/, '-finished.mp4')

/** On Windows the rename fails while a player holds the target open: a few tries, then the words for it (#991). */
async function renameWhenFree(from: string, to: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            renameSync(from, to)
            return
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if ((code !== 'EBUSY' && code !== 'EPERM') || attempt >= 5) {
                if (code === 'EBUSY' || code === 'EPERM')
                    throw new Error(`${to} is open in another program (a player?) - close it and finish again; the new video is kept as ${from}`)
                throw error
            }
            await Bun.sleep(400)
        }
    }
}

/**
 * Writes the finished copy of a video next to it; the sound is copied as it is. `spans`: where each clip is in the video, in
 * seconds - needed for the color match. Returns the file and the filter chain used.
 */
export async function finishVideo(video: string, f: Finish, spans: Span[] = []): Promise<{file: string; filter: string}> {
    const target = finishedName(video)
    const partial = `${target}.partial.mp4`
    const total = (await probeVideo(video)).frames
    const lut = lutFile(f, dirname(video))
    // a finish of the sound alone copies the picture
    const picture = changesPicture(f)
    // the match, the grade and the sharpen run on the CPU - minutes for a whole song, so they show what they are at
    let frame = 0
    let stage = f.colorMatch > 0 && spans.length ? 'matching the clips' : 'grading'
    const stopSpinner = startSpinner(() => `${styles.name('ffmpeg')} ${styles.muted(`finishing: ${stage}${frame ? ` - frame ${frame} / ${total}` : ''}`)}`)
    let filter: string
    try {
        const match = f.colorMatch > 0 && spans.length ? await colorMatchFilter(video, spans, f.colorMatch, f.colorReference || undefined) : undefined
        filter = picture ? finishFilter(f, match, lut) : ''
        stage = 'grading and sharpening'
        const proc = Bun.spawn(
            [
                'ffmpeg',
                '-y',
                '-v',
                'error',
                '-progress',
                'pipe:1',
                '-nostats',
                '-i',
                video,
                ...(picture ? ['-vf', filter, '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p'] : ['-c:v', 'copy']),
                '-c:a',
                'copy',
                '-movflags',
                '+faststart',
                partial,
            ],
            {stdout: 'pipe', stderr: 'pipe'},
        )
        const stderr = new Response(proc.stderr).text()
        for await (const chunk of proc.stdout) {
            const found = new TextDecoder().decode(chunk).match(/frame=(\d+)/g)
            if (found) frame = Number(found.at(-1)!.slice(6))
        }
        if ((await proc.exited) !== 0) throw new Error(`ffmpeg could not finish ${video}:\n${await stderr}`)
    } catch (error) {
        // a failed or stopped run leaves no half-written file next to the video
        rmSync(partial, {force: true})
        throw error
    } finally {
        stopSpinner()
    }
    await renameWhenFree(partial, target)
    return {file: target, filter}
}
