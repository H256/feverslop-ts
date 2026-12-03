import type {BeatShots} from './project.ts'

// A shot that shows the movement of the shot before it again is one longer shot with it (narziss beat-11: "leans forward" four times,
// only the camera different). The code finds the clear ones by their words; the planner's words vary, so a pair in between is asked.
export const SAME_MOVE = 0.8
export const MAYBE_SAME = 0.5

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])

/** How much of two texts is the same words: the shared ones over the longer text, 0-1. */
export function likeness(a: string, b: string): number {
    const [x, y] = [words(a), words(b)]
    return [...x].filter(w => y.has(w)).length / Math.max(x.size, y.size, 1)
}

/** Where each shot of a beat is, numbered as planned before any merge (1-based): its clip, and whether its cut may go. */
export type ShotSpot = {clip: number; opens: boolean; fixed: boolean}

/** The shot numbers a plan still has, in order: every planned one but those merged into the shot before them. */
export const remaining = (plan: BeatShots, count: number) => Array.from({length: count}, (_, i) => i + 1).filter(n => !plan.merged?.includes(n))

/**
 * The pairs of neighbouring shots that could be one: in the same clip, the second not opening it and not on a fixed cut (a break of
 * the band). `b` is the shot number that would go.
 */
export function mergePairs(plan: BeatShots, spots: ShotSpot[]): {b: number; a: number; likeness: number}[] {
    const numbers = remaining(plan, spots.length)
    if (numbers.length !== plan.shots.length) return []
    const out: {b: number; a: number; likeness: number}[] = []
    for (let i = 1; i < numbers.length; i++) {
        const [a, b] = [numbers[i - 1]!, numbers[i]!]
        const spot = spots[b - 1]!
        if (spot.opens || spot.fixed || spots[a - 1]!.clip !== spot.clip) continue
        const [first, second] = [plan.shots[i - 1]!.action, plan.shots[i]!.action]
        if (!first || !second) continue
        out.push({a, b, likeness: likeness(first, second)})
    }
    return out
}

/** Shot `b` (its number before any merge) goes into the shot before it: the plan loses it and the clip one cut. */
export function mergeShot(plan: BeatShots, b: number, count: number) {
    const i = remaining(plan, count).indexOf(b)
    if (i < 1) return
    plan.shots.splice(i, 1)
    plan.merged = [...(plan.merged ?? []), b].sort((x, y) => x - y)
}

/** The clear repeats merged until none is left - no call. Returns the numbers merged. */
export function mergeClearRepeats(plan: BeatShots, spots: ShotSpot[]): number[] {
    const done: number[] = []
    for (;;) {
        const pair = mergePairs(plan, spots).find(p => p.likeness >= SAME_MOVE)
        if (!pair) return done
        mergeShot(plan, pair.b, spots.length)
        done.push(pair.b)
    }
}
