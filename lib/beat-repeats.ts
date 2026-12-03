// more beats than this that repeat an earlier one make the beats a loop (#1305)
export const LOOP_LIMIT = 3

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])

/** How many beats say nearly the same as an earlier one: four in five of their words shared. */
export function repeatedBeats(summaries: string[]): number {
    const seen: Set<string>[] = []
    let repeats = 0
    for (const summary of summaries) {
        const own = words(summary)
        const same = seen.some(other => {
            const shared = [...own].filter(w => other.has(w)).length
            return shared / Math.max(own.size, other.size, 1) >= 0.8
        })
        if (same) repeats++
        seen.push(own)
    }
    return repeats
}
