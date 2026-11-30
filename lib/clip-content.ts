// What a rendered clip shows, judged by a vision model (#1246, config contentCheck): faults no frame measure finds (lib/clip-qa.ts) -
// a person drawn twice, a keyboard turned round with its player behind it and the keys toward the lens (#1241). A fault is a
// finding like a black stretch: with qaRetries the clip is rendered again with a derived seed and the better take kept.

import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {visionUrls} from './describe-picture.ts'
import {askJson, type AskOptions} from './llm.ts'
import {runProcess} from './process.ts'
import {removeHeld} from './previous-output.ts'

export type ContentFault = {fault: 'twice' | 'keys'; why: string}

/** Whether someone is in a frame twice, judged on the whole frames of the clip. */
export function twicePrompt(images: string[]): AskOptions {
    return {
        input: `The attached images are frames of one short video clip, in order. Is the same person in one frame twice - two copies of one face, build and clothes? Different people who only dress alike are not.
Answer only with JSON: {"faults": [{"why": "one short sentence: who is there twice in which frame"}]} - an empty list when nobody is.`,
        images,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['faults'],
            properties: {faults: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['why'], properties: {why: {type: 'string'}}}}},
        },
        instructions: 'You check generated video clips for visible faults. Answer only with the JSON.',
    }
}

// Seen whole, a frame is too small for the keys: two takes with a thin keyboard seen face-on, its keys toward the lens, passed.
// So the keyboard is found first (a box), cut out of the frame at full size, and its keys judged on these close views alone.
export function boxPrompt(image: string): AskOptions {
    return {
        input: `Where is the keyboard (piano, synthesizer, organ) in the attached picture, with the hands and body of whoever plays it? Answer only with JSON: {"box": [left, top, right, bottom]} as fractions of the picture's width and height from 0 to 1 - or {"box": null} when no keyboard is in it.`,
        images: [image],
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['box'],
            properties: {box: {anyOf: [{type: 'null'}, {type: 'array', items: {type: 'number'}, minItems: 4, maxItems: 4}]}},
        },
        instructions: 'You find things in pictures. Answer only with the JSON.',
    }
}

export function keysPrompt(crops: string[]): AskOptions {
    return {
        input: `Each attached picture is a close view of a keyboard (piano, synthesizer, organ) and the person playing it, cut out of a video frame. Look at the keys and the gaps between them: which way do the front edges of the keys face - toward the player, or toward the camera? A keyboard is wrong when the front edges of its keys face the camera while its player is behind it on the far side, reaching over it. It is right when the keys face the player: then the camera sees the back panel or the top of the instrument, or the player from the side.
Answer only with JSON: {"wrong": [{"picture": <its number, from 1>, "why": "one short sentence"}]} - an empty list when every keyboard faces its player.`,
        images: crops,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['wrong'],
            properties: {
                wrong: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['picture', 'why'],
                        properties: {picture: {type: 'number'}, why: {type: 'string'}},
                    },
                },
            },
        },
        instructions: 'You check generated video frames for a keyboard turned the wrong way round. Answer only with the JSON.',
    }
}

/** Is a keyboard played in the clip - its piano stem heard, on its own or in a mix? */
export const playsKeyboard = (audio: {stem?: string; mix?: string[]}[]) => audio.some(a => a.stem === 'piano' || !!a.mix?.includes('piano'))

type Ask = (options: AskOptions) => Promise<Record<string, unknown>>

/** Frames of the clip at these seconds, written to `dir` at full size. */
async function framesOf(video: string, seconds: number[], dir: string): Promise<string[]> {
    const files: string[] = []
    for (const [i, at] of seconds.entries()) {
        const file = join(dir, `frame-${i}.png`)
        await runProcess(['ffmpeg', '-y', '-v', 'error', '-ss', at.toFixed(2), '-i', video, '-frames:v', '1', file], {
            errorMessage: err => `ffmpeg could not take a frame of ${video} at ${at} s:\n${err}`,
        })
        files.push(file)
    }
    return files
}

/** The keyboard of each frame, found and cut out with a margin for the player's hands and body; frames without one are left out. */
async function keyboardCrops(frames: string[], dir: string, ask: Ask): Promise<string[]> {
    const crops: string[] = []
    for (const [i, frame] of frames.entries()) {
        const [url] = await visionUrls([frame])
        const box = (await ask(boxPrompt(url!))).box
        if (!Array.isArray(box) || box.length !== 4 || !box.every(n => typeof n === 'number')) continue
        const [x0, y0, x1, y1] = box as [number, number, number, number]
        const clamp = (n: number) => Math.min(1, Math.max(0, n))
        const [l, t, r, b] = [clamp(x0 - 0.05), clamp(y0 - 0.08), clamp(x1 + 0.05), clamp(y1 + 0.08)]
        if (r - l < 0.02 || b - t < 0.02) continue
        const crop = join(dir, `keys-${i}.png`)
        const area = `crop=iw*${(r - l).toFixed(3)}:ih*${(b - t).toFixed(3)}:iw*${l.toFixed(3)}:ih*${t.toFixed(3)}`
        await runProcess(['ffmpeg', '-y', '-v', 'error', '-i', frame, '-vf', area, crop], {
            errorMessage: err => `ffmpeg could not cut the keyboard out of ${frame}:\n${err}`,
        })
        crops.push(crop)
    }
    return crops
}

/**
 * The faults of a rendered clip: a frame early in each shot and one near its end. Whether someone is there twice is judged on the
 * whole frames; a keyboard, when one is played, on close views cut out of them. `ask` is the call (a test passes its own). Throws
 * when the model fails - the caller says so and keeps the clip as it is.
 */
export async function contentFaults(video: string, shots: {at: number}[], duration: number, keyboard: boolean, ask: Ask = askJson): Promise<ContentFault[]> {
    const starts = shots.map(s => s.at)
    const ends = [...starts.slice(1), duration]
    const seconds = starts.flatMap((at, i) => [at + Math.min(0.4, (ends[i]! - at) / 3), Math.max(at, ends[i]! - 0.3)])
    const dir = mkdtempSync(join(tmpdir(), 'clip-content-'))
    try {
        const frames = await framesOf(video, seconds, dir)
        const listed = (await ask(twicePrompt(await visionUrls(frames)))).faults
        const twice: ContentFault[] = (Array.isArray(listed) ? listed : []).map((f: {why?: unknown}) => ({fault: 'twice', why: String(f.why ?? '')}))
        if (!keyboard) return twice
        const crops = await keyboardCrops(frames, dir, ask)
        if (!crops.length) return twice
        const wrong = (await ask(keysPrompt(await visionUrls(crops)))).wrong
        const keys: ContentFault[] = (Array.isArray(wrong) ? wrong : []).slice(0, 1).map((w: {why?: unknown}) => ({fault: 'keys', why: String(w.why ?? '')}))
        return [...twice, ...keys]
    } finally {
        removeHeld(dir)
    }
}
