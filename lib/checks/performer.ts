import {copyFileSync, mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {extname, join} from 'node:path'
import type {ClipRequest} from '../compose.ts'
import {visionUrls} from '../describe-picture.ts'
import {askJson, type AskOptions} from '../llm.ts'
import type {Finding} from '../clip-qa.ts'
import {removeHeld} from '../previous-output.ts'
import {runProcess} from '../process.ts'

// The performer of a rendered clip, seen by the vision model (#1272, config performerCheck): is the face the one of the
// character's picture, is it drawn whole (not a ghost double, #1199), and does a mouth move while its owner's line is sung. A few frames each, the median counts. A shot with
// one character only is judged for the face - which of two faces is whose is not guessed; a face too small to tell is not judged.

type Ask = (options: AskOptions) => Promise<Record<string, unknown>>
type Clip = Pick<ClipRequest, 'duration' | 'shots' | 'vocals'> & {assets: Pick<ClipRequest['assets'], 'pictures'>}

/** From this median on (0..10) the face counts as the character's. */
export const SAME_FACE = 4
const FRAMES = 3
const SUNG_FRAMES = 4

export function facePrompt(images: string[]): AskOptions {
    return {
        input: `The first picture is the reference picture of a character. The second is a frame of a video in which this character is the only one of the cast.
face: "clear" when the character's face is in the frame, large and sharp enough to compare, "small" when it is too small, turned away or blurred to tell, "none" when no face is seen.
same: only for a clear face, from 0 (surely another person) to 10 (surely the same person) - by the shape of the face and its features, not by clothes, light or painting style.
double: true when a face in the frame is broken the way a video blend breaks it - features doubled (two pairs of eyes, two mouths), two faces sliding over each other, or the background showing through the face; false for a face drawn whole, also when it is small or turned away.
Answer only with JSON: {"face": "clear", "same": 8, "double": false}`,
        images,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['face', 'same', 'double'],
            properties: {face: {type: 'string', enum: ['clear', 'small', 'none']}, same: {type: 'number'}, double: {type: 'boolean'}},
        },
        instructions: 'You compare faces in generated video frames. Answer only with the JSON.',
    }
}

export function mouthPrompt(images: string[]): AskOptions {
    return {
        input: `The attached pictures are frames of one video clip at moments where a character sings. The first picture is that character's reference picture.
For each frame after it: seen - is this character's mouth in the frame and large enough to judge? open - is the mouth open or shaping a sound?
Answer only with JSON: {"frames": [{"seen": true, "open": false}]} - one entry per frame, in order.`,
        images,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['frames'],
            properties: {
                frames: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['seen', 'open'],
                        properties: {seen: {type: 'boolean'}, open: {type: 'boolean'}},
                    },
                },
            },
        },
        instructions: 'You check the mouths of singers in generated video frames. Answer only with the JSON.',
    }
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!
const spread = (from: number, to: number, n: number) => Array.from({length: n}, (_, i) => from + ((to - from) * (i + 1)) / (n + 1))

/** The moments to look at: per shot with one character its face, per sung line with one singer on screen the mouth. */
export function performerMoments(clip: Clip) {
    const characters = clip.assets.pictures.filter(p => p.kind === 'character')
    const duration = clip.duration
    const faces = clip.shots.flatMap((shot, i) => {
        const subjects = characters.filter(p => shot.subjects.includes(p.subject))
        if (subjects.length !== 1) return []
        return [{picture: subjects[0]!, shot: i + 1, at: spread(shot.at, clip.shots[i + 1]?.at ?? duration, FRAMES)}]
    })
    const lines = (clip.vocals ?? []).flatMap(line => {
        if (line.singers.length !== 1) return []
        const picture = characters.find(p => p.subject === line.singers[0]!.subject)
        const from = Math.max(0, line.at),
            to = Math.min(duration, line.end)
        if (!picture || to - from < 0.8) return []
        // only where the singer is in the shot the line is sung in
        const at = spread(from, to, SUNG_FRAMES).filter(t => {
            const shot = clip.shots.findLast(s => s.at <= t) ?? clip.shots[0]
            return shot?.subjects.includes(picture.subject)
        })
        return at.length >= 3 ? [{picture, text: line.text, at}] : []
    })
    return {faces, lines}
}

export async function performerFaults(video: string, projectDir: string, clip: Clip, ask: Ask = askJson): Promise<Finding[]> {
    const {faces, lines} = performerMoments(clip)
    if (!faces.length && !lines.length) return []
    const dir = mkdtempSync(join(tmpdir(), 'performer-'))
    let n = 0
    const frame = async (at: number) => {
        const file = join(dir, `frame-${n++}.png`)
        await runProcess(['ffmpeg', '-y', '-v', 'error', '-ss', at.toFixed(2), '-i', video, '-frames:v', '1', file], {
            errorMessage: err => `ffmpeg could not take a frame of ${video} at ${at} s:\n${err}`,
        })
        return file
    }
    // a copy of the reference picture: nothing is written into the project
    const reference = (file: string) => {
        const copy = join(dir, `reference-${n++}${extname(file)}`)
        copyFileSync(join(projectDir, file), copy)
        return copy
    }
    try {
        const found: Finding[] = []
        for (const shot of faces) {
            const anchor = reference(shot.picture.file)
            const scores: number[] = []
            const doubled: number[] = []
            for (const at of shot.at) {
                const answer = await ask(facePrompt(await visionUrls([anchor, await frame(at)])))
                if (answer.face === 'clear' && typeof answer.same === 'number') scores.push(Math.min(10, Math.max(0, answer.same)))
                if (answer.face !== 'none' && answer.double === true) doubled.push(at)
            }
            // a ghost double (#1199): H3 blends frames into two faces over each other, most in still close shots of one person - seen
            // in two of the frames, not one: a single frame in the middle of a turn may look doubled and is not
            if (doubled.length >= 2)
                found.push({
                    kind: 'ghost',
                    at: doubled[0]!,
                    seconds: doubled.at(-1)! - doubled[0]!,
                    why: `${shot.picture.name} in shot ${shot.shot}, at ${doubled.map(t => `${t.toFixed(1)} s`).join(', ')}`,
                })
            // one clear frame is no verdict
            if (scores.length < 2 || median(scores) >= SAME_FACE) continue
            found.push({
                kind: 'face',
                at: shot.at[0]!,
                seconds: 1 - median(scores) / 10,
                why: `${shot.picture.name} in shot ${shot.shot}, ${median(scores)} of 10`,
            })
        }
        for (const line of lines) {
            const files = [reference(line.picture.file)]
            for (const at of line.at) files.push(await frame(at))
            const answer = await ask(mouthPrompt(await visionUrls(files)))
            const frames = (Array.isArray(answer.frames) ? answer.frames : []) as {seen?: boolean; open?: boolean}[]
            const seen = frames.filter(f => f.seen === true)
            if (seen.length >= 3 && !seen.some(f => f.open === true))
                found.push({
                    kind: 'silent',
                    at: line.at[0]!,
                    seconds: 0,
                    why: `${line.picture.name}'s mouth stays shut in ${seen.length} frames of a sung line`,
                })
        }
        return found
    } finally {
        removeHeld(dir)
    }
}
