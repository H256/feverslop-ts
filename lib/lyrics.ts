import type {LyricSection, LyricsTiming, MusicMap, MusicSection, Slot, SlotVocal, TimedLine, TimedWord, TranscriptWord} from './project.ts'

type ActivityRange = {start: number; end: number}
import {EARLY_FROM, leadOf} from '../shared/timing-fit.ts'
import {barSeconds, frameAt, round, secondsAt} from './frames.ts'

// Aligns the known lyrics to Whisper's transcript of the vocals stem - plain code, deterministic.

const MATCH_SIMILARITY = 0.7 // words match from this normalized Levenshtein similarity on
const SKIP_LYRIC = -0.4 // a lyric word Whisper didn't hear
const SKIP_HEARD = -0.3 // a word Whisper heard that isn't in the lyrics (ad-lib, hallucination)
const TYPICAL_WORD_SEC = 0.45 // length of a word that has to be interpolated
const SECTION_SLACK_SEC = 8 // how far a matched word may lie outside its estimated section without a penalty
const LOOP_WORDS = 3 // this many words in a row on (nearly) one timestamp are a whisper repeat-loop, not singing
const LOOP_SPREAD_SEC = 0.1
const ADLIB_GAP_SEC = 1.2 // heard words further apart than this belong to different ad-lib lines
const ADLIB_MIN_WORDS = 2
const ADLIB_MIN_ACTIVE = 0.5 // share of an ad-lib line that has to lie inside vocal activity
const ADLIB_SURE = 0.7 // ... or whisper is this sure of the words (quiet backing vocals stay under the activity threshold)
const ADLIB_MIN_WORD_PROBABILITY = 0.3
const GUESS_MIN_ACTIVE = 0.4 // share of a guessed (never heard) word that has to lie inside vocal activity - else nobody sings it
const ADLIB_REPLACES_BELOW = 0.5 // a lyric line heard less than this, with an ad-lib of its words on it, takes the ad-lib's times
const SAME_LINE_WITHIN = 1 // seconds: an ad-lib with the words of a lyric line this close is that line heard twice
export const MIN_WORD_SEC = 0.05 // shorter than this is a word without a real position - nobody can lip-sync it
const LINE_GAP_BARS = 4 // more silence than this between two words of one line: one of them was matched somewhere else
// (largest real gap inside a line over the projects folder: 3.55 bars, the wrong ones 4.2 to 30)

// Japanese, Chinese and Thai are written without spaces: a line would be one "word" and could not be placed word by word (#977)
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u
const segmenter = new Intl.Segmenter(undefined, {granularity: 'word'})

/** The words of a line: by its spaces, and where a part is written without them, by the language's own word boundaries. */
export function splitWords(text: string): string[] {
    return text.split(' ').flatMap(part => (UNSPACED.test(part) ? [...segmenter.segment(part)].filter(s => s.isWordLike).map(s => s.segment) : [part]))
}

type SungLine = {line: number; sectionIndex: number; section: string; text: string; words: string[]}

/**
 * The sung lines of the lyrics, numbered in song order - lines that are only a performance note like
 * "(Drums build rapidly)" are not sung, notes inside a line are dropped.
 */
export function sungLines(lyricSections: LyricSection[]): SungLine[] {
    const lines: SungLine[] = []
    lyricSections.forEach((section, sectionIndex) => {
        for (const raw of section.lines) {
            const text = raw
                .replace(/\([^)]*\)/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
            const words = splitWords(text).filter(w => normalizeWord(w))
            if (words.length) lines.push({line: lines.length, sectionIndex, section: section.label, text, words})
        }
    })
    return lines
}

/**
 * The lyrics without the lines that are only a performance note, "(Orchestra plays with maximum energy)": the planner reads
 * them as things to show and invents an orchestra. The song generator still gets them - they are written for it.
 */
export function withoutNoteLines(lyrics: string): string {
    return (
        lyrics
            .split('\n')
            // a blank line, not none: it still ends a run of tags, so the sections stay the ones the song was analysed with
            .map(line => (line.trim() && !line.replace(/\([^)]*\)/g, '').trim() ? '' : line))
            .join('\n')
    )
}

// "Dragon's," -> "dragons", "Über" -> "uber"
export function normalizeWord(word: string) {
    return word
        .toLowerCase()
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}]/gu, '')
}

// 1 - Levenshtein distance / length of the longer word
function similarity(a: string, b: string) {
    if (a === b) return 1
    if (!a || !b) return 0
    let previous = Array.from({length: b.length + 1}, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
        const row = [i]
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
        }
        previous = row
    }
    return 1 - previous[b.length]! / Math.max(a.length, b.length)
}

/**
 * Start and end of every sung line and word. The lyric words are aligned to the transcript words in order
 * (Needleman-Wunsch), a pair matches when the words are similar enough. Lyric words Whisper didn't hear get
 * interpolated times between their matched neighbours, grounded in `activity` (RMS vocal-activity ranges from the
 * audio, independent of whisper) when given - growled/screamed vocals whisper can't transcribe still show up
 * there, so an unheard word lands inside a real singing window instead of spread blindly across a whole gap.
 * `sections` (the estimate from the audio) is optional and only breaks ties - e.g. which of three identical
 * choruses a heard chorus belongs to. `bpm` gives the bar for keepTogether.
 */
export function alignLyrics(
    lyricSections: LyricSection[],
    heard: TranscriptWord[],
    sections?: MusicSection[],
    activity?: ActivityRange[],
    bpm?: number,
): LyricsTiming {
    const lines = sungLines(lyricSections)
    const lyric = lines.flatMap(line => line.words.map(text => ({text, norm: normalizeWord(text), line: line.line, sectionIndex: line.sectionIndex})))
    const transcript = clampToActivity(dropLoops(heard), activity)
        .map(w => ({...w, norm: normalizeWord(w.text)}))
        .filter(w => w.norm)
    const n = lyric.length
    const m = transcript.length
    if (n === 0) return {lines: []}

    // a chorus repeats its words: the same pair is compared in many cells
    const similar = new Map<string, number>()
    const similarOf = (a: string, b: string) => {
        const key = `${a}\u0000${b}`
        let sim = similar.get(key)
        if (sim === undefined) similar.set(key, (sim = similarity(a, b)))
        return sim
    }
    const matchScore = (i: number, j: number) => {
        const sim = similarOf(lyric[i]!.norm, transcript[j]!.norm)
        if (sim < MATCH_SIMILARITY) return -Infinity
        const section = sections?.[lyric[i]!.sectionIndex]
        const time = transcript[j]!.start
        const outside = section ? Math.max(0, section.start - SECTION_SLACK_SEC - time, time - section.end - SECTION_SLACK_SEC) : 0
        return 1 + sim - Math.min(0.8, outside / 20)
    }

    // score[i][j]: best alignment of lyric[0..i) with transcript[0..j); move: 0 = match, 1 = skip lyric, 2 = skip heard
    const width = m + 1
    const score = new Float64Array((n + 1) * width)
    const move = new Uint8Array((n + 1) * width)
    for (let i = 1; i <= n; i++) {
        score[i * width] = i * SKIP_LYRIC
        move[i * width] = 1
    }
    for (let j = 1; j <= m; j++) {
        score[j] = j * SKIP_HEARD
        move[j] = 2
    }
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= m; j++) {
            const match = score[(i - 1) * width + j - 1]! + matchScore(i - 1, j - 1)
            const skipLyric = score[(i - 1) * width + j]! + SKIP_LYRIC
            const skipHeard = score[i * width + j - 1]! + SKIP_HEARD
            const best = Math.max(match, skipLyric, skipHeard)
            score[i * width + j] = best
            move[i * width + j] = best === match ? 0 : best === skipLyric ? 1 : 2
        }
    }

    // lyric word -> matched transcript word
    const matchOf = new Array<number | undefined>(n)
    for (let i = n, j = m; i > 0 || j > 0;) {
        const step = move[i * width + j]
        if (step === 0) matchOf[--i] = --j
        else if (step === 1) i--
        else j--
    }
    // a line whose only matches are short words ("the", "in") most likely matched stray words - trust none of them
    for (const line of lines) {
        const own = lyric.flatMap((w, i) => (w.line === line.line && matchOf[i] !== undefined ? [i] : []))
        if (own.every(i => lyric[i]!.norm.length <= 3)) for (const i of own) matchOf[i] = undefined
    }

    const timed: (TimedWord & {sim: number})[] = lyric.map((word, i) => {
        const j = matchOf[i]
        return j === undefined
            ? {text: word.text, start: NaN, end: NaN, sim: 0}
            : {text: word.text, start: transcript[j]!.start, end: transcript[j]!.end, sim: similarity(word.norm, transcript[j]!.norm)}
    })
    if (timed.every(w => w.sim === 0))
        throw new Error('None of the lyrics were found in the transcript - is lyricsLanguage right, and are there vocals in the song?')
    interpolate(
        timed,
        lyric.map(w => w.sectionIndex),
        activity,
    )

    // a word whisper never heard was placed by guesswork: where the vocal stem is silent it is marked estimated - it stays in its
    // line (#738: with known lyrics no word is lost - "Die ich in mir verberg" lost its "Die" here), and the Timing page shows it to check
    const sungAt = (w: {start: number; end: number}) => {
        if (!activity?.length) return true
        const covered = activity.reduce((sum, r) => sum + Math.max(0, Math.min(w.end, r.end) - Math.max(w.start, r.start)), 0)
        return w.end > w.start && covered >= GUESS_MIN_ACTIVE * (w.end - w.start)
    }
    let k = 0
    const timedLines: TimedLine[] = lines.map(line => {
        const words = keepTogether(timed.slice(k, (k += line.words.length)), bpm ? (LINE_GAP_BARS * 240) / bpm : Infinity)
        return {
            line: line.line,
            sectionIndex: line.sectionIndex,
            section: line.section,
            text: line.text,
            start: words[0]!.start,
            end: words.at(-1)!.end,
            words: roomFor(words.map(w => ({text: w.text, start: w.start, end: w.end, ...(w.sim > 0 || sungAt(w) ? {} : {estimated: true})}))),
            confidence: round(words.reduce((sum, w) => sum + w.sim, 0) / words.length),
        }
    })

    const matched = new Set(matchOf.filter(j => j !== undefined))
    const heardAdlibs = adlibLines(
        transcript.flatMap((w, j) => (matched.has(j) ? [] : [w])),
        new Set(lyric.map(w => w.norm)),
        activity,
    )
    if (!heardAdlibs.length) return {lines: timedLines}

    // An ad-lib with the words of a lyric line that lies where the ad-lib is, is that line heard twice: no ad-lib - else the line was
    // there twice (#738: the outro's "Und bleib allein", once as the line and once as an ad-lib on top of it). Where the line was barely
    // heard or lies outside the singing, it takes the ad-lib's times. An ad-lib further away is a repeat the lyrics do not have.
    const adlibs = heardAdlibs.filter(adlib => {
        const line = sameLine(timedLines, adlib)
        if (!line) return true
        const silent = line.words.length > 0 && !!activity?.length && activeShare(line.start, line.end, activity) < ADLIB_MIN_ACTIVE
        if (!silent && line.confidence >= ADLIB_REPLACES_BELOW) return false
        const times = spreadOver(adlib.words, line.words.length)
        line.words = line.words.map((w, n) => ({text: w.text, start: times[n]!.start, end: times[n]!.end}))
        line.start = line.words[0]!.start
        line.end = line.words.at(-1)!.end
        line.confidence = adlib.confidence
        return false
    })

    // each ad-lib line goes right behind the heard lyric line before it, numbered after the lyric lines. It is not in lyrics.txt:
    // a suggestion, not sung until it is taken on the Timing page (bun run timing --on) - a song may repeat a line the lyrics have
    // once, and whisper may hear what nobody sings. The lyric lines stay as they are.
    const out = [...timedLines]
    adlibs.forEach((adlib, n) => {
        const before = out.findLastIndex(l => l.confidence > 0 && l.words.length > 0 && l.start <= adlib.start)
        const anchor = out[before] ?? out[0]!
        out.splice(before + 1, 0, {...adlib, line: lines.length + n, sectionIndex: anchor.sectionIndex, section: anchor.section, off: true})
    })
    return {lines: out}
}

/**
 * The words of one line are sung together: where more than `maxGap` seconds of silence part them, a word was matched to
 * the same word sung somewhere else (the first word of a bridge right after the chorus before it, 27 bars early - the
 * line's start, and with it the section's, moved there). The line is split at such gaps and keeps the part with the
 * most heard words (the first on a tie); the words of the other parts are put right before or after it, as guesses
 * (sim 0) - the vocal activity then decides whether they are sung there, like any word that was not heard.
 */
export function keepTogether<W extends {start: number; end: number; sim: number}>(words: W[], maxGap: number): W[] {
    const parts: W[][] = [[]]
    words.forEach((w, i) => {
        if (i > 0 && w.start - words[i - 1]!.end > maxGap) parts.push([])
        parts.at(-1)!.push(w)
    })
    if (parts.length === 1) return words
    const heardIn = (part: W[]) => part.filter(w => w.sim > 0).length
    const kept = parts.reduce((best, part) => (heardIn(part) > heardIn(best) ? part : best))
    const at = parts.indexOf(kept)
    const before = parts.slice(0, at).flat()
    const after = parts.slice(at + 1).flat()
    return [
        ...before.map((w, i) => ({
            ...w,
            sim: 0,
            start: round(kept[0]!.start - (before.length - i) * TYPICAL_WORD_SEC),
            end: round(kept[0]!.start - (before.length - i - 1) * TYPICAL_WORD_SEC),
        })),
        ...kept,
        ...after.map((w, i) => ({
            ...w,
            sim: 0,
            start: round(kept.at(-1)!.end + i * TYPICAL_WORD_SEC),
            end: round(kept.at(-1)!.end + (i + 1) * TYPICAL_WORD_SEC),
        })),
    ]
}

/**
 * Whisper sometimes loops on a hard stretch and writes the same words over and over on one timestamp. Such a stack
 * carries no timing at all and drags matching lyric lines to its timestamp - the stack is dropped.
 */
function dropLoops(words: TranscriptWord[]): TranscriptWord[] {
    const kept: TranscriptWord[] = []
    for (let i = 0; i < words.length;) {
        let j = i + 1
        while (j < words.length && Math.abs(words[j]!.start - words[i]!.start) <= LOOP_SPREAD_SEC) j++
        if (j - i < LOOP_WORDS) kept.push(...words.slice(i, j))
        i = j
    }
    return kept
}

/**
 * Whisper stretches a word over the pause after it (a lone "Wo" before a break lasting 4 s) - a word ends when the
 * vocal activity it starts in ends.
 */
function clampToActivity(words: TranscriptWord[], activity?: ActivityRange[]): TranscriptWord[] {
    if (!activity?.length) return words
    return words.map(w => {
        const range = activity.find(r => w.start >= r.start - 0.15 && w.start < r.end)
        return range && w.end > range.end + 0.3 ? {...w, end: Math.max(w.start + MIN_WORD_SEC, range.end)} : w
    })
}

const wordsOf = (text: string) => text.split(/\s+/).map(normalizeWord).filter(Boolean)
/** The share of a stretch that lies inside vocal activity. */
const activeShare = (start: number, end: number, activity: ActivityRange[]) =>
    end > start ? activity.reduce((sum, r) => sum + Math.max(0, Math.min(end, r.end) - Math.max(start, r.start)), 0) / (end - start) : 0
/** How far apart two stretches are, 0 when they overlap. */
const apart = (a: {start: number; end: number}, b: {start: number; end: number}) => Math.max(0, a.start - b.end, b.start - a.end)

/** The lyric line an ad-lib is: the same words (similar enough), at most SAME_LINE_WITHIN seconds away - the nearest. */
function sameLine(lines: TimedLine[], adlib: TimedLine): TimedLine | undefined {
    const words = wordsOf(adlib.text).join(' ')
    return lines
        .filter(
            line =>
                !line.adlib &&
                line.words.length > 0 &&
                similarity(wordsOf(line.text).join(' '), words) >= MATCH_SIMILARITY &&
                apart(line, adlib) <= SAME_LINE_WITHIN,
        )
        .sort((a, b) => apart(a, adlib) - apart(b, adlib))[0]
}

/**
 * A guessed word with no length gets its share of the heard word next to it, by letters - whisper heard two words as one ("Die ich"
 * as "dich", 1.9 s): the guess stood at its start with nothing left. A word of no length is sung in no clip.
 */
function roomFor(words: TimedWord[]): TimedWord[] {
    const out = words.map(w => ({...w}))
    out.forEach((w, n) => {
        if (!w.estimated || w.end - w.start >= MIN_WORD_SEC) return
        const next = out[n + 1],
            before = out[n - 1]
        const giver =
            next && !next.estimated && next.end - next.start >= 2 * MIN_WORD_SEC
                ? next
                : before && !before.estimated && before.end - before.start >= 2 * MIN_WORD_SEC
                  ? before
                  : undefined
        if (!giver) return
        const share = Math.max(
            MIN_WORD_SEC,
            Math.min(giver.end - giver.start - MIN_WORD_SEC, ((giver.end - giver.start) * w.text.length) / (w.text.length + giver.text.length)),
        )
        if (giver === next) {
            w.start = giver.start
            w.end = round(giver.start + share)
            giver.start = w.end
        } else {
            w.end = giver.end
            w.start = round(giver.end - share)
            giver.end = w.start
        }
    })
    return out
}

/** `count` word times from the words heard: one to one when the counts agree, else the span shared out evenly. */
function spreadOver(heard: TimedWord[], count: number): {start: number; end: number}[] {
    if (heard.length === count) return heard.map(w => ({start: w.start, end: w.end}))
    const start = heard[0]!.start,
        step = (heard.at(-1)!.end - start) / count
    return Array.from({length: count}, (_, n) => ({start: round(start + n * step), end: round(start + (n + 1) * step)}))
}

/**
 * What is wrong with the timing against the lyrics (#738): with known lyrics nothing is lost and nothing added. Every line of
 * lyrics.txt is there once, placed, with its own words; an ad-lib is fine (a suggestion until taken). The pipeline and the Timing
 * page say these - the code does not guess a fix.
 */
export function lyricsProblems(timing: LyricsTiming, lyricSections: LyricSection[]): {line: number; text: string; problem: string}[] {
    const problems: {line: number; text: string; problem: string}[] = []
    for (const expected of sungLines(lyricSections)) {
        const found = timing.lines.filter(l => !l.adlib && l.line === expected.line)
        if (!found.length) {
            problems.push({line: expected.line, text: expected.text, problem: 'missing from the timing'})
            continue
        }
        if (found.length > 1) problems.push({line: expected.line, text: expected.text, problem: `there ${found.length} times`})
        const line = found[0]!
        if (line.off) continue
        if (!line.words.length) {
            problems.push({line: expected.line, text: expected.text, problem: 'not placed'})
            continue
        }
        const sung = line.words.map(w => normalizeWord(w.text)).join(' ')
        const written = expected.words.map(normalizeWord).join(' ')
        // words split at a cut (joined) are one word of the lyrics
        if (sung !== written && vocalText(line.words).split(/\s+/).map(normalizeWord).join(' ') !== written)
            problems.push({line: expected.line, text: expected.text, problem: `its words are "${vocalText(line.words)}"`})
    }
    return problems
}

/**
 * The words whisper heard that match no lyric word - a singer repeating the hook longer than lyrics.txt says, adlibs.
 * They are real singing when they sound like the song's own words and sit in vocal activity (whisper's other
 * inventions like "AAAAAAAA" fail the first test), so they become lines of their own that the singer lip-syncs.
 */
function adlibLines(unmatched: (TranscriptWord & {norm: string})[], vocabulary: Set<string>, activity?: ActivityRange[]): TimedLine[] {
    const real = unmatched.filter(
        w => w.end > w.start && w.probability >= ADLIB_MIN_WORD_PROBABILITY && [...vocabulary].some(v => similarity(v, w.norm) >= MATCH_SIMILARITY),
    )
    const groups: (typeof real)[] = []
    for (const word of real) {
        const group = groups.at(-1)
        if (group && word.start - group.at(-1)!.end <= ADLIB_GAP_SEC) group.push(word)
        else groups.push([word])
    }
    return groups
        .filter(g => g.length >= ADLIB_MIN_WORDS)
        .flatMap(group => {
            const start = group[0]!.start
            const end = group.at(-1)!.end
            const sure = group.length >= 3 && group.reduce((sum, w) => sum + w.probability, 0) / group.length >= ADLIB_SURE
            if (activity?.length && !sure) {
                const active = activity.reduce((sum, r) => sum + Math.max(0, Math.min(end, r.end) - Math.max(start, r.start)), 0)
                if (active / (end - start) < ADLIB_MIN_ACTIVE) return []
            }
            return [
                {
                    line: -1,
                    sectionIndex: -1,
                    section: '',
                    text: group.map(w => w.text).join(' '),
                    start,
                    end,
                    words: group.map(({text, start, end}) => ({text, start, end})),
                    confidence: round(group.reduce((sum, w) => sum + w.probability, 0) / group.length),
                    adlib: true,
                },
            ]
        })
}

/**
 * Times for the unmatched words, in place. When `activity` covers enough of the gap between the two matched
 * neighbours, the run is spread proportionally across every real activity range in that gap (see
 * `spreadOverActivity`) - grounded in actual singing/screaming, not guesswork. Otherwise it falls back to a
 * blind split: the words of the previous matched word's section follow it, the rest lead up to the next
 * matched word - so an unheard line before an instrumental gap doesn't get stretched over the whole gap.
 */
function interpolate(words: TimedWord[], sectionOf: number[], activity?: ActivityRange[]) {
    const known = (i: number) => !Number.isNaN(words[i]!.start)
    for (let a = 0; a < words.length; a++) {
        if (known(a)) continue
        let b = a
        while (b + 1 < words.length && !known(b + 1)) b++
        const count = b - a + 1
        const prev = a > 0 ? a - 1 : undefined
        const next = b + 1 < words.length ? b + 1 : undefined
        const lo = prev !== undefined ? words[prev]!.end : Math.max(0, words[next!]!.start - count * TYPICAL_WORD_SEC)
        const hi = next !== undefined ? words[next]!.start : lo + count * TYPICAL_WORD_SEC

        const spread = activity?.length ? spreadOverActivity(lo, hi, count, activity) : undefined
        if (spread) {
            for (let i = a; i <= b; i++) Object.assign(words[i]!, spread[i - a])
            a = b
            continue
        }

        const per = Math.max(0, Math.min(TYPICAL_WORD_SEC, (hi - lo) / count))
        let split = a
        if (next === undefined) split = b + 1
        else if (prev !== undefined) while (split <= b && sectionOf[split] === sectionOf[prev]) split++
        for (let i = a; i < split; i++) Object.assign(words[i]!, {start: round(lo + (i - a) * per), end: round(lo + (i - a + 1) * per)})
        for (let i = split; i <= b; i++) Object.assign(words[i]!, {start: round(hi - (b + 1 - i) * per), end: round(hi - (b - i) * per)})
        a = b
    }
}

// Spreads `count` words proportionally (by duration) across every activity range that overlaps [lo, hi] - a
// gap can straddle several separate sung/screamed bursts, and packing every word into just the loudest one
// (the old behaviour) silently ignored the rest. Falls back to undefined (blind spread) when the real overlap
// is too thin to place `count` words in without stacking them on top of each other.
function spreadOverActivity(lo: number, hi: number, count: number, activity: ActivityRange[]): {start: number; end: number}[] | undefined {
    const segments = activity.map(r => ({start: Math.max(lo, r.start), end: Math.min(hi, r.end)})).filter(r => r.end > r.start)
    const total = segments.reduce((sum, s) => sum + (s.end - s.start), 0)
    if (!segments.length || total < count * 0.15) return undefined

    // words per segment, proportional to its share of the covered duration - largest fractional remainder
    // first, so the per-segment counts always add up to exactly `count`
    const raw = segments.map(s => (count * (s.end - s.start)) / total)
    const counts = raw.map(Math.floor)
    let remaining = count - counts.reduce((a, b) => a + b, 0)
    for (const [, i] of raw.map((r, i) => [r - counts[i]!, i] as const).sort((a, b) => b[0] - a[0])) {
        if (remaining <= 0) break
        counts[i]!++
        remaining--
    }

    const words: {start: number; end: number}[] = []
    segments.forEach((seg, i) => {
        const n = counts[i]!
        if (!n) return
        const per = Math.min(TYPICAL_WORD_SEC, (seg.end - seg.start) / n)
        for (let w = 0; w < n; w++) words.push({start: round(seg.start + w * per), end: round(seg.start + (w + 1) * per)})
    })
    return words.length === count ? words : undefined
}

/**
 * Real section boundaries from the sung lines: a section with vocals starts at its first line, snapped back to the
 * downbeat before it (for pickups). Sections without vocals (Intro, Guitar Solo, ...) keep their estimated start,
 * moved into the gap between the vocals around them.
 */
export function refineSections(music: MusicMap, lyricSections: LyricSection[], timing: LyricsTiming): MusicSection[] {
    const estimated = music.sections
    if (estimated.length !== lyricSections.length) return estimated
    const barSec = barSeconds(music)
    const downbeats = music.downbeats
    const tolerance = 0.15
    const snapDown = (t: number) => {
        const d = downbeats.findLast(d => d <= t + tolerance)
        return d !== undefined && t - d <= barSec + tolerance ? d : t
    }
    const snapUp = (t: number) => downbeats.find(d => d >= t - tolerance) ?? music.durationSec

    // a wordless sound is placed by hand wherever it is heard - an intro's shriek says nothing about where a section's lines start
    const linesOf = (i: number) => timing.lines.filter(l => l.sectionIndex === i && !l.wordless)
    // a first line with confidence 0 was never actually heard - it's fully interpolated, spread across
    // whatever activity happened to overlap a (possibly huge) gap between real matches elsewhere in the song,
    // and isn't grounded enough to anchor where the section itself starts - the acoustic estimate is safer
    const vocalStart = estimated.map((_, i) => {
        const first = linesOf(i)[0]
        return first && first.confidence > 0 ? snapDown(first.start) : undefined
    })

    const starts: number[] = []
    estimated.forEach((section, i) => {
        let start: number
        if (i === 0) start = 0
        else if (vocalStart[i] !== undefined) start = vocalStart[i]!
        else {
            const sungBefore = timing.lines.filter(l => l.sectionIndex < i).at(-1)
            const lower = sungBefore ? snapUp(sungBefore.end) : 0
            const upper = vocalStart.slice(i + 1).find(t => t !== undefined) ?? music.durationSec
            // a section without lyrics right after a sung one starts where those vocals end, whatever it is (a solo, an
            // interlude, a break): the acoustic estimate is only a guess inside the gap, and it put one 40 s late
            // (tides-of-eternal-flame), its clips labelled as the chorus before it and staged with singing. Only after a last
            // line that was really heard - an interpolated one says nothing about where the vocals end. A sung section whose
            // first line was not heard, and a second section without lyrics in a row, keep the estimate; an estimate outside
            // the gap is wrong - the section then starts right after the vocals before it too
            const lastBefore = linesOf(i - 1).at(-1)
            const afterSung = !linesOf(i).length && lastBefore !== undefined && lastBefore.confidence > 0
            start = !afterSung && section.start >= lower && section.start <= upper - barSec ? section.start : lower
        }
        // at least a bar per section
        const previous = starts.at(-1)
        if (previous !== undefined && start < previous + barSec - tolerance) start = snapUp(previous + barSec)
        starts.push(Math.min(start, music.durationSec))
    })

    return estimated.map((section, i) => {
        const start = starts[i]!
        const end = starts[i + 1] ?? music.durationSec
        const energies = downbeats
            .map((t, b) => ({t, e: music.barEnergy[b] ?? 0}))
            .filter(b => b.t >= start - 0.05 && b.t < end - 0.05)
            .map(b => b.e)
        return {
            label: section.label,
            start: round(start),
            end: round(end),
            energy: energies.length ? round(energies.reduce((a, b) => a + b, 0) / energies.length) : section.energy,
        }
    })
}

/**
 * The first word of a line starts where its sound does. The alignment gives the first word after a pause the time the pause began, so its
 * box covers silence - up to a second - and a clip shows the mouth move before anything is sung (a chorus line sung twice: once in the
 * silence, once for real). Measured on the loudness of the vocals stem (`peaks`, shared/timing-fit.ts) and not on the transcript: a
 * start moves only later, never past what is left of the word, and a line placed by hand stays. `moved` says what changed, by line.
 */
export function tightenStarts(timing: LyricsTiming, peaks: number[]): {timing: LyricsTiming; moved: {line: number; by: number}[]} {
    const moved: {line: number; by: number}[] = []
    const lines = timing.lines.map(line => {
        const first = line.words[0]
        if (line.byHand || !first) return line
        const lead = leadOf(line.words, peaks)
        const by = Math.min(lead, first.end - first.start - MIN_WORD_SEC)
        if (lead < EARLY_FROM || by <= 0) return line
        moved.push({line: line.line, by: round(by)})
        const start = round(first.start + by)
        return {...line, start, words: [{...first, start}, ...line.words.slice(1)]}
    })
    return {timing: {...timing, lines}, moved}
}

/** The timing without the lines left out on the Timing page (`off`): what is sung. */
export const sungOnly = (timing: LyricsTiming): LyricsTiming => (timing.lines.some(l => l.off) ? {...timing, lines: timing.lines.filter(l => !l.off)} : timing)

/** Reassemble source parts; hyphens describe only fragments at the edges of a clip. */
export function vocalText(words: TimedWord[], trailing = false, leading = !!words[0]?.joined): string {
    return (leading ? '-' : '') + words.map((w, i) => `${i && !w.joined ? ' ' : ''}${w.text}`).join('') + (trailing ? '-' : '')
}

/**
 * The words sung inside a clip, grouped per line. A word belongs to the clip whose frames contain its start
 * (lib/frames.ts), times are relative to the clip's first frame.
 */
export function slotVocals(slot: Pick<Slot, 'start' | 'end'>, timing: LyricsTiming): SlotVocal[] {
    const first = frameAt(slot.start)
    const last = frameAt(slot.end)
    const origin = secondsAt(first)
    const relative = (w: TimedWord) => ({...w, start: round(w.start - origin), end: round(w.end - origin)})

    return sungOnly(timing).lines.flatMap(line => {
        const selected = line.words.filter(w => w.end - w.start >= MIN_WORD_SEC && frameAt(w.start) >= first && frameAt(w.start) < last)
        const words = selected.map(relative)
        const trailing = !!line.words[line.words.indexOf(selected.at(-1)!) + 1]?.joined
        return words.length
            ? [
                  {
                      line: line.line,
                      text: vocalText(words, trailing),
                      start: words[0]!.start,
                      end: words.at(-1)!.end,
                      words,
                      ...(line.wordless ? {wordless: true} : {}),
                  },
              ]
            : []
    })
}

// lines worth a look by hand
export const lowConfidence = (timing: LyricsTiming, below = 0.5): TimedLine[] => timing.lines.filter(l => l.confidence < below)
