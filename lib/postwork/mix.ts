import {existsSync, rmSync} from 'node:fs'
import {isAbsolute, join} from 'node:path'
import type {Span} from '../colormatch.ts'
import {probeVideo} from '../assemble.ts'
import {type MixSettings, parseSound} from './config.ts'
import {putInPlace} from './video.ts'

// The sound of a finished video mixed with ffmpeg (#1274): the volumes, the clips' own sound under the song, music under a film,
// extra sounds at a time, fades, and ducking. The picture is copied. In a music video the song is the clock: it is never moved.

export const changesSound = (m: MixSettings) =>
    m.musicVolume !== 1 || m.clipVolume >= 0 || !!m.music || m.fadeIn > 0 || m.fadeOut > 0 || m.sounds.length > 0 || m.duck

export type MixInputs = {
    /** the video's own track is the song (a music video with songAudio) - else it is the clips' own sound (a film) */
    song: boolean
    seconds: number
    /** a music video's clips that have sound: their file and where they are in the video - only needed with clipVolume above 0 */
    clips: {file: string; start: number; end: number}[]
    music?: string
    sounds: {file: string; at: number; volume: number}[]
}

const format = 'aformat=sample_rates=48000:channel_layouts=stereo'
const ms = (seconds: number) => Math.round(seconds * 1000)
const n = (value: number) => Number(value.toFixed(3))

/** The filter graph of a mix and the files after the video it reads, in order. Throws on what cannot be mixed. */
export function mixGraph(m: MixSettings, inputs: MixInputs): {files: string[]; graph: string} {
    if (inputs.song && (m.music || m.musicOffset))
        throw new Error('a music video has its song: no other music, and its timing does not move (--music and --music-offset are for a film)')
    if (m.duck && !inputs.song && !m.music) throw new Error('--duck makes music quieter under the voice: a film has no music without --music=<file>')
    if (m.duck && inputs.song && !inputs.sounds.length)
        throw new Error('--duck in a music video makes the song quieter under extra sounds: add one with --sound=<file>@<seconds>')
    const files: string[] = []
    const chains: string[] = []
    const add = (file: string) => {
        files.push(file)
        return files.length // 0 is the video
    }
    const length = n(inputs.seconds)
    const whole = `apad,atrim=0:${length},asetpts=PTS-STARTPTS`
    // the voice the music goes quieter under, and everything that is mixed
    let music: string | undefined
    const voices: string[] = []
    const others: string[] = []
    const volume = (value: number) => (value === 1 ? '' : `volume=${n(value)},`)
    if (inputs.song) {
        chains.push(`[0:a]${volume(m.musicVolume)}${format},${whole}[song]`)
        music = '[song]'
        if (m.clipVolume > 0 && inputs.clips.length) {
            const parts = inputs.clips.map((clip, i) => {
                const at = add(clip.file)
                chains.push(`[${at}:a]${format},atrim=0:${n(clip.end - clip.start)},asetpts=PTS-STARTPTS,adelay=${ms(clip.start)}:all=1[c${i}]`)
                return `[c${i}]`
            })
            chains.push(`${parts.join('')}amix=inputs=${parts.length}:duration=longest:normalize=0,${volume(m.clipVolume)}${whole}[clips]`)
            others.push('[clips]')
        }
    } else {
        chains.push(`[0:a]${volume(m.clipVolume < 0 ? 1 : m.clipVolume)}${format},${whole}[own]`)
        voices.push('[own]')
        if (inputs.music) {
            const at = add(inputs.music)
            chains.push(`[${at}:a]${volume(m.musicVolume)}${format},adelay=${ms(m.musicOffset)}:all=1,${whole}[music]`)
            music = '[music]'
        }
    }
    inputs.sounds.forEach((sound, i) => {
        const at = add(sound.file)
        chains.push(`[${at}:a]${volume(sound.volume)}${format},adelay=${ms(sound.at)}:all=1,${whole}[s${i}]`)
        ;(inputs.song ? voices : others).push(`[s${i}]`)
    })
    const mixed = (labels: string[], to: string) => {
        if (labels.length === 1) return labels[0]!
        chains.push(`${labels.join('')}amix=inputs=${labels.length}:duration=first:normalize=0${to}`)
        return to
    }
    const all: string[] = []
    if (m.duck && music) {
        const voice = mixed(voices, '[voice]')
        chains.push(`${voice}asplit[key][heard]`)
        // the music falls while the key sounds and comes back in under half a second
        chains.push(`${music}[key]sidechaincompress=threshold=0.02:ratio=8:attack=40:release=450[ducked]`)
        all.push('[ducked]', '[heard]', ...others)
    } else all.push(...(music ? [music] : []), ...voices, ...others)
    const sum = mixed(all, '[sum]')
    const end = [
        ...(m.fadeIn > 0 ? [`afade=t=in:st=0:d=${n(Math.min(m.fadeIn, length))}`] : []),
        ...(m.fadeOut > 0 ? [`afade=t=out:st=${n(Math.max(0, length - m.fadeOut))}:d=${n(Math.min(m.fadeOut, length))}`] : []),
        // sounds added up can go over full scale
        ...(all.length > 1 ? ['alimiter=limit=0.97:level=disabled'] : []),
    ]
    chains.push(`${sum}${end.join(',') || 'anull'}[out]`)
    return {files, graph: chains.join(';')}
}

const found = (dir: string, file: string, what: string) => {
    const path = isAbsolute(file) ? file : join(dir, file)
    if (!existsSync(path)) throw new Error(`${what}: no file ${file} - absolute or relative to the project`)
    return path
}

/** What a mix reads of a project: its files checked. `spans`: where each clip is in the video. */
export async function mixInputs(video: string, m: MixSettings, o: {dir: string; song: boolean; spans: Span[]; videoSeconds: number}): Promise<MixInputs> {
    const clips: MixInputs['clips'] = []
    if (o.song && m.clipVolume > 0) {
        for (const span of o.spans) {
            const file = join(o.dir, 'videos', `${span.id}.mp4`)
            if (existsSync(file) && (await probeVideo(file)).hasAudio) clips.push({file, start: span.start, end: span.end})
        }
        if (!clips.length) throw new Error('--clip-volume: no rendered clip has a sound of its own')
    }
    if (!(await probeVideo(video)).hasAudio) throw new Error(`${video} has no sound to mix`)
    return {
        song: o.song,
        seconds: o.videoSeconds,
        clips,
        ...(m.music ? {music: found(o.dir, m.music, 'music')} : {}),
        sounds: m.sounds.map(text => {
            const sound = parseSound(text)!
            return {...sound, file: found(o.dir, sound.file, 'sound')}
        }),
    }
}

/** Mixes the sound of `video` in place: the picture is copied, the mix written next to it first and then renamed over it. */
export async function applyMix(video: string, m: MixSettings, o: {dir: string; song: boolean; spans: Span[]}): Promise<void> {
    const probe = await probeVideo(video)
    const inputs = await mixInputs(video, m, {...o, videoSeconds: probe.frames / probe.fps})
    const {files, graph} = mixGraph(m, inputs)
    const partial = `${video}.mix.partial.mp4`
    const proc = Bun.spawn(
        [
            'ffmpeg',
            '-y',
            '-v',
            'error',
            '-i',
            video,
            ...files.flatMap(file => ['-i', file]),
            '-filter_complex',
            graph,
            '-map',
            '0:v',
            '-map',
            '[out]',
            '-c:v',
            'copy',
            '-c:a',
            'aac',
            '-b:a',
            '320k',
            '-movflags',
            '+faststart',
            partial,
        ],
        {stdout: 'ignore', stderr: 'pipe'},
    )
    const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
    if (code !== 0) {
        rmSync(partial, {force: true})
        throw new Error(`ffmpeg could not mix the sound of ${video}:\n${stderr}`)
    }
    await putInPlace(partial, video)
}
