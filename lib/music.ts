import {removeHeld} from './previous-output.ts'
import {existsSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, join} from 'node:path'
import type {
    Assignment,
    Character,
    InstrumentStems,
    LyricSection,
    LyricsTiming,
    MusicMap,
    Slot,
    SlotVocal,
    Stems,
    StoryBeat,
    Timeline,
    Transcript,
} from './project.ts'
import {refineSections, slotVocals, vocalText} from './lyrics.ts'
import {barSeconds, formatTime, round} from './frames.ts'
import {log} from './log.ts'
import {lastLines, runProcess, SHORT_PROCESS_TIMEOUT_MS} from './process.ts'
import {loadWhisperSettings, whisperOptions} from './settings.ts'

/**
 * "[Verse 1]\n[Low, gravelly vocals]\nline\nline" -> [{label: 'Verse 1', notes: ['Low, gravelly vocals'], lines: [...]}]
 * Tags on lines right after each other - no lyric line and no blank line between them - are one section: the first names
 * it, the others say how it sounds (the way Suno writes a part). Read one section per tag, a description became a section
 * of its own with an invented boundary, since the song analysis cuts the song into exactly as many sections as there are
 * labels. A blank line or a lyric line ends the run of tags: "[Guitar Solo]\n\n[Bridge]" are two sections.
 * perTag: one section per tag, as it was read before - for a project whose song analysis was made with those labels.
 */
export function parseLyricSections(lyrics: string, perTag = false): LyricSection[] {
    const sections: LyricSection[] = []
    let afterTag = false
    for (const raw of lyrics.split('\n')) {
        const line = raw.trim()
        const tag = line.match(/^\[(.+)]$/)
        if (tag && afterTag && !perTag) (sections.at(-1)!.notes ??= []).push(tag[1]!.trim())
        else if (tag) sections.push({label: tag[1]!.trim(), lines: []})
        else if (line) sections.at(-1)?.lines.push(line)
        afterTag = Boolean(tag)
    }
    return sections
}

/**
 * The sections of a project's lyrics: read per tag, as before, while its song analysis (`analyzed`, the labels of music.sections)
 * was made with those labels - else every project with a heading and description tags would analyze its song again on the
 * next run, and redo everything built on it (beats, shots, clips). --redo=music reads them as one section.
 */
export function projectLyricSections(lyrics: string, analyzed?: string[]): LyricSection[] {
    const sections = parseLyricSections(lyrics)
    const perTag = parseLyricSections(lyrics, true)
    const analyzedWith = (read: LyricSection[]) => analyzed !== undefined && read.map(s => s.label).join('|') === analyzed.join('|')
    return !analyzedWith(sections) && analyzedWith(perTag) ? perTag : sections
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function musicMapProblem(value: unknown): string | undefined {
    if (!isRecord(value)) return 'expected an object'
    if (!isFiniteNumber(value.bpm) || !isFiniteNumber(value.durationSec)) return 'bpm and durationSec must be finite numbers'
    if (value.beatsPerBar !== undefined && value.beatsPerBar !== 3 && value.beatsPerBar !== 4) return 'beatsPerBar must be 3 or 4'
    if (!Array.isArray(value.downbeats) || !value.downbeats.every(isFiniteNumber)) return 'downbeats must be an array of finite numbers'
    if (!Array.isArray(value.barEnergy) || !value.barEnergy.every(isFiniteNumber)) return 'barEnergy must be an array of finite numbers'
    if (
        !Array.isArray(value.sections) ||
        !value.sections.every(
            section =>
                isRecord(section) &&
                typeof section.label === 'string' &&
                isFiniteNumber(section.start) &&
                isFiniteNumber(section.end) &&
                isFiniteNumber(section.energy),
        )
    )
        return 'sections must contain {label, start, end, energy}'
    return undefined
}

export function transcriptProblem(value: unknown): string | undefined {
    if (!isRecord(value) || !Array.isArray(value.words)) return 'expected an object with a words array'
    if (
        !value.words.every(
            word =>
                isRecord(word) && typeof word.text === 'string' && isFiniteNumber(word.start) && isFiniteNumber(word.end) && isFiniteNumber(word.probability),
        )
    )
        return 'words must contain {text, start, end, probability}'
    if (
        value.activity !== undefined &&
        (!Array.isArray(value.activity) || !value.activity.every(range => isRecord(range) && isFiniteNumber(range.start) && isFiniteNumber(range.end)))
    )
        return 'activity must contain {start, end} ranges'
    return undefined
}

// the Python helpers by absolute path: the run may be started from any working directory
const pythonTool = (name: string) => join(import.meta.dir, '..', 'tools', name)

export async function analyzeSong(songFile: string, labels: string[]): Promise<MusicMap> {
    const stdout = await runProcess(['uv', 'run', '--locked', pythonTool('analyze_song.py'), songFile, JSON.stringify(labels)], {
        errorMessage: err => `Song analysis failed:\n${err}`,
    })
    let result: unknown
    try {
        result = JSON.parse(stdout)
    } catch (error) {
        throw new Error(`Song analysis returned invalid JSON: ${(error as Error).message}`)
    }
    const problem = musicMapProblem(result)
    if (problem) throw new Error(`Song analysis returned invalid data: ${problem}`)
    return result as MusicMap
}

// The song's stems as WAV files in <projectDir>/stems/, paths relative to the project. demucs htdemucs_ft gives vocals,
// drums, bass and other - the cleanest vocals of the demucs family, for the lip-sync reference and the transcription.
// htdemucs_6s then adds guitar and piano on top (never overwriting those four): a song is separated once, also for the
// library (lib/song-library.ts), and a guitarist or a pianist found later in the story needs no second pass.
export async function separateStems(songFile: string, projectDir: string): Promise<Stems> {
    await runVocalsTool(['separate', songFile, join(projectDir, 'stems')], 'Stem separation')
    const instruments = await separateInstrumentStems(songFile, projectDir, ['guitar', 'piano'])
    const names = ['vocals', 'drums', 'bass', 'other'] as const
    return {...(Object.fromEntries(names.map(name => [name, `stems/${name}.wav`])) as Record<(typeof names)[number], string>), ...instruments}
}

// htdemucs_6s: guitar/piano only, on top of the htdemucs_ft stems already on disk (never overwritten - see
// tools/vocals.py) - run only for the instruments a character's propStem actually needs, since htdemucs_ft's
// "other" stem (used for every other propStem) is too coarse to time a guitar's or piano's own entry against.
export async function separateInstrumentStems(songFile: string, projectDir: string, names: ('guitar' | 'piano')[]): Promise<InstrumentStems> {
    await runVocalsTool(['separate', songFile, join(projectDir, 'stems'), 'htdemucs_6s', ...names], 'Instrument stem separation')
    return Object.fromEntries(names.map(name => [name, `stems/${name}.wav`])) as InstrumentStems
}

// Whisper (large-v3, large-v3-turbo on a CPU - see tools/vocals.py) on the vocals stem, word timestamps, the lyrics as prompt
export async function transcribeVocals(vocalsFile: string, language: string, lyricsFile: string): Promise<Transcript> {
    const {whisper} = await loadWhisperSettings()
    const stdout = await runVocalsTool(['transcribe', vocalsFile, language, lyricsFile, ...whisperOptions(whisper)], 'Transcription')
    let result: unknown
    try {
        result = JSON.parse(stdout)
    } catch (error) {
        throw new Error(`Transcription returned invalid JSON: ${(error as Error).message}`)
    }
    const problem = transcriptProblem(result)
    if (problem) throw new Error(`Transcription returned invalid data: ${problem}`)
    return result as Transcript
}

// Instrument activity: where a stem is actually played - grounds a character's on-screen prop use (a guitarist's playing)
// in whether that stem is audible there. Not the vocal-activity detection of tools/vocals.py: that one wants 0.4 s in a
// row above a threshold between the stem's own quiet and loud levels - right for a voice with real pauses, but a drum or
// bass stem drops between its hits and plays through most of a song, so it found the drums of a rock song active for
// 18 of 215 s, and the band was told to keep their instruments still while they were heard (tides-of-eternal-flame).
// Here the energy is averaged over one bar - a groove keeps it up between its hits - and held against the stem's own
// playing level: active where it is at most ACTIVITY_MARGIN_DB below the stem's loud bars, and above the floor where a
// separated stem only carries the bleed of the others (a vocals stem between its lines sits near -60 dBFS).
const ACTIVITY_SAMPLE_RATE = 8000
const ACTIVITY_HOP_SEC = 0.05
const ACTIVITY_MARGIN_DB = 20
const ACTIVITY_FLOOR_DB = -50

/** The seconds one value of stemFramePower is the mean square of. */
export const STEM_FRAME_SEC = ACTIVITY_HOP_SEC

/** The mean square of a stem per frame of STEM_FRAME_SEC - what the activity and the instrument parts (lib/instrument-parts.ts) are made of. */
// the power of a stem file decoded once per process (#1158) - the activity of the props, of the shots and the players' power all
// read the same stems; a file written anew (its time or size) is decoded again. The time is enough here, unlike for a picture's
// fingerprint (lib/provenance.ts): a stem is only written by a separation, minutes before it is read, never in the same tick
const framePowers = new Map<string, Promise<number[]>>()
let decodes = 0

/** The power per frame of a stem (ACTIVITY_HOP_SEC): ffmpeg decodes it once per process and file. Nobody may change the list. */
export async function stemFramePower(stemFile: string): Promise<number[]> {
    const {mtimeMs, size} = statSync(stemFile)
    const key = `${stemFile}:${mtimeMs}:${size}`
    let power = framePowers.get(key)
    if (!power) {
        power = decodeFramePower(stemFile)
        // a failed decode is not kept: the next one tries again
        power.catch(() => framePowers.delete(key))
        framePowers.set(key, power)
    }
    return power
}

async function decodeFramePower(stemFile: string): Promise<number[]> {
    // its own name: stems with the same file name in two folders are decoded at the same time
    const raw = join(tmpdir(), `activity-${process.pid}-${++decodes}-${basename(stemFile)}.f32`)
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-i', stemFile, '-ac', '1', '-ar', String(ACTIVITY_SAMPLE_RATE), '-f', 'f32le', raw], {
        timeoutMs: SHORT_PROCESS_TIMEOUT_MS,
        errorMessage: err => `ffmpeg failed to decode ${stemFile}:\n${err}`,
    })
    try {
        return framePower(new Float32Array(await Bun.file(raw).arrayBuffer()), ACTIVITY_SAMPLE_RATE, ACTIVITY_HOP_SEC)
    } finally {
        removeHeld(raw)
    }
}

export async function stemActivity(stemFile: string, bpm: number, beatsPerBar = 4): Promise<{start: number; end: number}[]> {
    return activityRanges(await stemFramePower(stemFile), ACTIVITY_HOP_SEC, (beatsPerBar * 60) / bpm)
}

/** The mean square of the samples per frame of `hopSec`. */
export function framePower(samples: Float32Array, sampleRate: number, hopSec: number): number[] {
    const hop = Math.round(sampleRate * hopSec)
    const power: number[] = []
    for (let i = 0; i + hop <= samples.length; i += hop) {
        let sum = 0
        for (let k = i; k < i + hop; k++) sum += samples[k]! * samples[k]!
        power.push(sum / hop)
    }
    return power
}

/**
 * The stretches where the per-frame power, averaged over one bar around each frame, lies above the stem's own threshold
 * (see stemActivity). Gaps up to a bar are bridged (a break of a beat or two is still the same playing), stretches
 * shorter than half a bar are dropped (a single hit or bleed spike). The edges lie on the first and the last sound of a
 * stretch, not half a bar into the silence the averaging would blur them to.
 */
export function activityRanges(power: number[], hopSec: number, barSec: number): {start: number; end: number}[] {
    if (!power.length) return []
    const half = Math.max(1, Math.round(barSec / hopSec / 2))
    const prefix = [0]
    for (const p of power) prefix.push(prefix.at(-1)! + p)
    const level = power.map((_, i) => {
        const from = Math.max(0, i - half),
            to = Math.min(power.length, i + half + 1)
        return 10 * Math.log10((prefix[to]! - prefix[from]!) / (to - from) + 1e-12)
    })
    const loud = [...level].sort((a, b) => a - b)[Math.floor(0.95 * (level.length - 1))]!
    const threshold = Math.max(loud - ACTIVITY_MARGIN_DB, ACTIVITY_FLOOR_DB)

    // the frames whose bar average is above the threshold, as runs of frames
    const runs: {from: number; to: number}[] = []
    level.forEach((db, i) => {
        if (db <= threshold) return
        const last = runs.at(-1)
        if (last && last.to === i - 1) last.to = i
        else runs.push({from: i, to: i})
    })
    // the bar average leaks up to half a bar of playing into the silence on each side: in tides' bridge the band was "heard"
    // for a second into a sung stretch with nothing else in it, and played there. So each edge is drawn in to the first and
    // the last short window that is itself above the threshold - before the gaps are bridged, so a pause of more than a
    // bar is never bridged by its own blurred edges; inside a run the bar average still carries the quiet between the hits
    const edge = Math.max(1, Math.round(EDGE_WINDOW_SEC / hopSec))
    const loudAt = (i: number) => {
        const to = Math.min(power.length, i + edge)
        return 10 * Math.log10((prefix[to]! - prefix[i]!) / Math.max(1, to - i) + 1e-12) > threshold
    }
    const ranges: {start: number; end: number}[] = []
    for (const run of runs) {
        let {from, to} = run
        while (from <= to && !loudAt(from)) from++
        while (to >= from && !loudAt(to)) to--
        if (from > to) continue
        // inside the first and the last loud window: the frame that is loud itself
        const db = (i: number) => 10 * Math.log10(power[i]! + 1e-12)
        while (from < to && db(from) <= threshold) from++
        let lastLoud = Math.min(power.length, to + edge) - 1
        while (lastLoud > to && db(lastLoud) <= threshold) lastLoud--
        const start = from * hopSec,
            end = (lastLoud + 1) * hopSec
        const last = ranges.at(-1)
        if (last && start - last.end <= barSec) last.end = end
        else ranges.push({start, end})
    }
    return ranges.filter(r => r.end - r.start >= barSec / 2).map(r => ({start: round(r.start), end: round(r.end)}))
}
/** The short window an edge of a stretch of playing is drawn in to (activityRanges): a beat at about 240 bpm. */
const EDGE_WINDOW_SEC = 0.25

// progress (and the model downloads on first use) are shown as they happen, stdout is the result
async function runVocalsTool(args: string[], what: string) {
    return runProcess(['uv', 'run', '--locked', pythonTool('vocals.py'), ...args], {
        stderr: 'tee',
        errorMessage: stderr => [`${what} failed (tools/vocals.py ${args[0]}):`, ...lastLines(stderr)].join('\n'),
    })
}

// Cuts the clip's part out of the song - it becomes the clip's <Audio 1>
export async function cutAudio(songFile: string, start: number, end: number, outFile: string) {
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-ss', String(start), '-to', String(end), '-i', songFile, '-c:a', 'pcm_s16le', outFile], {
        timeoutMs: SHORT_PROCESS_TIMEOUT_MS,
        errorMessage: err => `ffmpeg failed for ${outFile}:\n${err}`,
    })
}

// Several instrument stems as one track (a mixed <Audio N>, lib/compose.ts mixStem): summed, not averaged - amix would lower each
// part by the number of inputs, and a separated stem is no louder than its part of the song. Made again only when a stem is newer.
export async function mixStems(files: string[], outFile: string): Promise<string> {
    if (existsSync(outFile) && files.every(f => statSync(f).mtimeMs <= statSync(outFile).mtimeMs)) return outFile
    await runProcess(
        [
            'ffmpeg',
            '-y',
            '-v',
            'error',
            ...files.flatMap(f => ['-i', f]),
            '-filter_complex',
            `amix=inputs=${files.length}:duration=longest:normalize=0`,
            '-c:a',
            'pcm_s16le',
            outFile,
        ],
        {timeoutMs: SHORT_PROCESS_TIMEOUT_MS, errorMessage: err => `ffmpeg failed to mix ${outFile}:\n${err}`},
    )
    return outFile
}

// a line that starts this close to the end of a clip is not sung there - a boundary there costs almost as much as a cut word
const LATE_ONSET_SEC = 1
const LATE_ONSET_COST = 0.8

/**
 * Splits the bars of a section into clips of 1..maxBars bars so that as few sung words as possible are cut in two by a clip
 * boundary: a clip that ends in the middle of a word leaves the video model half a word at its end and a fragment at the start
 * of the next clip. Only the timing of the words is used. Dynamic programming over the bar boundaries, minimizing
 * - a word cut by a boundary (1 each), a line that goes on over a boundary between two words (small),
 * - a line that starts in the last LATE_ONSET_SEC of a clip (most of a word): the video model does not get the mouth going in what
 *   is left of the clip (#739: "Der Regen" 0.68 s before the end of schwarzer-flur's slot-004 - not sung at all),
 * - the clip length deviating from `barsPerSlot` (small - the usual length stays the usual one).
 * Returns the bar index where each clip starts, or undefined if no split keeps every clip within maxClipSec.
 */
export function chooseClipStarts(
    barTimes: number[],
    sectionStart: number,
    sectionEnd: number,
    barsPerSlot: number,
    maxBars: number,
    maxClipSec: number,
    timing: LyricsTiming,
): number[] | undefined {
    const n = barTimes.length
    if (!n) return undefined
    const words = timing.lines.flatMap(l => l.words)
    const onsets = timing.lines.flatMap(l => (l.off || !l.words.length ? [] : [l.words[0]!.start]))
    const margin = 0.05
    const cutCost = (t: number) => {
        const cut = words.filter(w => w.start < t - margin && w.end > t + margin).length
        const late = onsets.some(s => s < t - margin && s >= t - LATE_ONSET_SEC) ? LATE_ONSET_COST : 0
        if (cut) return cut + late
        return (timing.lines.some(l => l.start < t - margin && l.end > t + margin) ? 0.1 : 0) + late
    }
    const timeAt = (k: number) => (k === 0 ? sectionStart : k === n ? sectionEnd : barTimes[k]!)
    // best[j]: cheapest way to have clips cover bars 0..j-1, with a boundary before bar j
    const best: number[] = Array(n + 1).fill(Infinity)
    const from: number[] = Array(n + 1).fill(-1)
    best[0] = 0
    for (let j = 1; j <= n; j++) {
        for (let len = 1; len <= Math.min(maxBars, j); len++) {
            const i = j - len
            if (best[i] === Infinity || timeAt(j) - timeAt(i) > maxClipSec) continue
            const cost = best[i]! + (j < n ? cutCost(timeAt(j)) : 0) + 0.15 * Math.abs(len - barsPerSlot)
            if (cost < best[j]!) {
                best[j] = cost
                from[j] = i
            }
        }
    }
    if (best[n] === Infinity) return undefined
    const starts: number[] = []
    for (let j = n; j > 0; j = from[j]!) starts.unshift(from[j]!)
    return starts
}

// the shortest clip a split at a vocal gap leaves - below it the clip stays as it is
const MIN_GAP_CLIP_SEC = 1
// a cut before the voice comes in lands on the downbeat right before it when that is this close, else just before the word
const DOWNBEAT_SNAP_SEC = 0.3
const ONSET_LEAD_SEC = 0.1
// after the last word the mouth closes: the cut comes a moment later
const RELEASE_SEC = 0.2

/**
 * config.vocalGap: a clip in which the singing starts more than `gap` seconds after its start is cut where the voice comes
 * in, and one in which it stops more than `gap` seconds before its end is cut where it stops. A generation that opens on
 * seconds of silence starts the lip movement early, whatever the prompt says about closed lips - the silence gets a clip
 * of its own. A cut before the voice lands on the downbeat right before it when that is close. Two silent pieces next to
 * each other (the tail of one clip, the lead-in of the next) become one clip when it fits into maxClipSec.
 */
export function splitAtVocalGaps<T extends Pick<Slot, 'start' | 'end' | 'bars'>>(
    slots: T[],
    timing: LyricsTiming,
    downbeats: number[],
    gap: number,
    maxClipSec: number,
    barSec: number,
): T[] {
    if (gap <= 0) return slots
    const words = timing.lines.flatMap(l => l.words)
    const piece = (slot: T, start: number, end: number) => ({...slot, start, end, bars: Math.max(1, Math.round((end - start) / barSec))})
    const pieces: {slot: T; silent: boolean}[] = []
    for (const slot of slots) {
        const sung = words.filter(w => w.start >= slot.start - 0.05 && w.start < slot.end)
        if (!sung.length) {
            pieces.push({slot, silent: true})
            continue
        }
        let start = slot.start
        const onset = sung[0]!.start
        const before = downbeats.find(d => d <= onset && d > onset - DOWNBEAT_SNAP_SEC)
        const into = before ?? round(onset - ONSET_LEAD_SEC)
        if (onset - start > gap && into - start >= MIN_GAP_CLIP_SEC && slot.end - into >= MIN_GAP_CLIP_SEC) {
            pieces.push({slot: piece(slot, start, into), silent: true})
            start = into
        }
        const stop = Math.max(...sung.map(w => w.end))
        const after = downbeats.find(d => d >= stop && d < stop + DOWNBEAT_SNAP_SEC)
        const out = after ?? round(stop + RELEASE_SEC)
        if (slot.end - stop > gap && out - start >= MIN_GAP_CLIP_SEC && slot.end - out >= MIN_GAP_CLIP_SEC) {
            pieces.push({slot: piece(slot, start, out), silent: false}, {slot: piece(slot, out, slot.end), silent: true})
        } else {
            pieces.push({slot: start === slot.start ? slot : piece(slot, start, slot.end), silent: false})
        }
    }
    // a silent piece next to a silent piece: one clip, if it fits
    const merged: typeof pieces = []
    for (const p of pieces) {
        const last = merged.at(-1)
        if (last?.silent && p.silent && p.slot.end - last.slot.start <= maxClipSec) last.slot = piece(last.slot, last.slot.start, p.slot.end)
        else merged.push({...p})
    }
    return merged.map(p => p.slot)
}

/**
 * A line that starts in the last LATE_ONSET_SEC of a clip is sung in the next one: the boundary moves to just before its first word
 * (onto the downbeat right before it when that is close) - where the clip before keeps MIN_GAP_CLIP_SEC, the next one stays within
 * maxClipSec and no word is cut. In place. chooseClipStarts avoids most of these already; the ones left are at a section's end.
 */
export function pullLateOnsets<T extends Pick<Slot, 'start' | 'end' | 'bars'>>(
    slots: T[],
    timing: LyricsTiming,
    downbeats: number[],
    maxClipSec: number,
    barSec: number,
) {
    const words = timing.lines.flatMap(l => (l.off ? [] : l.words))
    const onsets = timing.lines.flatMap(l => (l.off || !l.words.length ? [] : [l.words[0]!.start])).sort((a, b) => a - b)
    for (let i = 0; i + 1 < slots.length; i++) {
        const a = slots[i]!,
            b = slots[i + 1]!
        if (Math.abs(a.end - b.start) > 0.01) continue
        const onset = onsets.find(s => s >= a.end - LATE_ONSET_SEC && s < a.end - 0.05)
        if (onset === undefined) continue
        const into = downbeats.find(d => d <= onset && d > onset - DOWNBEAT_SNAP_SEC) ?? round(onset - ONSET_LEAD_SEC)
        if (into - a.start < MIN_GAP_CLIP_SEC || b.end - into > maxClipSec) continue
        if (words.some(w => w.start < into - 0.05 && w.end > into + 0.05)) continue
        a.end = b.start = into
        a.bars = Math.max(1, Math.round((a.end - a.start) / barSec))
        b.bars = Math.max(1, Math.round((b.end - b.start) / barSec))
    }
}

/**
 * Cuts every section into clips of a power-of-two bar count that fits the hardware limit.
 * With the lyrics timing, the sections start where their vocals start and every clip gets the words sung in it.
 */
export function buildTimeline(music: MusicMap, lyricSections: LyricSection[], maxClipSec: number, timing?: LyricsTiming, vocalGap = 0): Timeline {
    const barSec = barSeconds(music)
    const barsPerSlot = 2 ** Math.floor(Math.log2(Math.max(1, Math.floor(maxClipSec / barSec))))
    const slots: Slot[] = []
    const sections = timing ? refineSections(music, lyricSections, timing) : music.sections

    sections.forEach((section, sectionIndex) => {
        const bars = music.downbeats.map((time, index) => ({time, index})).filter(b => b.time >= section.start - 0.05 && b.time < section.end - 0.05)
        let groups: (typeof bars)[] = []
        // with the lyrics timing the clips are cut where no sung word is cut in two (chooseClipStarts)
        const starts = timing
            ? chooseClipStarts(
                  bars.map(b => b.time),
                  section.start,
                  section.end,
                  barsPerSlot,
                  Math.max(1, Math.floor(maxClipSec / barSec)),
                  maxClipSec,
                  timing,
              )
            : undefined
        if (starts) groups = starts.map((from, k) => bars.slice(from, starts[k + 1] ?? bars.length))
        // otherwise: the section's opening slot starts at section.start, not at its first bar, so it doesn't lose
        // a pickup/lead-in before the first downbeat - but that lead-in still counts against its time
        // budget, so the first group gets fewer bars than barsPerSlot whenever there is one, however many
        // it takes to keep (lead-in + those bars) within maxClipSec
        let firstSize = barsPerSlot
        while (!starts && firstSize > 1 && bars[firstSize] && bars[firstSize]!.time - section.start > maxClipSec) firstSize--
        if (!starts && bars.length) groups.push(bars.slice(0, firstSize))
        if (!starts) for (let i = firstSize; i < bars.length; i += barsPerSlot) groups.push(bars.slice(i, i + barsPerSlot))
        if (groups.length === 0) {
            // no downbeat inside it - typically an intro before the beat tracker locks on (the first downbeat
            // can be 10+ s into a drumless intro). A real section still needs clips or the video has a gap there:
            // cut it into equal parts by time. Zero length sections (the refined last one at the very end) get none.
            const length = section.end - section.start
            if (length < 1) {
                log.warn(
                    `section "${section.label}" (${formatTime(section.start, true)} – ${formatTime(section.end, true)}) has no bar of its own and gets no clip - unless it is empty, the video has a gap there. Check the section times (music.sections / lyricsTiming in project.json), then --redo=timeline`,
                )
                return
            }
            const parts = Math.ceil(length / maxClipSec)
            const part = length / parts
            const sectionSlots = Array.from({length: parts}, (_, i) => ({
                id: '',
                index: 0,
                section: section.label,
                start: section.start + i * part,
                end: i === parts - 1 ? section.end : section.start + (i + 1) * part,
                bars: Math.max(1, Math.round(part / barSec)),
                energy: section.energy,
                lyrics: [] as string[],
            }))
            const lines = lyricSections[sectionIndex]?.lines ?? []
            lines.forEach((line, i) => sectionSlots[Math.floor((i * sectionSlots.length) / lines.length)]!.lyrics.push(line))
            slots.push(...sectionSlots)
            return
        }

        // a short leftover is merged into the previous clip if that still fits
        const last = groups.at(-1)!
        const beforeLast = groups.at(-2)
        if (!starts && beforeLast && last.length < barsPerSlot && section.end - beforeLast[0]!.time <= maxClipSec) {
            groups.splice(-2, 2, [...beforeLast, ...last])
        }

        const sectionSlots = groups.map((group, i) => {
            const start = i === 0 ? section.start : group[0]!.time
            const end = i === groups.length - 1 ? section.end : groups[i + 1]![0]!.time
            const energies = group.map(b => music.barEnergy[b.index] ?? 0)
            return {
                id: '',
                index: 0,
                section: section.label,
                start,
                end,
                bars: group.length,
                energy: energies.reduce((a, b) => a + b, 0) / energies.length,
                lyrics: [] as string[],
            }
        })

        // a clip that is too long however the bars fall (a long lead-in before the first few late downbeats, a gap
        // between two bars) is cut by time into equal parts: no cut point of the music is left inside the limit
        const sized = sectionSlots.flatMap(slot => {
            const length = slot.end - slot.start
            if (length <= maxClipSec + 1e-6) return [slot]
            const parts = Math.ceil(length / maxClipSec - 1e-6)
            const part = length / parts
            return Array.from({length: parts}, (_, i) => ({
                ...slot,
                start: slot.start + i * part,
                end: i === parts - 1 ? slot.end : slot.start + (i + 1) * part,
                bars: Math.max(1, Math.round(part / barSec)),
            }))
        })

        // a long silence before the singing starts or after it stops is a clip of its own (config.vocalGap)
        const split = timing ? splitAtVocalGaps(sized, timing, music.downbeats, vocalGap, maxClipSec, barSec) : sized
        // the fallback without word timing: the section's lines spread evenly over its clips
        const lines = lyricSections[sectionIndex]?.lines ?? []
        split.forEach(slot => (slot.lyrics = []))
        lines.forEach((line, i) => split[Math.floor((i * split.length) / lines.length)]!.lyrics.push(line))
        slots.push(...split)
    })
    // what the split could not avoid (a section's end is fixed): a line starting in the last second of a clip starts the next one
    if (timing) pullLateOnsets(slots, timing, music.downbeats, maxClipSec, barSec)

    slots.forEach((slot, i) => {
        slot.index = i
        slot.id = `slot-${String(i + 1).padStart(3, '0')}`
        slot.start = round(slot.start)
        slot.end = round(slot.end)
        slot.energy = round(slot.energy)
        if (timing) slot.vocals = slotVocals(slot, timing)
    })
    return {maxClipSec, barsPerSlot, aligned: Boolean(timing), sections, slots}
}

/**
 * Stretches the story beats over the slots, in story order, every beat getting at least one slot.
 * Dynamic programming over contiguous runs, minimizing:
 * - intensity of the beat vs energy of the music
 * - run lengths deviating from the beat's share of the screen time (weight)
 * - a slot far from the stretch of the song the beat was written for (#1256)
 */
// how hard a beat's run of clips is pulled towards its share of the screen time - the energy match alone would give a
// whole low-energy-cost stretch of the song to one beat and a single clip to its neighbour
const RUN_LENGTH_WEIGHT = 2
// how hard a beat is held near the equal stretch it was written against (beat n ~ stretch n, musicStretches): the energy
// match alone let the beats drift by up to a clip and more, so a beat told about a solo lands before it (#1256). Per slot,
// by its distance outside the stretch in stretch lengths - inside the stretch it costs nothing
const STRETCH_WEIGHT = 3

export function mapBeatsToSlots(beats: StoryBeat[], slots: Slot[]): Assignment[] {
    const B = beats.length
    const S = slots.length
    if (B > S) throw new Error(`${B} story beats but only ${S} clips - raise the clip count or regenerate fewer beats`)

    const totalWeight = beats.reduce((sum, b) => sum + b.weight, 0)
    const target = beats.map(b => (b.weight / totalWeight) * S)
    const from = slots[0]!.start
    const stretch = (slots.at(-1)!.end - from) / B
    const away = (b: number, slot: Slot) => {
        const mid = (slot.start + slot.end) / 2 - from
        return Math.max(0, b * stretch - mid, mid - (b + 1) * stretch) / stretch
    }
    const slotCost = (beat: StoryBeat, slot: Slot, b: number) =>
        Math.abs(beat.intensity - slot.energy) + (beat.kind === 'hit' && slot.energy < 0.5 ? 0.5 : 0) + STRETCH_WEIGHT * away(b, slot)

    // prefix[b][i] = cost of slots 0..i-1 all assigned to beat b
    const prefix = beats.map((beat, b) => {
        const sums = [0]
        for (const slot of slots) sums.push(sums.at(-1)! + slotCost(beat, slot, b))
        return sums
    })
    const runCost = (b: number, from: number, to: number) =>
        prefix[b]![to]! - prefix[b]![from]! + (RUN_LENGTH_WEIGHT * (to - from - target[b]!) ** 2) / Math.max(1, target[b]!)

    // best[b][i] = cost of assigning beats 0..b-1 to slots 0..i-1
    const best = Array.from({length: B + 1}, () => new Array<number>(S + 1).fill(Infinity))
    const cut = Array.from({length: B + 1}, () => new Array<number>(S + 1).fill(-1))
    best[0]![0] = 0
    for (let b = 1; b <= B; b++) {
        for (let i = b; i <= S - (B - b); i++) {
            for (let k = b - 1; k < i; k++) {
                const cost = best[b - 1]![k]! + runCost(b - 1, k, i)
                if (cost < best[b]![i]!) {
                    best[b]![i] = cost
                    cut[b]![i] = k
                }
            }
        }
    }

    const assignments: Assignment[] = []
    for (let b = B, i = S; b > 0; b--) {
        const k = cut[b]![i]!
        for (let s = k; s < i; s++) assignments[s] = {slotId: slots[s]!.id, beatId: beats[b - 1]!.id}
        i = k
    }
    return assignments
}

/** A beat that is a fight: a big moment (kind "hit") with a crowd of creatures in it - orcs, witches, a pack. */
export function isFightBeat(beat: StoryBeat, characters: Character[]): boolean {
    return beat.kind === 'hit' && beat.characterIds.some(id => characters.find(c => c.id === id)?.isGroup === true)
}

/**
 * config.fightClips: the clips of a fight beat are cut into pieces of `barsPerPiece` bars (one bar is about two
 * seconds) - one shot and one action each, a clip with only the people of that shot as references (compose.ts).
 * The ids and indexes of all slots are numbered anew, the mapping follows; lyrics stay with the first piece of a slot,
 * sung lines go to the piece they are sung in (times relative to the piece).
 */
export function splitFightSlots(
    slots: Slot[],
    mapping: Assignment[],
    beats: StoryBeat[],
    characters: Character[],
    music: MusicMap,
    barsPerPiece = 1,
): {slots: Slot[]; mapping: Assignment[]} {
    const fights = new Set(beats.filter(b => isFightBeat(b, characters)).map(b => b.id))
    const out: Slot[] = []
    const outMapping: Assignment[] = []
    slots.forEach((slot, i) => {
        const beatId = mapping[i]!.beatId
        if (!fights.has(beatId)) {
            out.push({...slot})
            outMapping.push({slotId: '', beatId})
            return
        }
        const bars = music.downbeats.filter(t => t >= slot.start - 0.05 && t < slot.end - 0.05)
        const cuts = bars.filter((_, k) => k > 0 && k % barsPerPiece === 0 && bars[k]! > slot.start + 0.3 && bars[k]! < slot.end - 0.3)
        const edges = [slot.start, ...cuts, slot.end]
        edges.slice(0, -1).forEach((from, k) => {
            const to = edges[k + 1]!
            const vocals: SlotVocal[] = (slot.vocals ?? []).flatMap(v => {
                const selected = v.words.filter(w => slot.start + (w.start + w.end) / 2 >= from && slot.start + (w.start + w.end) / 2 < to)
                const words = selected.map(w => ({...w, start: round(slot.start + w.start - from), end: round(slot.start + w.end - from)}))
                if (!words.length) return []
                const lastIndex = v.words.indexOf(selected.at(-1)!)
                const trailing = lastIndex + 1 < v.words.length ? !!v.words[lastIndex + 1]!.joined : v.text === vocalText(v.words) + '-'
                return [{...v, text: vocalText(words, trailing), start: words[0]!.start, end: words.at(-1)!.end, words}]
            })
            out.push({
                ...slot,
                start: from,
                end: to,
                bars: Math.max(1, Math.round(bars.filter(t => t >= from - 0.05 && t < to - 0.05).length)),
                lyrics: k === 0 ? slot.lyrics : [],
                vocals: slot.vocals ? vocals : undefined,
                micro: true,
            })
            outMapping.push({slotId: '', beatId})
        })
    })
    out.forEach((slot, i) => {
        slot.index = i
        slot.id = `slot-${String(i + 1).padStart(3, '0')}`
        outMapping[i]!.slotId = slot.id
    })
    return {slots: out, mapping: outMapping}
}
