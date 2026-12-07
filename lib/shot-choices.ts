// The user's own choice per shot of a music video (#1411), CLI first: bun run shot-choice. Kept in shot-choices.json of the project
// by shot id ("beat-09:shot2", as the Direction page names it); a shot without an entry follows the project's config. The file
// may be written by hand as well; a change rewrites the clip prompt, so the clip counts as stale.
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

export const SHOT_CHOICES_FILE = 'shot-choices.json'
/** hidden: a guitar or bass player in a medium or close shot is seen from the chest up, the striking hand out of the frame */
export type StrikingHand = 'hidden' | 'shown'
export type ShotChoice = {strikingHand?: StrikingHand}
export type ShotChoices = Record<string, ShotChoice>

export const isStrikingHand = (v: unknown): v is StrikingHand => v === 'hidden' || v === 'shown'
export const SHOT_ID = /^[\w-]+:shot[1-9]\d*$/

export function readShotChoices(dir: string): ShotChoices {
    const file = join(dir, SHOT_CHOICES_FILE)
    if (!existsSync(file)) return {}
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(`${SHOT_CHOICES_FILE} must be an object of shot ids`)
    const out: ShotChoices = {}
    for (const [id, c] of Object.entries(raw as Record<string, {strikingHand?: unknown}>)) {
        if (c && isStrikingHand(c.strikingHand)) out[id] = {strikingHand: c.strikingHand}
    }
    return out
}

/** Sets or clears (undefined) the choice of one shot; an empty file is removed from the choices, not left as {} entries. */
export function writeShotChoice(dir: string, shotId: string, strikingHand: StrikingHand | undefined): ShotChoices {
    if (!SHOT_ID.test(shotId)) throw Error(`not a shot id: ${shotId} - e.g. beat-09:shot2`)
    const all = readShotChoices(dir)
    if (strikingHand) all[shotId] = {strikingHand}
    else delete all[shotId]
    writeFileSync(join(dir, SHOT_CHOICES_FILE), JSON.stringify(all, null, 2) + '\n')
    return all
}
