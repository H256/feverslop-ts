import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {InstrumentRest} from '../shared/direction.ts'
import type {PropActivity, PropStem} from './project.ts'
import {STEM_NAMES} from './cast-stems.ts'

// Instrument pauses set by hand (#1406): input/rests.txt, one line per pause - "bass 1:20-1:45" - for the passages where the stems
// say an instrument plays and it does not (bleed of the others in the stem, a pause shorter than a bar). They are cut out of the
// activity the shots are planned and the clips are written by (shotActivity) only, never out of the one the story beats were made
// from (propActivity): a pause changes the shots, not the story (#1115). The file stays across replans until it is changed.

export const RESTS_FILE = 'rests.txt'

type Range = {start: number; end: number}

const seconds = (t: string) => {
    const parts = t.split(':').map(Number)
    return parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts.length === 1 ? parts[0]! : NaN
}

/** The pauses of input/rests.txt per stem; '#' starts a comment. A line that is not "<stem> <from>-<to>" is an error, with its number. */
export function parseRests(text: string): PropActivity {
    const rests: PropActivity = {}
    text.split(/\r?\n/).forEach((raw, n) => {
        const line = raw.replace(/#.*/, '').trim()
        if (!line) return
        const m = line.match(/^(\S+)\s+([\d:.]+)\s*-\s*([\d:.]+)$/)
        const [start, end] = m ? [seconds(m[2]!), seconds(m[3]!)] : [NaN, NaN]
        if (!m || !(STEM_NAMES as readonly string[]).includes(m[1]!) || !(start < end))
            throw new Error(`${RESTS_FILE} line ${n + 1}: "${raw.trim()}" - write "<stem> <from>-<to>", e.g. "bass 1:20-1:45"; stems: ${STEM_NAMES.join(', ')}`)
        ;(rests[m[1] as PropStem] ??= []).push({start, end})
    })
    return rests
}

const cut = (ranges: Range[], rest: Range) =>
    ranges.flatMap(r =>
        rest.end <= r.start || rest.start >= r.end
            ? [r]
            : [...(rest.start > r.start ? [{start: r.start, end: rest.start}] : []), ...(rest.end < r.end ? [{start: rest.end, end: r.end}] : [])],
    )

/** The activity with the pauses cut out of the stems they name. */
export function withoutRests(activity: PropActivity, rests: PropActivity): PropActivity {
    return Object.fromEntries(
        Object.entries(activity).map(([stem, ranges]) => [stem, (rests[stem as PropStem] ?? []).reduce(cut, ranges!)]),
    ) as PropActivity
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

export const flatRests = (rests: PropActivity): InstrumentRest[] =>
    Object.entries(rests).flatMap(([stem, ranges]) => ranges!.map(r => ({stem, start: r.start, end: r.end})))

/** The pauses of a project as a list, in the order of the file. */
export const readRests = (dir: string): InstrumentRest[] => flatRests(parseRests(restsText(dir)))
