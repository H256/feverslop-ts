import {jsonStamp} from '../provenance.ts'
import type {BeatShots, ShotPlan} from '../project.ts'
import {asBeatShots} from '../shot-plan.ts'

type Plans = Record<string, BeatShots | string[]>
export type ShotViewKeys = Record<string, string | string[]> // old projects store a single hash for the beat

export const shotViewInput = ({framing, camera, view, action}: ShotPlan) => ({framing, camera, view, action})

const stamp = (value: unknown) => jsonStamp(value)
const shotKeys = (plan: BeatShots) => plan.shots.map(shot => stamp([plan.staging, shotViewInput(shot)]))

/** Reuse each view whose shot still has the same camera and action in the same staging. */
export function directionViewCache(base: Plans = {}, directed: Plans = {}, views: Record<string, (number | undefined)[]> = {}, previous: ShotViewKeys = {}) {
    const keys: Record<string, string[]> = {}
    const kept: Record<string, (number | undefined)[]> = {}
    let invalidated = false
    for (const [id, value] of Object.entries(directed)) {
        const current = (keys[id] = shotKeys(asBeatShots(value)))
        const original = base[id]
        const saved = previous[id]
        // A legacy hash matching a known plan can be expanded into shot keys. If neither plan matches, keep the old
        // views once on upgrade rather than risk changing the reference of every shot that was already approved.
        const old = Array.isArray(saved) ? saved : original && (!saved || saved === stamp(original)) ? shotKeys(asBeatShots(original)) : current
        const picks = views[id]
        kept[id] = current.map((key, index) => {
            const pick = picks?.[index]
            return picks?.length === current.length && old[index] === key && pick !== undefined && pick >= 0 ? pick : undefined
        })
        if (kept[id].some(pick => pick === undefined)) invalidated = true
    }
    return {keys, kept, invalidated}
}
