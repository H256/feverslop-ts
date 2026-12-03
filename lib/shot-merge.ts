import type {BeatShots} from './project.ts'

// A shot that shows the movement of the shot before it again is one longer shot with it (narziss beat-11: "leans forward" four times,
// only the camera different) - also across a clip's first cut and from one beat to the next. The code finds the clear ones by their words; the planner's words vary, so a pair in between is asked.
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

export type MergePair = {a: number; b: number; likeness: number; drop: number}

/**
 * The pairs of neighbouring shots that could be one. In one clip the second goes (`drop`), the first runs on. Across a clip's
 * first cut the first goes instead and the shot before it runs on: a clip never loses its opening shot - so a pair whose first
 * shot opens its own clip, or sits on a fixed cut (a break of the band), stays.
 */
export function mergePairs(plan: BeatShots, spots: ShotSpot[]): MergePair[] {
    const numbers = remaining(plan, spots.length)
    if (numbers.length !== plan.shots.length) return []
    const out: MergePair[] = []
    for (let i = 1; i < numbers.length; i++) {
        const [a, b] = [numbers[i - 1]!, numbers[i]!]
        const drop = dropOf(spots, a, b)
        const [first, second] = [plan.shots[i - 1]!.action, plan.shots[i]!.action]
        if (!drop || !first || !second) continue
        out.push({a, b, drop, likeness: likeness(first, second)})
    }
    return out
}

const mayGo = (spot: ShotSpot | undefined) => !!spot && !spot.opens && !spot.fixed

function dropOf(spots: ShotSpot[], a: number, b: number): number | undefined {
    const [x, y] = [spots[a - 1]!, spots[b - 1]!]
    if (x.clip === y.clip) return mayGo(y) ? b : undefined
    return mayGo(x) ? a : undefined
}

/**
 * The last shot of a beat against the first of the next (narziss beat-01/02: "leans closer to the water" ends one, opens the
 * other). The next beat opens a clip, so the last shot of the first beat goes - when it does not open its own clip.
 */
export function beatBoundPair(prev: BeatShots, prevSpots: ShotSpot[], next: BeatShots): MergePair | undefined {
    const numbers = remaining(prev, prevSpots.length)
    if (numbers.length !== prev.shots.length || numbers.length < 2) return
    const a = numbers.at(-1)!
    const [first, second] = [prev.shots.at(-1)?.action, next.shots[0]?.action]
    if (!mayGo(prevSpots[a - 1]) || !first || !second) return
    return {a, b: 1, drop: a, likeness: likeness(first, second)}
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
        mergeShot(plan, pair.drop, spots.length)
        done.push(pair.drop)
    }
}
