import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {InstrumentRest} from '../shared/direction.ts'
import type {PropActivity, PropStem} from './project.ts'
import {STEM_NAMES} from './cast-stems.ts'

// Instrument pauses set by hand (#1406): input/rests.txt, one line per pause - "bass 1:20-1:45" - for the passages where the stems
// say an instrument plays and it does not (bleed of the others in the stem, a pause shorter than a bar). They are cut out of the
// activity the shots are planned and the clips are written by (shotActivity) only, never out of the one the story beats were made
// from (propActivity): a pause changes the shots, not the story (#1115). The file stays across replans until it is changed.
// A line ending in "solo" - "guitar 3:41-3:55 solo" - marks a solo instead (#1256): the stems do not find one in a mix where the
// guitar is loud all along. Its player leads in every shot there (the shot is about them), and the story beats are told it
// the next time they are written; the shots are planned again by the next run, the beats are not redone for it.

export const RESTS_FILE = 'rests.txt'

type Range = {start: number; end: number}

const seconds = (t: string) => {
    const parts = t.split(':').map(Number)
    return parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts.length === 1 ? parts[0]! : NaN
}

/** The lines of input/rests.txt in their order; '#' starts a comment. A line that is not "<stem> <from>-<to> [solo]" is an error, with its number. */
export function parseMarks(text: string): InstrumentRest[] {
    return text.split(/\r?\n/).flatMap((raw, n) => {
        const line = raw.replace(/#.*/, '').trim()
        if (!line) return []
        const m = line.match(/^(\S+)\s+([\d:.]+)\s*-\s*([\d:.]+)(\s+solo)?$/)
        const [start, end] = m ? [seconds(m[2]!), seconds(m[3]!)] : [NaN, NaN]
        if (!m || !(STEM_NAMES as readonly string[]).includes(m[1]!) || !(start < end))
            throw new Error(
                `${RESTS_FILE} line ${n + 1}: "${raw.trim()}" - write "<stem> <from>-<to>" for a pause, e.g. "bass 1:20-1:45", or "<stem> <from>-<to> solo" for a solo; stems: ${STEM_NAMES.join(', ')}`,
            )
        return [{stem: m[1]!, start, end, ...(m[4] ? {solo: true} : {})}]
    })
}

const byStem = (marks: InstrumentRest[]): PropActivity => {
    const out: PropActivity = {}
    for (const r of marks) (out[r.stem as PropStem] ??= []).push({start: r.start, end: r.end})
    return out
}
/** The pauses of input/rests.txt per stem. */
export const parseRests = (text: string): PropActivity => byStem(parseMarks(text).filter(r => !r.solo))
/** The solos of input/rests.txt per stem. */
export const parseSolos = (text: string): PropActivity => byStem(parseMarks(text).filter(r => r.solo))

const cut = (ranges: Range[], rest: Range) =>
    ranges.flatMap(r =>
        rest.end <= r.start || rest.start >= r.end
            ? [r]
            : [...(rest.start > r.start ? [{start: r.start, end: rest.start}] : []), ...(rest.end < r.end ? [{start: rest.end, end: r.end}] : [])],
    )

/** The activity with the pauses cut out of the stems they name. */
export function withoutRests(activity: PropActivity, rests: PropActivity): PropActivity {
    return Object.fromEntries(Object.entries(activity).map(([stem, ranges]) => [stem, (rests[stem as PropStem] ?? []).reduce(cut, ranges!)])) as PropActivity
}

export const restsFile = (dir: string) => join(dir, 'input', RESTS_FILE)

/** input/rests.txt as it is - '' when there is none. */
export function restsText(dir: string): string {
    try {
        return readFileSync(restsFile(dir), 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
    }
}

/** The pauses and solos of a project as a list, in the order of the file. */
export const readRests = (dir: string): InstrumentRest[] => parseMarks(restsText(dir))

/**
 * The stem a stretch of the song is a solo of, set by hand: the one whose solo covers most of it, at least half.
 */
export function soloOf(solos: PropActivity | undefined, w: Range): string | undefined {
    let best: [string, number] | undefined
    for (const [stem, ranges] of Object.entries(solos ?? {})) {
        const covered = ranges!.reduce((sum, r) => sum + Math.max(0, Math.min(r.end, w.end) - Math.max(r.start, w.start)), 0)
        if (covered >= (w.end - w.start) / 2 && (!best || covered > best[1])) best = [stem, covered]
    }
    return best?.[0]
}

/** The lead spans the stems found, with the solos set by hand put in: inside a solo nobody else leads. */
export function withSolos(found: Partial<Record<string, Range[]>>, solos: PropActivity): Partial<Record<string, Range[]>> {
    const all = Object.values(solos).flat() as Range[]
    const out: Partial<Record<string, Range[]>> = {}
    for (const [stem, ranges] of Object.entries(found)) out[stem] = all.reduce(cut, ranges!)
    for (const [stem, ranges] of Object.entries(solos)) out[stem] = [...(out[stem] ?? []), ...ranges!].sort((a, b) => a.start - b.start)
    return Object.fromEntries(Object.entries(out).filter(([, r]) => r!.length))
}
