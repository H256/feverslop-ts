import {round} from './frames.ts'
import type {TimedWord} from './project.ts'
import {MIN_SHOT} from './shot-cuts.ts'

// A shot counts as "active" for a stem when detected activity covers at least a fifth of its estimated
// duration, or at least MIN_ACTIVE_SEC outright - a shot is a window, not a point, so a stray bleed of a few
// tens of milliseconds near its edge shouldn't flip it to active, but a real, short riff or hit inside an
// otherwise longer shot (which fails a >50%-of-duration bar) should.
const MIN_ACTIVE_SEC = 0.3
export function isActive(window: {start: number; end: number}, ranges: {start: number; end: number}[]): boolean {
    const duration = window.end - window.start
    if (duration <= 0) return false
    const overlap = ranges.reduce((sum, r) => sum + Math.max(0, Math.min(window.end, r.end) - Math.max(window.start, r.start)), 0)
    return overlap >= duration * 0.2 || overlap >= MIN_ACTIVE_SEC
}

/**
 * When within a window a stem is heard: its active ranges there, each cut to the window - undefined when together they
 * cover (nearly) the whole window. A shot counts as active from a fifth of it on (isActive), so a riff that stops after a
 * second must not be said to go on "through the whole shot" - and neither must one heard only at the start and the end
 * of a shot with a pause between (tides 2:42: 0.3 s, three seconds of silence, 0.4 s).
 */
export function activeSpans(window: {start: number; end: number}, ranges: {start: number; end: number}[]): {start: number; end: number}[] | undefined {
    const inside = ranges
        .map(r => ({start: Math.max(window.start, r.start), end: Math.min(window.end, r.end)}))
        .filter(r => r.end > r.start)
        .sort((a, b) => a.start - b.start)
    if (!inside.length) return undefined
    const heard = inside.reduce((sum, r) => sum + r.end - r.start, 0)
    return heard >= (window.end - window.start) * 0.9 ? undefined : inside
}

/**
 * Moves every cut (but the first, at 0) that falls into a sung word to the nearest gap between words, if one is
 * within `maxShift` seconds - a cut in the middle of a word breaks the lip-sync.
 */
export function avoidWords(cuts: number[], words: TimedWord[], maxShift: number, duration: number, fixed: number[] = []) {
    const sorted = [...words].sort((a, b) => a.start - b.start)
    const moved = [...cuts]
    for (let j = 1; j < moved.length; j++) {
        const t = moved[j]!
        // the cut of a break of the band stays on it: the word is cut by it - the quiet keeps its own shot (#982)
        if (fixed.includes(t)) continue
        const k = sorted.findIndex(w => w.start < t && w.end > t)
        if (k < 0) continue
        const word = sorted[k]!
        // just before or just after the word: in the middle of the gap, at most 0.1 s away from the word
        const before = word.start - Math.min(0.1, Math.max(0, word.start - (sorted[k - 1]?.end ?? 0)) / 2)
        const after = word.end + Math.min(0.1, Math.max(0, (sorted[k + 1]?.start ?? duration) - word.end) / 2)
        // no shot shorter than MIN_SHOT comes out of a move
        const lower = moved[j - 1]! + MIN_SHOT
        const upper = (moved[j + 1] ?? duration) - MIN_SHOT
        if (lower >= upper) continue // neighbouring cuts are too close together to leave room for a move
        const options = [before, after].filter(o => Math.abs(o - t) <= maxShift && o > lower && o < upper)
        if (options.length) moved[j] = round(options.reduce((a, b) => (Math.abs(a - t) <= Math.abs(b - t) ? a : b)))
    }
    return moved
}
