// Is a reference picture in the project's look (#1228)? The clips take their look from the pictures, not from the words of their
// prompts (#1215): a picture in another style - the library's, an imported one, the user's own, one kept from before the look
// changed - breaks the look of every clip it is in. A vision model compares each such anchor with the look; the answer is kept
// by the fingerprint of the picture and the look, and asked again only when one of them changes. A picture made from its prompt
// is not asked: its prompt is written from the look. What does not match is drawn again with --restyle (lib/pipeline/pictures.ts).

import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {visionUrls} from './describe-picture.ts'
import {askJson, type AskOptions} from './llm.ts'
import {ownPictureTarget} from './own-picture.ts'
import {fileFingerprint, fingerprint, freshness} from './provenance.ts'
import type {PictureJob} from './render.ts'

export const STYLE_CHECKS_FILE = join('assets', 'style-checks.json')

export type StyleCheck = {fingerprint: string; matches: boolean; why: string}
export type StyleChecks = Record<string, StyleCheck>

type Picture = Pick<PictureJob, 'kind' | 'id' | 'file'>

export function styleCheckPrompt(image: string, lookBrief: string): AskOptions {
    return {
        input: `The attached image is a reference picture for a film: a video model takes the look of its shots from pictures like it. Is it in the look of the film below?

Judge only the medium and the style: photographed or drawn, painted, animated, built; the era and film stock or the drawing style; light, palette and texture. Not what it shows: the person, place or object, the pose and the background do not count. A plain picture on a simple background matches a look that its medium and style fit. Grain, noise, scan lines, blur and other wear are left out of reference pictures on purpose: never judge by them.

Answer only with JSON: {"matches": true or false, "why": "one short sentence: the picture's medium and style against the film's"}
---
look of the film:
${lookBrief}`,
        images: [image],
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['matches', 'why'],
            properties: {matches: {type: 'boolean'}, why: {type: 'string'}},
        },
        instructions: 'You are a film director checking that every reference picture of a film is in its look. Answer only with the JSON.',
    }
}

export function readStyleChecks(projectDir: string): StyleChecks {
    const file = join(projectDir, STYLE_CHECKS_FILE)
    if (!existsSync(file)) return {}
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'))
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
        return {}
    }
}

/** The picture a look is judged by: the anchor of its sheet, with no sheets the picture - undefined when it is made from its prompt or not there. */
function checkedFile(projectDir: string, picture: Picture, sequenceSheets: boolean): string | undefined {
    const file = join(projectDir, ownPictureTarget(picture, sequenceSheets))
    return existsSync(file) && freshness(file, '') === 'pinned' ? file : undefined
}

const checkFingerprint = (file: string, lookBrief: string) => fingerprint(fileFingerprint(file), lookBrief)

/** The pictures whose kept answer is "not in the look", for the picture and the look as they are now. */
export function offStyle(projectDir: string, pictures: Picture[], lookBrief: string | undefined, sequenceSheets: boolean): Set<string> {
    if (!lookBrief) return new Set()
    const checks = readStyleChecks(projectDir)
    return new Set(
        pictures.flatMap(picture => {
            const file = checkedFile(projectDir, picture, sequenceSheets)
            const check = checks[picture.id]
            return file && check && !check.matches && check.fingerprint === checkFingerprint(file, lookBrief) ? [picture.id] : []
        }),
    )
}

/**
 * Asks the vision model about every picture that is not made from its prompt, unless its answer is kept for this picture and look.
 * `judge` is the call (a test passes its own). Each answer is saved as it comes. Returns the answers of the pictures checked.
 */
export async function checkStyles(
    projectDir: string,
    pictures: Picture[],
    lookBrief: string,
    sequenceSheets: boolean,
    judge: (file: string, lookBrief: string) => Promise<{matches: boolean; why: string}> = judgeStyle,
): Promise<{id: string; check: StyleCheck; kept: boolean}[]> {
    const checks = readStyleChecks(projectDir)
    const results: {id: string; check: StyleCheck; kept: boolean}[] = []
    for (const picture of pictures) {
        const file = checkedFile(projectDir, picture, sequenceSheets)
        if (!file) continue
        const print = checkFingerprint(file, lookBrief)
        const kept = checks[picture.id]
        if (kept?.fingerprint === print) {
            results.push({id: picture.id, check: kept, kept: true})
            continue
        }
        const {matches, why} = await judge(file, lookBrief)
        checks[picture.id] = {fingerprint: print, matches, why}
        await Bun.write(join(projectDir, STYLE_CHECKS_FILE), JSON.stringify(checks, null, 2))
        results.push({id: picture.id, check: checks[picture.id]!, kept: false})
    }
    return results
}

async function judgeStyle(file: string, lookBrief: string) {
    const [url] = await visionUrls([file])
    const answer = await askJson<{matches: boolean; why: string}>(styleCheckPrompt(url!, lookBrief))
    return {matches: answer.matches === true, why: String(answer.why ?? '')}
}
