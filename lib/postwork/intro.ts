import {probeVideo} from '../assemble.ts'
import type {IntroSettings} from './config.ts'
import {encode, postworkName, VIDEO_ENCODE} from './video.ts'

// A clip in front of a finished video (#608): a logo, a channel ident, a title card. The intro takes the size, the frame rate
// and the pixel shape of the video - another aspect ratio gets black bars, it is never stretched - and is joined to it with
// a hard cut or a short fade. ffmpeg's own concat, xfade and acrossfade, no library beyond them.

/** What the join needs to know of the two videos. */
export type IntroJoin = {
    width: number
    height: number
    fps: number // of the video: the intro is made like it
    introSeconds: number
    introFrames?: number // when the intro's timeline is measured on the output frame grid
    introAudio: boolean
    videoAudio: boolean // a video without sound gets none; the intro's is left out then
}

const SOUND = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'

/** The seconds the video starts at in the joined one: after the intro, or as the fade begins. */
export const videoStart = (join: Pick<IntroJoin, 'introSeconds'>, fade: number) => Math.max(0, join.introSeconds - fade)

/** What is wrong with joining these two, or undefined. */
export function introProblem(join: IntroJoin, intro: IntroSettings): string | undefined {
    if (!(join.introSeconds > 0)) return 'the intro has no length'
    if (intro.fade >= join.introSeconds) return `the fade (${intro.fade} s) must be shorter than the intro (${join.introSeconds.toFixed(2)} s)`
    return undefined
}

/**
 * The filter graph of the join: input 0 is the intro, input 1 the video. Out: [v], and [a] when the video has sound.
 * The intro's sound is cut or filled with silence to the length of its picture, so the two stay in sync after it.
 */
export function introFilter(join: IntroJoin, intro: IntroSettings, main = {video: '1:v', audio: '1:a'}): string {
    const {width: w, height: h, fps} = join
    const d = join.introSeconds.toFixed(join.introFrames === undefined ? 3 : 6)
    const start = join.introFrames === undefined ? '' : 'setpts=PTS-STARTPTS,'
    const duration = join.introFrames === undefined ? '' : `,tpad=stop_mode=clone:stop=${join.introFrames},trim=end_frame=${join.introFrames}`
    // Both fps filters already provide the same frame timebase for a frame-aligned fade.
    const timebase = join.introFrames !== undefined && intro.fade > 0 ? '' : ',settb=AVTB'
    const parts = [
        `[0:v]${start}fps=${fps}${duration},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p${timebase}[iv]`,
        `[${main.video}]${intro.fade > 0 ? `fps=${fps},` : ''}setsar=1,format=yuv420p${timebase}[introMainV]`,
    ]
    if (join.videoAudio) {
        parts.push(join.introAudio ? `[0:a]${SOUND},apad,atrim=duration=${d}[ia]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${d},${SOUND}[ia]`)
        parts.push(`[${main.audio}]${SOUND}[introMainA]`)
    }
    if (intro.fade > 0) {
        const fade = join.introFrames === undefined ? intro.fade : intro.fade.toFixed(6)
        const offset = videoStart(join, intro.fade).toFixed(join.introFrames === undefined ? 3 : 6)
        parts.push(`[iv][introMainV]xfade=transition=fade:duration=${fade}:offset=${offset}[v]`)
        if (join.videoAudio) parts.push(`[ia][introMainA]acrossfade=d=${fade}:c1=tri:c2=tri[a]`)
    } else {
        parts.push(join.videoAudio ? '[iv][ia][introMainV][introMainA]concat=n=2:v=1:a=1[v][a]' : '[iv][introMainV]concat=n=2:v=1:a=0[v]')
    }
    return parts.join(';')
}

/**
 * Writes `<video>-intro.mp4` next to the video, the intro in front of it. Subtitles of the video are kept, moved by the
 * length of the intro, so they stay on their lines.
 */
export async function introVideo(video: string, intro: string, settings: IntroSettings): Promise<{file: string; filter: string; seconds: number}> {
    const [main, clip] = await Promise.all([probeVideo(video), probeVideo(intro)])
    const join: IntroJoin = {
        width: main.width,
        height: main.height,
        fps: Math.round(main.fps * 1000) / 1000,
        introSeconds: clip.frames / clip.fps,
        introAudio: clip.hasAudio,
        videoAudio: main.hasAudio,
    }
    const wrong = introProblem(join, settings)
    if (wrong) throw new Error(wrong)
    const filter = introFilter(join, settings)
    const start = videoStart(join, settings.fade)
    const target = postworkName(video, 'intro')
    const frames = Math.round(start * join.fps) + main.frames
    await encode(
        [
            '-i',
            intro,
            '-i',
            video,
            '-itsoffset',
            start.toFixed(3),
            '-i',
            video,
            '-filter_complex',
            filter,
            '-map',
            '[v]',
            ...(join.videoAudio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '320k'] : []),
            '-map',
            '2:s?',
            '-c:s',
            'copy',
            ...VIDEO_ENCODE,
        ],
        target,
        frames,
        'putting the intro in front',
    )
    return {file: target, filter, seconds: join.introSeconds}
}
