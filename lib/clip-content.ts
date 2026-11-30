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

/** What the model is asked of a clip: always whether someone is there twice, the keys when a keyboard is played in it. */
export function contentPrompt(images: string[], keyboard: boolean): AskOptions {
    return {
        input: `The attached images are frames of one short video clip, in order. Check them for these faults only:
- "twice": the same person is in one frame twice - two copies of one face, build and clothes side by side. Different people who only dress alike are not a fault.${
            keyboard
                ? `
- "keys": a keyboard (piano, synthesizer, organ) is turned the wrong way round: its keys face the camera while its player stands or sits behind it on the far side, reaching over it. A keyboard whose keys face its player is right - seen from the audience that means its back panel or its edge toward the camera, or the player seen from the side.`
                : ''
        }
Answer only with JSON: {"faults": [{"fault": "twice"${keyboard ? ' or "keys"' : ''}, "why": "one short sentence: what is wrong in which frame"}]} - an empty list when there is none.`,
        images,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['faults'],
            properties: {
                faults: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['fault', 'why'],
                        properties: {fault: {enum: keyboard ? ['twice', 'keys'] : ['twice']}, why: {type: 'string'}},
                    },
                },
            },
        },
        instructions: 'You check generated video clips for visible faults. Answer only with the JSON.',
    }
}

/** Is a keyboard played in the clip - its piano stem heard, on its own or in a mix? */
export const playsKeyboard = (audio: {stem?: string; mix?: string[]}[]) => audio.some(a => a.stem === 'piano' || !!a.mix?.includes('piano'))

/** Frames of the clip at these seconds, as small pictures for the vision model. */
async function framesOf(video: string, seconds: number[]): Promise<string[]> {
    const dir = mkdtempSync(join(tmpdir(), 'clip-content-'))
    try {
        const files: string[] = []
        for (const [i, at] of seconds.entries()) {
            const file = join(dir, `frame-${i}.png`)
            await runProcess(['ffmpeg', '-y', '-v', 'error', '-ss', at.toFixed(2), '-i', video, '-frames:v', '1', file], {
                errorMessage: err => `ffmpeg could not take a frame of ${video} at ${at} s:\n${err}`,
            })
            files.push(file)
        }
        return await visionUrls(files)
    } finally {
        removeHeld(dir)
    }
}

/**
 * The faults of a rendered clip: a frame early in each shot and one near its end, judged at once. `ask` is the call (a test
 * passes its own). Throws when the model fails - the caller says so and keeps the clip as it is.
 */
export async function contentFaults(
    video: string,
    shots: {at: number}[],
    duration: number,
    keyboard: boolean,
    ask: (options: AskOptions) => Promise<{faults?: {fault?: unknown; why?: unknown}[]}> = askJson,
): Promise<ContentFault[]> {
    const starts = shots.map(s => s.at)
    const ends = [...starts.slice(1), duration]
    const seconds = starts.flatMap((at, i) => [at + Math.min(0.4, (ends[i]! - at) / 3), Math.max(at, ends[i]! - 0.3)])
    const answer = await ask(contentPrompt(await framesOf(video, seconds), keyboard))
    return (answer.faults ?? []).flatMap(f =>
        f.fault === 'twice' || (keyboard && f.fault === 'keys') ? [{fault: f.fault as ContentFault['fault'], why: String(f.why ?? '')}] : [],
    )
}
