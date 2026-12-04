import {existsSync} from 'node:fs'
import {basename, join} from 'node:path'
import type {Span} from '../colormatch.ts'
import {finishFilter, type Finish, finishOf, lutFile, MILD_FINISH, NEUTRAL_FINISH} from '../finish.ts'
import {finishSettingProblem} from '../config.ts'
import {secondsAt} from '../frames.ts'
import {runProcess} from '../process.ts'
import {readClipRequests} from '../render-state.ts'
import {finalParts, VIDEO_NAME} from './video.ts'

// What `bun run finish` works on (#1274): the final video it starts from, where its clips are in it, the finish asked for, and
// the still picture before and after - the same for the command and the workspace.

/** The final video a finish starts from: the one given, else <id>.mp4 - never one that is finished already. */
export function finishSource(dir: string, id: string, from?: string): string {
    const name = from ?? `${id}.mp4`
    if (!VIDEO_NAME.test(name) || !existsSync(join(dir, name)))
        throw new Error(
            from
                ? `--from: there is no ${from} in ${dir}`
                : `${id} has no final video yet (${id}.mp4) - render it first, or say which video with --from=<file>`,
        )
    const parts = finalParts(id, name)
    if (!parts || parts.finished || parts.endings.length || parts.preview)
        throw new Error(`--from: ${name} - a finish starts from a joined final video (${id}.mp4, ${id}-48fps.mp4 or a refinish), before the post-work steps`)
    return join(dir, name)
}

/** Where each clip is in a joined final video, in seconds - the same at every frame rate. */
export async function clipSpans(dir: string): Promise<Span[]> {
    const requests = await readClipRequests<{id: string; frameStart: number; frames: number}>(dir)
    return requests.map(c => ({id: c.id, start: secondsAt(c.frameStart), end: secondsAt(c.frameStart + c.frames)}))
}

/**
 * The finish of a run: the project's, with the options put in. A project without one starts from the mild finish when the picture
 * is asked about, and from none when only the sound is. `plain`: from none whatever the project has.
 */
export function askedFinish(config: boolean | Partial<Finish>, given: Partial<Finish>, o: {plain?: boolean; soundOnly?: boolean} = {}): Finish {
    const changes = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as Partial<Finish>
    const base = o.plain ? NEUTRAL_FINISH : (finishOf(config) ?? (o.soundOnly ? NEUTRAL_FINISH : MILD_FINISH))
    const finish = {...base, ...changes}
    const wrong = finishSettingProblem(finish)
    if (wrong) throw new Error(wrong)
    return finish
}

/** One frame of the video as it is and with the finish, as JPEG files. The clips are not matched to each other in a still. */
export async function finishStill(video: string, finish: Finish, at: number, dir: string, out: {before: string; after: string}) {
    const frame = (file: string, filter?: string) =>
        runProcess(
            [
                'ffmpeg',
                '-y',
                '-v',
                'error',
                '-ss',
                at.toFixed(3),
                '-i',
                video,
                '-frames:v',
                '1',
                '-vf',
                [filter, 'scale=640:-2'].filter(Boolean).join(','),
                file,
            ],
            {
                errorMessage: err => `ffmpeg could not take a frame of ${basename(video)} at ${at} s:\n${err}`,
            },
        )
    await frame(out.before)
    await frame(out.after, finishFilter(finish, undefined, lutFile(finish, dir)))
}
