import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {ShotProps} from './shot-plan.ts'
import type {StoryBeat} from './project.ts'

// The user's own choice per beat over what the story planner decided (#1414): whether the band plays on screen in it. A file of its
// own beside project.json - a new plan of the beats keeps it, and a beat id that no longer exists is simply not used.
export const BEAT_CHOICES_FILE = 'beat-choices.json'
export type BeatChoices = Record<string, {performance?: boolean}>

const BEAT_ID = /^beat-\d+$/

export function readBeatChoices(dir: string): BeatChoices {
    const file = join(dir, BEAT_CHOICES_FILE)
    if (!existsSync(file)) return {}
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const choices: BeatChoices = {}
    if (raw && typeof raw === 'object')
        for (const [id, c] of Object.entries(raw as Record<string, unknown>))
            if (BEAT_ID.test(id) && c && typeof (c as {performance?: unknown}).performance === 'boolean')
                choices[id] = {performance: (c as {performance: boolean}).performance}
    return choices
}

/** Sets (true/false) or clears (undefined) the choice for one beat. */
export function writeBeatChoice(dir: string, beatId: string, performance: boolean | undefined) {
    if (!BEAT_ID.test(beatId)) throw new Error(`not a beat id: ${beatId}`)
    const choices = readBeatChoices(dir)
    if (performance === undefined) delete choices[beatId]
    else choices[beatId] = {performance}
    writeFileSync(join(dir, BEAT_CHOICES_FILE), JSON.stringify(choices, null, 2) + '\n')
}

/** The beats with the user's choices - only those: a word of the planner on it (an answer of an earlier prompt) is not taken. */
export const withBeatChoices = (beats: StoryBeat[], choices: BeatChoices): StoryBeat[] =>
    beats.map(({performance: _, ...b}) => (choices[b.id]?.performance === undefined ? b : {...b, performance: choices[b.id]!.performance}))

/** The share of shots in which somebody plays on screen (#1414) - undefined without a band. */
export function bandShare(beatProps: Record<string, ShotProps> | undefined, shotCounts: Record<string, number>) {
    if (!beatProps || !Object.keys(beatProps).length) return undefined
    const total = Object.values(shotCounts).reduce((n, c) => n + c, 0)
    const playing = Object.values(beatProps).reduce(
        (n, props) => n + (props[0]?.activePerShot.filter((_, j) => props.some(p => p.activePerShot[j])).length ?? 0),
        0,
    )
    return total ? playing / total : undefined
}
