import {breakCuts, clipCuts, shotsOfClips} from './compose.ts'
import type {BeatSpots} from './delivery.ts'
import type {BeatShots, Project, ShotPlan} from './project.ts'
import {asBeatShots} from './shot-plan.ts'

// What the rules of a delivery need of the cut of a project (#1277): where each shot of a beat is and how long it is, and which
// shots the director edited.

type CutsInput = Omit<Parameters<typeof clipCuts>[0], 'unmerged'>

export function beatSpots(input: CutsInput): Record<string, BeatSpots> {
    const planned = {...input, unmerged: true}
    const clips = shotsOfClips(planned)
    const [cuts, fixed] = [clipCuts(planned), breakCuts(planned)]
    const length = new Map(input.slots.map(slot => [slot.id, slot.end - slot.start]))
    return Object.fromEntries(
        [...clips].map(([beat, list]) => {
            const spots: BeatSpots = {spots: [], seconds: []}
            list.forEach((clip, k) => {
                const at = cuts.get(clip.clip) ?? [0]
                clip.shots.forEach((_, j) => {
                    spots.spots.push({clip: k, opens: j === 0, fixed: (fixed.get(clip.clip) ?? []).includes(at[j]!)})
                    spots.seconds.push((at[j + 1] ?? length.get(clip.clip)!) - at[j]!)
                })
            })
            return [beat, spots]
        }),
    )
}

/** A shot is the director's when it differs from the one the planner wrote in its place. */
export function editedShots(original: Project['shotMoments'], directed: Record<string, BeatShots>) {
    const edited = new Set<ShotPlan>()
    for (const [beat, plan] of Object.entries(directed)) {
        const before = original?.[beat] && asBeatShots(original[beat])
        if (!before) continue
        const written = new Set(before.shots.map(s => JSON.stringify(s)))
        for (const shot of plan.shots) if (!written.has(JSON.stringify(shot))) edited.add(shot)
    }
    // by content: the rules work on a copy
    const keys = new Set([...edited].map(s => JSON.stringify(s)))
    return (_beat: string, shot: ShotPlan) => keys.has(JSON.stringify(shot))
}
