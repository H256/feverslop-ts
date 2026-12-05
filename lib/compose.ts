import {escapeRegExp} from './shot-plan.ts'
import {howStemPlays, leadOf} from './instrument-parts.ts'
import {asBeatShots, said, type ShotHow, type ShotProps} from './shot-plan.ts'
import {readTokens, replaceTokens} from './refs.ts'
import {splitAtCuts, splitBySinger} from './singing-parts.ts'
import type {
    Assignment,
    BeatShots,
    Character,
    Location,
    LyricsTiming,
    MusicMap,
    PropActivity,
    PropStem,
    ShotPlan,
    Singing,
    Slot,
    StoryBeat,
    TimedWord,
} from './project.ts'
import {factText, handsOf, type LocationSet} from './project.ts'
import {CONTEXT_SETTLE, formatTimestamp, FPS, frameAt, round} from './frames.ts'
import {MISSING_WORD_LEAD, voiceLead} from '../shared/timing-fit.ts'
import {MAX_REF_AUDIOS, MAX_REFERENCE_IMAGES} from '../comfy/helpers.ts'
import type {Prop} from './props.ts'
import type {ProjectConfig} from './config.ts'
import {sequenceSheetDir, sheetFrame} from './sequenceSheet.ts'
import {bandBreaks, barCuts, breakChanges, mergeShots, MIN_SHOT, shotCuts} from './shot-cuts.ts'

// Builds MiniMax H3 full-reference (ref2v) requests deterministically from the project data.
// Format: https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md

// Asset paths, relative to the project folder. The pictures are placeholders -
// generate them from the Krea 2 prompts (output/assets.json) and drop them in these paths
export const pictureAsset = (kind: 'character' | 'location' | 'prop', id: string) => `assets/${kind}s/${id}.png`
// one view of a location's reference sheet - the frame the sheet's panel was made from, not a crop of the small panel
export const locationViewAsset = (id: string, view: number) => sheetFrame(sequenceSheetDir('location', id), view)
// one reference image per member of a group character, instead of the single shared id - see computeMemberCounts
export const groupMemberId = (characterId: string, member: number) => `${characterId}-v${member}`

// Cap on how many distinct member images a group character gets, how ever many are visible at once in a beat -
// each one is a full extra image (and, with sequence sheets on, a full extra reference video) to generate.
export const MAX_GROUP_MEMBERS = 5

// how the clip puts a player at an instrument that stands in the place: the spot of the place says only where the
// instrument stands - written by the layout step, it put the drummer "facing the throne", at the back of the kit (tides-261115)
const playedFrom = 'on the side it is played from, never at its back'

/**
 * How many distinct reference images a group character (Character.isGroup) needs: the most individuals of it
 * ever shown on screen together in one beat (beat.groupSize), capped at MAX_GROUP_MEMBERS. A group character with
 * no groupSize data anywhere still gets 2, so it doesn't silently fall back to the single-shared-image look this
 * is meant to fix. Non-group characters, and group characters that are only ever shown one at a time, get 1 -
 * the plain, unsuffixed picture id.
 */
export function computeMemberCounts(beats: StoryBeat[], characters: Character[]): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const char of characters) {
        if (!char.isGroup || char.alike) continue
        const seen = beats.filter(b => b.characterIds.includes(char.id)).map(b => b.groupSize?.[char.id] ?? 2)
        counts[char.id] = Math.min(MAX_GROUP_MEMBERS, Math.max(1, ...(seen.length ? seen : [2])))
    }
    return counts
}
// the first (ff) and last (lf) frame a rendered clip contributes to the final video - for extending clips later (fflf2va)
// a sung word at least this long is a held note (see the shot texts)
export const HELD_NOTE_SEC = 1
// a singer's first words at least this long after the cut: the shot says that they do not sing before them
export const LATE_ONSET_SEC = 0.5

export const boundaryFrameAsset = (clipId: string, which: 'ff' | 'lf') => `assets/clips/${clipId}_${which}.png`
// one file per stem per clip, e.g. output/audio/slot-006.guitar.wav - a clip can have anywhere from 1 to
// MAX_REF_AUDIOS tracks, not a fixed Audio 1/Audio 2, so this isn't a fixed pair of names any more
const trackAsset = (clipId: string, stem: string) => `output/audio/${clipId}.${stem}.wav`

// a track mixed of several instrument stems (more players heard in a clip than ref_audio slots): its name, the same for the
// same stems in any order - also the file it is mixed into (stems/<name>.wav, lib/music.ts mixStems)
export {CONTEXT_SETTLE}
export type MixStem = `mix-${string}`
export const mixStem = (stems: PropStem[]): MixStem => `mix-${[...stems].sort().join('-')}`

export type ClipRequest = {
    id: string
    index: number
    start: number // position in the song, seconds
    end: number
    duration: number
    frameStart: number // position on the song's frame grid (lib/frames.ts)
    frames: number // frames this clip contributes to the final video
    section: string
    beatId: string
    // the clip goes on from the last frame of this clip (`<Picture N>` below, kind 'frame'): it can only be rendered after it
    startsFrom?: string
    // characters of the clip's beat or shots that got no picture: more people than the workflow takes reference pictures
    dropped?: string[]
    // props (config.propPictures) of the clip's people that got no picture - drawn from their words, as without the setting
    droppedProps?: string[]
    shots: {label: string; at: number; framing: string; camera: string; subjects: string[]}[]
    // the clip's short prompt for a wan2gp server (#1214, lib/wan2gp-prompt.ts): written after the requests when renderEngine is wan2gp
    // (#1213), its pictures in wan2gpPictureOrder; a clip without one renders on wan2gp from `prompt`
    wan2gpPrompt?: string
    // performance mode: what is sung on screen and by whom, times relative to the clip start
    vocals?: {at: number; end: number; line: number; text: string; singers: {id: string; subject: string; speaker: string}[]}[]
    assets: {
        // kind, id, name and description: what the prompt says about the picture - for debugging
        pictures: {
            label: string
            file: string
            subject: string
            kind: 'character' | 'location' | 'prop' | 'frame'
            id: string
            name: string
            description: string
        }[]
        // stem: which isolated stem this track was cut from (always set - see the Track comment below) -
        // 'song' is the whole, unseparated song, used as the cut/blocking anchor when stems aren't available
        // mix: the stems a mixed track (stem "mix-...") is made of
        audio: {label: string; file: string; songStart: number; songEnd: number; stem?: 'vocals' | PropStem | 'song' | MixStem; mix?: PropStem[]}[]
    }
    prompt: string
}

export type Input = {
    slots: Slot[]
    mapping: Assignment[]
    beats: StoryBeat[]
    characters: Character[]
    locations: Location[]
    characterDescriptions: Record<string, string> // not the image prompts - those describe the reference picture
    // group characters only (memberCounts[id] > 1, see computeMemberCounts): one description per member, matching
    // characterLookVariants - a shot referencing member N's picture must also use member N's own description, or
    // the clip prompt describes a different-looking member than the one in the picture it's bound to
    characterDescriptionVariants?: Record<string, string[]>
    locationDescriptions: Record<string, string>
    // per place the fixed features behind the people of every shot (step locationAnchors) - none: no background sentence
    locationAnchors?: Record<string, string>
    // per place its floor plan without people (step locationLayouts): the layout of a clip that does not open its beat
    locationLayouts?: Record<string, {layout: string; set?: LocationSet}>
    lookBrief: string
    music: MusicMap
    language: string // for <d>[...], e.g. "English"
    singing?: Singing // performance mode
    lyricsTiming?: LyricsTiming // the words' times: where a singer changes within a line (singing.lines[].parts)
    vocalPeaks?: number[] // the loudness of the vocals stem, 100 values a second (readFineWaveform): singing heard before a line's first word
    // beatId -> the staged shots of the beat (step 11b: action, who is in the picture, where they stand) - replaces the
    // beat.moments spread when given. A plan from before the staging is a list of actions and works without the staging
    shotMoments?: Record<string, BeatShots | string[]>
    propActivity?: PropActivity
    // whether the song's stems were actually separated (config.alignLyrics) - when false, no drums/vocals/prop
    // stem is available and every clip's anchor track falls back to the whole, unseparated song instead
    stemsAvailable: boolean
    continuity?: ProjectConfig['continuity'] // default 'auto'
    // config.pinStartFrame: a continuing clip gets the last frame of the clip before it as its pinned first frame
    // (the render passes it to the workflow separately) - it is then not one of the reference pictures
    pinStartFrame?: boolean
    // config.contextFrames: a continuing clip starts on that many last frames of the clip before - its video is that much
    // longer at the head, so every time in the prompt moves by it
    contextFrames?: number
    // config.locationView: a clip's place picture is one view of the location's sheet (0-4): this one for every clip, or
    // with "auto" the one the shot planning chose for the first shot of the clip (shotViews); -1 or none = the sheet
    locationView?: number | 'auto'
    shotViews?: Record<string, number[]>
    // config.clipPrompt: "compact" tells every movement once and writes the shot sentence in its natural order (#824)
    clipPrompt?: 'full' | 'compact'
    // config.propPictures: the prop of each character who has one, with a picture of its own (step props, lib/props.ts) - by character id
    props?: Record<string, Prop>
}

// Whether the clips of the beat go on from each other's last frame without a cut (config.continuity)
export const isContinuous = (beat: StoryBeat, mode: ProjectConfig['continuity'] = 'auto') => mode === 'always' || (mode === 'auto' && beat.continuous === true)

// Framings per beat kind, used in order for the shots of a clip
const framings: Record<StoryBeat['kind'], string[]> = {
    establish: ['wide establishing shot', 'medium wide shot', 'medium shot', 'close-up'],
    build: ['medium shot', 'medium close-up', 'over-the-shoulder shot', 'close-up'],
    hit: ['low-angle wide shot', 'close-up', 'medium shot', 'extreme close-up'],
    release: ['medium wide shot', 'medium close-up', 'wide shot', 'close-up'],
}
// a shot in which a line starts frames the singer's face
const singingFramings = ['medium shot', 'medium close-up', 'close-up']

// One camera move per shot, faster with more musical energy. Even "low" energy always keeps a slow, visible drift -
// a genuinely locked-off static frame reads as a still photo, not a shot, on anything longer than a second or two
const cameraMoves = {
    low: [
        'the camera dollies in slowly over the whole shot',
        'the camera creeps almost imperceptibly closer',
        'the camera cranes up slowly',
        'the camera drifts sideways at a slow, even pace',
    ],
    mid: [
        'the camera pushes in steadily',
        'the camera tracks sideways at walking pace',
        'the camera tilts up at a moderate speed',
        'the camera arcs slowly around the subjects',
    ],
    high: [
        'the handheld camera pushes in fast',
        'the camera tracks quickly alongside the action',
        'the camera cranes down fast toward the subjects',
        'the camera arcs quickly around the subjects',
    ],
}

// one distinct label per cast member sharing a shot, front-to-back then left-to-right - covers up to
// MAX_REFERENCE_IMAGES - 1 (the most characters that can ever share one clip's reference set). A shorter
// cycle here used to repeat the same label (e.g. "on the right") for two different subjects in a crowded
// shot, which reads as "these two are the same/interchangeable" and lets the model conflate them - e.g. a
// named combatant and an unrelated background character rendered as if fighting each other.
export const positions = [
    'in the front on the left',
    'in the front, center',
    'in the front on the right',
    'a step behind them on the left',
    'a step behind them, center',
    'a step behind them on the right',
    'further back on the left',
    'further back on the right',
]

// C: how many castSubjects share a non-establishing shot - mostly a solo face or a two-character interaction,
// full-group shots stay rare so blocking doesn't default back to "everyone lined up" every shot
const blockingPattern = ['single', 'single', 'pair', 'group'] as const

// the most facts a clip's "Continuity from earlier scenes" lists
const MAX_CONTINUITY_FACTS = 6

// a quoted fact matched to the one it quotes: case, spaces and the closing stop do not count - the words do
const sameFact = (fact: string) =>
    fact
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/^[\s"']+|[\s"'.]+$/g, '')

// Picks who's in frame for a shot: `required` (e.g. the singers of this shot) always stays in, `named` (a
// character the story moment calls out by name) takes it alone when nobody must be kept in frame, otherwise a
// rotating window of `cast` is added around `required` - the window's start and size (see blockingPattern) both
// advance with `cursor`, a counter shared across the whole song, so the composition keeps changing shot to shot
// instead of resetting with every clip
function pickFocus<T>(cast: T[], required: T[], cursor: number, named: T | undefined): T[] {
    if (!required.length && named) return [named]
    if (cast.length <= 1) return cast.length ? cast : required
    const mode = blockingPattern[cursor % blockingPattern.length]!
    const size = Math.min(cast.length, mode === 'single' ? 1 : mode === 'pair' ? 2 : cast.length)
    const start = cursor % cast.length
    const window = Array.from({length: size}, (_, n) => cast[(start + n) % cast.length]!)
    return [...new Set([...required, ...window])]
}

// D: rotates through the energy level's camera moves but never repeats the immediately preceding shot's move,
// even across a slot or beat boundary - `cursor` and `last` are shared across the whole song
function nextCamera(level: keyof typeof cameraMoves, cursor: Record<keyof typeof cameraMoves, number>, last: string | undefined) {
    const pool = cameraMoves[level]
    let move = pool[cursor[level] % pool.length]!
    if (move === last && pool.length > 1) move = pool[++cursor[level] % pool.length]!
    cursor[level]++
    return move
}

// More cuts with more musical energy - shared by buildClipRequests and the step that sizes the per-shot moment lists
export function shotCountFor(slot: Slot, beat: Pick<StoryBeat, 'kind'>, opensScene: boolean) {
    // a piece of a fight clip (config.fightClips) is one shot
    if (slot.micro) return 1
    const base = opensScene && beat.kind === 'establish' ? 1 : slot.energy < 0.45 ? 1 : slot.energy < 0.75 ? 2 : 4
    // a single shot covering 3+ bars runs long enough, at this kind of tempo, to read as a held photo rather than
    // a shot - cut it at least once even when energy or an establishing beat would otherwise keep it uncut
    const minShots = slot.bars >= 3 ? 2 : 1
    return Math.min(slot.bars, Math.max(base, minShots))
}

// Groups the slots into contiguous scenes (runs of slots mapped to the same beat), in story order
function* scenesOf(slots: Slot[], mapping: Assignment[], beatById: Map<string, StoryBeat>) {
    for (let i = 0; i < slots.length;) {
        const beat = beatById.get(mapping[i]!.beatId)!
        let sceneEnd = i
        while (sceneEnd < slots.length && mapping[sceneEnd]!.beatId === beat.id) sceneEnd++
        yield {beat, scene: slots.slice(i, sceneEnd)}
        i = sceneEnd
    }
}

// unmerged: the cuts as the planner numbers its shots, before shots of the plan were merged into longer ones (lib/shot-merge.ts)
type CutsInput = Pick<Input, 'slots' | 'mapping' | 'beats' | 'characters' | 'music' | 'propActivity' | 'shotMoments'> & {unmerged?: boolean}

/**
 * The cuts of every clip in its own time, by slot id - before avoidWords moves them out of sung words: on the bars, and where the
 * band of the beat breaks off or comes back inside the clip (lib/shot-cuts.ts, #968). The planner's shot windows and compose read the
 * same cuts. A beat whose shot plan was made for another number of shots - the cuts on the bars alone, before #968 - keeps those
 * until it is planned again: its shots are numbered through the beat, one more would shift every plan after it.
 */
export function clipCuts(input: CutsInput): Map<string, number[]> {
    return cutsOfClips(input).cuts
}

/** The cuts of each clip that belong to a break of the band (#982): avoidWords leaves them where they are. */
export function breakCuts(input: CutsInput): Map<string, number[]> {
    return cutsOfClips(input).fixed
}

function cutsOfClips({slots, mapping, beats, characters, music, propActivity, shotMoments, unmerged}: CutsInput) {
    const beatById = new Map(beats.map(b => [b.id, b]))
    const out = new Map<string, number[]>()
    const fixed = new Map<string, number[]>()
    for (const {beat, scene} of scenesOf(slots, mapping, beatById)) {
        const stems = [...new Set(characters.filter(c => beat.characterIds.includes(c.id) && c.propStem).map(c => c.propStem!))]
        const breaks = bandBreaks(
            stems.map(stem => propActivity?.[stem] ?? []).filter(r => r.length),
            music.durationSec,
        )
        const onBars = scene.map((slot, k) => barCuts(slot, shotCountFor(slot, beat, k === 0), music.downbeats))
        // a piece of a fight clip is one shot
        const cutAt = scene.map((slot, k) => (slot.micro ? onBars[k]! : shotCuts(slot, shotCountFor(slot, beat, k === 0), music.downbeats, breaks)))
        // no more shots than the beat has moments (#1290): the cuts that would repeat one are merged into longer shots
        const withBreaks = beat.moments?.length
            ? mergeShots(
                  cutAt,
                  scene.map(slot => slot.end - slot.start),
                  beat.moments.length,
                  scene.map(slot => (slot.micro ? [] : breakChanges(slot, music.downbeats, breaks))),
              )
            : cutAt
        const plan = shotMoments?.[beat.id] ? asBeatShots(shotMoments[beat.id]!) : undefined
        // a shot merged into the one before it: its cut goes, the shot before runs on (lib/shot-merge.ts) - a clip's first cut stays
        const merged = unmerged ? [] : (plan?.merged ?? [])
        let number = 0
        const withMerges = merged.length ? withBreaks.map(c => c.filter((_, j) => !(merged.includes(++number) && j > 0))) : withBreaks
        // unmerged, a plan counts its merged shots too: it was planned for those cuts
        const planned = plan ? plan.shots.length + (unmerged ? (plan.merged?.length ?? 0) : 0) : undefined
        const total = withMerges.reduce((n, c) => n + c.length, 0)
        const chosen = planned !== undefined && planned !== total ? onBars : withMerges
        scene.forEach((slot, k) => {
            out.set(slot.id, chosen[k]!)
            // only where the cuts of the breaks were taken: a beat that keeps the cuts on the bars has none
            const changes = chosen === withMerges && !slot.micro ? breakChanges(slot, music.downbeats, breaks) : []
            fixed.set(
                slot.id,
                chosen[k]!.filter(t => changes.includes(t)),
            )
        })
    }
    return {cuts: out, fixed}
}

// How many shots each beat will render in total - used to size the per-shot moment lists (step 9b)
export function countShotsPerBeat(input: CutsInput): Record<string, number> {
    const cuts = clipCuts(input)
    const counts: Record<string, number> = {}
    input.slots.forEach((slot, i) => {
        const beatId = input.mapping[i]!.beatId
        counts[beatId] = (counts[beatId] ?? 0) + cuts.get(slot.id)!.length
    })
    return counts
}

/**
 * The shots of each clip, numbered within its beat as the planner numbers them (shotsNeeded, "music"): a clip with cuts has
 * several (#767). In story order, per beat.
 */
export function shotsOfClips(input: CutsInput): Map<string, {clip: string; shots: number[]}[]> {
    const cuts = clipCuts(input)
    const out = new Map<string, {clip: string; shots: number[]}[]>()
    input.slots.forEach((slot, i) => {
        const beatId = input.mapping[i]!.beatId
        const clips = out.get(beatId) ?? []
        const next = clips.reduce((n, c) => n + c.shots.length, 0)
        clips.push({clip: slot.id, shots: cuts.get(slot.id)!.map((_, j) => next + j + 1)})
        out.set(beatId, clips)
    })
    return out
}

// The real-time [start, end) window of each shot of a beat, in shot order - from the cuts compose makes (clipCuts); avoidWords
// still moves a cut out of a sung word, by a fraction of a second.
/**
 * The shots' windows as compose cuts them, the words included (#982): with singing, `avoidWords` moves a cut out of a sung word, so the
 * planner is told the times of the cuts that are made, not of the ones before. The words are all of the clip's (compose keeps those of
 * the singers on screen) - the same cuts wherever a singer of the clip is on screen, which is what a performed clip is.
 */
function shotWindowsPerBeat(input: CutsInput & Partial<Pick<Input, 'singing'>>): Record<string, {start: number; end: number}[]> {
    const {cuts: planned, fixed} = cutsOfClips(input)
    const cuts = new Map(
        input.slots.map(slot => {
            const at = planned.get(slot.id)!
            if (!input.singing || !slot.vocals?.length) return [slot.id, at] as const
            const words = slot.vocals.flatMap(v => v.words)
            return [slot.id, avoidWords(at, words, 120 / input.music.bpm, slot.end - slot.start, fixed.get(slot.id))] as const
        }),
    )
    const windows: Record<string, {start: number; end: number}[]> = {}
    input.slots.forEach((slot, i) => {
        const beatId = input.mapping[i]!.beatId
        const at = cuts.get(slot.id)!
        ;(windows[beatId] ??= []).push(...at.map((t, j) => ({start: round(slot.start + t), end: round(slot.start + (at[j + 1] ?? slot.end - slot.start))})))
    })
    return windows
}

// A shot counts as "active" for a stem when detected activity covers at least a fifth of its estimated
// duration, or at least MIN_ACTIVE_SEC outright - a shot is a window, not a point, so a stray bleed of a few
// tens of milliseconds near its edge shouldn't flip it to active, but a real, short riff or hit inside an
// otherwise longer shot (which fails a >50%-of-duration bar) should.
const MIN_ACTIVE_SEC = 0.3
// a shot in which a stem is this far below its own playing level hears it only quietly, under the others (lib/instrument-parts.ts)
const QUIET_DB = -15
function isActive(window: {start: number; end: number}, ranges: {start: number; end: number}[]): boolean {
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

// Per beat, for every on-screen character whose prop is a musical instrument the song's stems were analyzed for:
// one active/inactive flag per shot of that beat, in shot order - grounding for step 9b so it only writes a
// character actively playing/using their prop when that instrument is actually audible at that point in the song.
// `heardPerShot`: when in a shot it is heard, in seconds of the shot, where that is not (nearly) the whole of it - the planner
// writes the playing for those times only, and the stopping and coming back in (#968).
// Characters without a stem-bound prop (a non-instrument prop, or no prop at all) never appear here.
/** A stem as the shots read it: its frame power and its own playing level (stemLoudDb). */
export type StemPower = {power: number[]; hopSec: number; loudDb: number}

export function propActivityPerBeat(
    input: CutsInput & Partial<Pick<Input, 'singing'>>,
    activity: PropActivity,
    stems?: Record<string, StemPower>,
): Record<string, ShotProps> {
    const {beats, characters} = input
    const windows = shotWindowsPerBeat(input)
    const propped = characters.filter((c): c is Character & {prop: string; propStem: PropStem} => Boolean(c.prop && c.propStem && activity[c.propStem]?.length))
    const playerStems = new Set<string>(propped.map(c => c.propStem))
    const result: Record<string, ShotProps> = {}
    for (const beat of beats) {
        const onScreen = propped.filter(c => beat.characterIds.includes(c.id))
        if (!onScreen.length) continue
        const beatWindows = windows[beat.id] ?? []
        result[beat.id] = onScreen.map(c => {
            const stem = stems?.[c.propStem]
            const own = (w: {start: number; end: number}) => (stem ? howStemPlays(stem.power, stem.hopSec, stem.loudDb, w.start, w.end) : undefined)
            // the stem itself has the last word: still in the shot is not heard, whatever the bar average of the activity says
            const activePerShot = beatWindows.map(w => isActive(w, activity[c.propStem]!) && own(w)?.articulation !== 'still')
            const heardPerShot = beatWindows.map((w, j) =>
                activePerShot[j]
                    ? activeSpans(w, activity[c.propStem]!)?.map(s => ({start: round(s.start - w.start), end: round(s.end - w.start)}))
                    : undefined,
            )
            // how it is heard in each shot where it is heard at all - always said, never left to the planner: a shot of a guitar
            // heard all through got "one downstroke, the hand still" where nothing told it so (#1024). Single hits with silence
            // between, playing through, part of the shot; quiet under the others; who carries the part
            const howPerShot =
                stem && stems
                    ? beatWindows.map((w, j): ShotHow | undefined => {
                          if (!activePerShot[j]) return undefined
                          const mine = own(w)!
                          // who carries the part, among the stems somebody plays: a stem of nobody ("other") holds the bleed
                          // of a separated guitar - in the solo of tides-261115 it rose with the guitar, and the guitar never led
                          const rel = Object.fromEntries(
                              Object.entries(stems)
                                  .filter(([name]) => playerStems.has(name))
                                  .map(([name, s]) => [name, howStemPlays(s.power, s.hopSec, s.loudDb, w.start, w.end).relDb]),
                          )
                          const leads = leadOf(rel) === c.propStem
                          return {articulation: mine.articulation, ...(leads ? {leads} : {}), ...(mine.relDb < QUIET_DB ? {quiet: true} : {})}
                      })
                    : undefined
            return {
                characterId: c.id,
                prop: c.prop,
                activePerShot,
                ...(heardPerShot.some(Boolean) ? {heardPerShot} : {}),
                ...(howPerShot?.some(Boolean) ? {howPerShot} : {}),
            }
        })
    }
    return result
}

// Per beat: one flag per shot of that beat for whether a lyric is sung during it (slot.vocals, slot-relative times),
// plus who the singers are - grounding for step 11b so a character only sings, cries out or voices anything on a shot
// where the song's vocals are actually audible. Without it a beat summary like "the soprano's voice joins" ends up
// as a rendered singing mouth over an instrumental stretch, since there is no vocals track to contradict it.
// Beats without singers on screen never appear here.
// singersPerShot: who of them sings in each shot - the singers of the lines sung in it (singing.lines). The beat's singers
// alone let the planner give a verse of the lead to the whole band ("they belt the final phrases in tight harmony").
export type BeatSinging = {singerIds: string[]; singingPerShot: boolean[]; singersPerShot: string[][]}
export function singingPerBeat(input: CutsInput & Pick<Input, 'singing' | 'lyricsTiming'>): Record<string, BeatSinging> {
    const {slots, mapping, beats, singing, lyricsTiming} = input
    if (!singing) return {}
    const windows = shotWindowsPerBeat(input)
    const slotById = new Map(slots.map(s => [s.id, s]))
    const result: Record<string, BeatSinging> = {}
    for (const beat of beats) {
        const singerIds = singing.singers.filter(id => beat.characterIds.includes(id))
        if (!singerIds.length) continue
        // a line whose singer changes in it is as many pieces, each with its own singers (lib/singing-parts.ts)
        const sung = mapping
            .filter(m => m.beatId === beat.id)
            .flatMap(m => {
                const slot = slotById.get(m.slotId)
                return (slot?.vocals ?? [])
                    .flatMap(v =>
                        splitBySinger(
                            v,
                            slot!.start,
                            singing.lines.find(l => l.line === v.line),
                            lyricsTiming,
                            singerIds,
                        ),
                    )
                    .filter(piece => piece.singers.length)
                    .map(piece => ({
                        start: slot!.start + piece.start,
                        end: slot!.start + piece.end,
                        singers: piece.singers,
                    }))
            })
        const beatWindows = windows[beat.id] ?? []
        result[beat.id] = {
            singerIds,
            singingPerShot: beatWindows.map(w => isActive(w, sung)),
            singersPerShot: beatWindows.map(w =>
                singerIds.filter(id =>
                    isActive(
                        w,
                        sung.filter(s => s.singers.includes(id)),
                    ),
                ),
            ),
        }
    }
    return result
}

export function buildClipRequests(input: Input): ClipRequest[] {
    const {slots, mapping, beats, characters, music, shotMoments} = input
    const beatById = new Map(beats.map(b => [b.id, b]))
    // Who a text is about: the beats and the shot plans write every character as {Name} (lib/refs.ts) and are read by their
    // tokens. Beats and plans from before the tokens (no "tokens" mark) name characters in plain words - only for those the
    // names are still looked for in the text, until the project plans them again (--redo=beats)
    const beatTokens = beats.length > 0 && beats.every(b => b.tokens === true)
    const legacyNames = (c: {name: string; id: string}) => new RegExp(`\\b(?:${escapeRegExp(c.name)}|${escapeRegExp(c.id)})\\b`, 'gi')
    const idsIn = (text: string, tokens: boolean) =>
        tokens ? readTokens(text, characters).ids : characters.filter(c => new RegExp(legacyNames(c).source, 'i').test(text)).map(c => c.id)
    // >1 only for a group character (Character.isGroup) - which member image a given clip's subject resolves to
    const memberCounts = computeMemberCounts(beats, characters)
    const requests: ClipRequest[] = []
    // continuity facts in story order, with the beat and place they came from - see continuityFor
    // place: whether the fact is one of the place (undefined: a beat from before the facts said so), ids: whom it names
    let stateSoFar: {fact: string; beatId: string; locationId: string; place?: boolean; ids: string[]; about?: string}[] = []
    // C + D: blocking and camera state, carried across every shot of the whole song (not reset per clip or beat)
    let blockingCursor = 0
    let lastCamera: string | undefined
    let lastFraming: string | undefined
    const cameraCursor: Record<keyof typeof cameraMoves, number> = {low: 0, mid: 0, high: 0}
    // where every clip is cut - the planner's shots were counted from the same cuts
    const {cuts: cutsOf, fixed: fixedCuts} = cutsOfClips(input)

    for (const {beat, scene} of scenesOf(slots, mapping, beatById)) {
        const moments = beat.moments?.length ? beat.moments : splitSentences(beat.summary)
        // step 9b: one distinct action per shot, already sized to the beat's total shot count - sliced out in order
        const staged = shotMoments?.[beat.id] ? asBeatShots(shotMoments[beat.id]!) : undefined
        const flat = staged?.shots
        let shotCursor = 0
        // who the beat shows - its characters and whoever its shots put in the picture: the facts about them come with them
        const shown = [...new Set([...beat.characterIds, ...(staged?.shots.flatMap(s => s.characters ?? []) ?? [])])]

        scene.forEach((slot, k) => {
            const opensScene = k === 0
            const shotCount = cutsOf.get(slot.id)!.length
            const flatSlice = flat?.slice(shotCursor, shotCursor + shotCount)
            const view =
                typeof input.locationView === 'number'
                    ? input.locationView
                    : input.locationView === 'auto'
                      ? input.shotViews?.[beat.id]?.[shotCursor]
                      : undefined
            shotCursor += shotCount
            // a clip of a continuous beat starts on the last frame of the clip before it
            const startsFrom = k > 0 && isContinuous(beat, input.continuity) ? scene[k - 1]!.id : undefined
            requests.push(
                buildClip(
                    slot,
                    beat,
                    spread(moments, k, scene.length),
                    flatSlice,
                    continuityFor(beat, shown),
                    opensScene,
                    startsFrom,
                    input,
                    staged?.staging,
                    view,
                    staged?.tokens === true,
                ),
            )
        })
        // a fact that undoes earlier ones takes them out: a later clip got "lifted" and "lowered" both and drew either
        // and a new fact about the same thing replaces the one before, also where "ends" forgot it
        const ended = new Set(beat.stateAfter.flatMap(f => (typeof f === 'string' ? [] : (f.ends ?? []).map(sameFact))))
        const renewed = new Set(beat.stateAfter.flatMap(f => (typeof f !== 'string' && f.about && f.fact.trim() ? [sameFact(f.about)] : [])))
        if (ended.size || renewed.size) stateSoFar = stateSoFar.filter(s => !ended.has(sameFact(s.fact)) && !(s.about && renewed.has(s.about)))
        stateSoFar.push(
            ...beat.stateAfter
                .filter(fact => factText(fact).trim())
                .map(fact =>
                    typeof fact === 'string'
                        ? {fact, beatId: beat.id, locationId: beat.locationId, ids: []}
                        : {
                              fact: fact.fact,
                              beatId: beat.id,
                              locationId: beat.locationId,
                              place: fact.place,
                              ids: idsIn(fact.fact, true),
                              ...(fact.about ? {about: sameFact(fact.about)} : {}),
                          },
                ),
        )
    }
    return requests

    // Every fact of the whole story piles up to 25+ lines that don't belong to the clip's place or contradict it (the
    // video model draws them in anyway). A fact says whose it is: one of a place stays there - a clip at that place gets
    // it - and one about characters ({Name}) goes with them - a clip that shows them gets it, wherever it happened. A fact
    // of a beat from before that (a plain string) is taken as before: what happened at the clip's own location and what
    // the beat right before it left behind. The most recent few. What a mirror shows is not filtered here by words: the
    // beats prompt and filmableRules already say that a mirror shows the plain reflection of the room and is never a fact of it
    function continuityFor(beat: StoryBeat, shown: string[]) {
        const previous = beats[beats.findIndex(b => b.id === beat.id) - 1]
        return [
            ...new Set(
                stateSoFar
                    .filter(s =>
                        s.place === undefined
                            ? s.locationId === beat.locationId || s.beatId === previous?.id
                            : s.place || !s.ids.length
                              ? s.locationId === beat.locationId
                              : s.ids.some(id => shown.includes(id)),
                    )
                    .map(s => s.fact),
            ),
        ].slice(-MAX_CONTINUITY_FACTS)
    }

    function buildClip(
        slot: Slot,
        beat: StoryBeat,
        moments: string[],
        flatShotMoments: ShotPlan[] | undefined,
        state: string[],
        opensScene: boolean,
        startsFrom: string | undefined,
        {
            characters,
            locations,
            characterDescriptions,
            characterDescriptionVariants,
            locationDescriptions,
            locationAnchors,
            locationLayouts,
            lookBrief,
            language,
            singing,
            propActivity,
            stemsAvailable,
            pinStartFrame,
            contextFrames,
        }: Input,
        staging?: string,
        locationView?: number,
        planTokens = false,
    ): ClipRequest {
        const location = locations.find(l => l.id === beat.locationId)

        // performance mode: the parts of lines sung in this clip, each with its singer(s) - split where a singer changes within a line
        const lineOf = new Map(singing?.lines.map(l => [l.line, l]))
        const performed =
            singing && slot.vocals
                ? slot.vocals
                      .flatMap(v => splitBySinger(v, slot.start, lineOf.get(v.line), input.lyricsTiming, singing.singers))
                      .map(({singers, ...v}) => ({...v, singerIds: singers.filter(id => characters.some(c => c.id === id))}))
                      .filter(v => v.singerIds.length)
                : []
        // the singers are always on screen, first, in the order they sing - even if the beat forgot them
        const singerIds = [...new Set(performed.flatMap(v => v.singerIds))]
        // a clip has only the people of its own shots as references - a piece of a fight clip as any other: fewer pictures,
        // nobody to strike by mistake. The whole cast of the beat gave a clip of a band's drummer and singer all four players
        // and their instruments: the singer came out at the drum kit. A plan whose shots don't say who they show (from before
        // shot people) keeps the beat's cast, as does one that shows nobody at all
        const inShots =
            flatShotMoments?.length && (slot.micro || flatShotMoments.every(s => Array.isArray(s.characters)))
                ? new Set(flatShotMoments.flatMap(s => s.characters ?? []))
                : undefined
        const shotIds = inShots && (slot.micro || inShots.size > 0) ? inShots : undefined
        // a shot plan can stage a character the beat's own list forgot: named in the prompt without a picture, the video
        // model invents one - so whoever a shot shows is in the cast, with the picture made for them
        const plannedIds = flatShotMoments?.flatMap(s => s.characters ?? []) ?? []
        // the same goes for the layout of the place and the continuity facts: "Runa and Floki sit at the fire" with no picture
        // for them drew two more copies of the singer. A character the text names is in the clip, with its picture
        const namedIds = shotIds ? [] : [...new Set([...idsIn(staging ?? '', planTokens), ...state.flatMap(fact => idsIn(fact, beatTokens))])]
        const wanted = [
            ...singerIds,
            ...[...beat.characterIds, ...plannedIds, ...namedIds].filter(id => !singerIds.includes(id) && (!shotIds || shotIds.size === 0 || shotIds.has(id))),
        ]
            .filter((id, n, all) => all.indexOf(id) === n)
            .map(id => characters.find(c => c.id === id))
            .filter(c => c !== undefined)
        // the workflow takes MAX_REFERENCE_IMAGES pictures: whoever does not fit has no picture in this clip - said in the request
        const cast = wanted.slice(0, MAX_REFERENCE_IMAGES - (location ? 1 : 0) - (startsFrom && !pinStartFrame ? 1 : 0))
        const dropped = wanted.slice(cast.length).map(c => c.id)
        const droppedProps: string[] = []
        // a clip of its shots' people names nobody else: the model fills a name it has no picture for with a copy of one it has
        const namesOnlyCast = (text: string, tokens: boolean) => !shotIds || idsIn(text, tokens).every(id => cast.some(c => c.id === id))
        const placeLayout = location && locationLayouts?.[location.id]?.layout
        const placeSet = location ? locationLayouts?.[location.id]?.set : undefined

        // Subject N is always defined by Picture N. A group character (memberCounts[id] > 1) rotates through its
        // member pictures by slot index (groupMemberId) - computed once here so the picture file (pictureId) and
        // the description bound to it (from characterDescriptionVariants) always agree on which member this is;
        // resolving them separately previously let a shot's text describe one member while showing another's
        // picture, which the video model resolved by drifting the whole shot toward whichever member the text
        // described.
        function buildSubjects() {
            const base = [
                ...(location ? [{label: '<Subject 1>', name: location.name, kind: 'location' as const, id: location.id}] : []),
                ...cast.map(c => ({
                    label: '',
                    name: c.name,
                    kind: 'character' as const,
                    id: c.id,
                    role: c.role,
                    prop: c.prop,
                    propStem: c.propStem,
                    isGroup: c.isGroup,
                    alike: c.alike,
                    hands: handsOf(c),
                    // a prop that stands in a place (a drum kit) is not in the picture: the picture shows the player standing
                    // with what they hold of it - a model given only that drew the player twice, at the kit and standing (#327)
                    stationary: c.propCarried === false && c.prop ? c.prop : undefined,
                    // the subject of the character's prop picture (config.propPictures), and on that one the subject of its owner
                    propLabel: undefined as string | undefined,
                    owner: undefined as string | undefined,
                })),
            ].map((s, n) => {
                const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
                const variant = members > 1 ? slot.index % members : 0
                const pictureId = members > 1 ? groupMemberId(s.id, variant) : s.id
                const description =
                    s.kind === 'location'
                        ? (locationDescriptions[s.id] ?? '')
                        : (characterDescriptionVariants?.[s.id]?.[variant] ?? characterDescriptions[s.id] ?? '')
                // how many of a group the beat shows together (Beat.groupSize) - stated in the subject definition so the
                // video model does not pick the number itself (it drew six of "the other five")
                const count = s.kind === 'character' && s.isGroup ? beat.groupSize?.[s.id] : undefined
                return {
                    ...s,
                    label: `<Subject ${n + 1}>`,
                    picture: `<Picture ${n + 1}>`,
                    pictureId,
                    description,
                    count,
                    companions: [] as string[],
                    // the group's members without a picture in this clip, in words
                    others: [] as string[],
                    companionOf: undefined as string | undefined,
                }
            })
            // A group the beat shows several of at once (Beat.groupSize > 1) gets more of its member pictures, each a subject of
            // its own next to the group's: with one picture for all of them, two of the group in one frame came out as the same
            // person (#9). The text still names the group by its own subject; wherever it is in the frame, these are named with
            // it. Only the picture slots left over are used - a member of a group gives way before anybody else.
            let free = MAX_REFERENCE_IMAGES - base.length - (startsFrom && !pinStartFrame ? 1 : 0)
            // config.propPictures: the prop of each character in the clip, after the characters and before a group's other members -
            // the props of the players heard in this clip first. A prop that does not fit is drawn from its words, as without the setting
            type CastSubject = Extract<(typeof base)[number], {kind: 'character'}>
            const heardHere = (s: CastSubject) =>
                s.propStem !== undefined && (propActivity?.[s.propStem] ?? []).some(r => r.end > slot.start && r.start < slot.end)
            const owners = base.filter((s): s is CastSubject => s.kind === 'character' && input.props?.[s.id] !== undefined)
            const propSubjects: (Omit<CastSubject, 'kind'> & {kind: 'prop'})[] = []
            for (const owner of [...owners.filter(heardHere), ...owners.filter(s => !heardHere(s))]) {
                const prop = input.props![owner.id]!
                if (free <= 0) {
                    droppedProps.push(prop.id)
                    continue
                }
                free--
                const n = base.length + propSubjects.length + 1
                propSubjects.push({
                    ...owner,
                    kind: 'prop',
                    id: prop.id,
                    name: prop.name,
                    label: `<Subject ${n}>`,
                    picture: `<Picture ${n}>`,
                    pictureId: prop.id,
                    description: prop.description,
                    prop: undefined,
                    propStem: undefined,
                    stationary: undefined,
                    isGroup: undefined,
                    count: undefined,
                    companions: [],
                    owner: owner.label,
                })
                owner.propLabel = `<Subject ${n}>`
            }
            const companions: typeof base = []
            for (const s of base) {
                const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
                if (s.kind !== 'character' || !s.isGroup || s.alike || !s.count || s.count < 2 || members < 2) continue
                const first = slot.index % members
                for (let m = 1; m < Math.min(s.count, members) && free > 0; m++, free--) {
                    const n = base.length + propSubjects.length + companions.length + 1
                    const variant = (first + m) % members
                    companions.push({
                        ...s,
                        label: `<Subject ${n}>`,
                        picture: `<Picture ${n}>`,
                        pictureId: groupMemberId(s.id, variant),
                        description: characterDescriptionVariants?.[s.id]?.[variant] ?? characterDescriptions[s.id] ?? '',
                        companions: [],
                        companionOf: s.label,
                    })
                    s.companions.push(`<Subject ${n}>`)
                }
            }
            // a group with more members than pictures in the clip: the members without a picture here are said in words, by the
            // first sentence of their description (who they are, not the costume they share). With one picture, one person
            // described and "keep their face from the picture", a crowd of 20 came out as 20 copies of her (tides-261115, slot-014)
            for (const s of base) {
                const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
                if (s.kind !== 'character' || !s.isGroup || s.alike || members < 2 || (s.count !== undefined && s.count <= s.companions.length + 1)) continue
                const first = slot.index % members
                s.others = Array.from(
                    {length: members - 1 - s.companions.length},
                    (_, m) => characterDescriptionVariants?.[s.id]?.[(first + s.companions.length + 1 + m) % members],
                )
                    .map(d => (d?.split(/(?<=\.)\s/)[0] ?? '').trim().replace(/\.$/, ''))
                    .map(d => d.charAt(0).toLowerCase() + d.slice(1))
                    .filter(d => d)
            }
            const subjects = [...base, ...propSubjects, ...companions]
            const locationSubject = subjects.find(s => s.kind === 'location')
            const castSubjects = base.filter(s => s.kind === 'character')

            // speaker ids (S1), (S2), ... in the order the singers first sing in this clip
            const singerSubjects = singerIds.map(id => castSubjects.find(s => s.id === id)).filter(s => s !== undefined)
            const speakerOf = (id: string) => `(S${singerIds.indexOf(id) + 1})`
            const voice = (s: {id: string; label: string}) => `${s.label} ${speakerOf(s.id)}`
            const vocals = performed.map(v => ({...v, singers: singerSubjects.filter(s => v.singerIds.includes(s.id))})).filter(v => v.singers.length)
            const performing = vocals.length > 0
            const voices = joinAnd(singerSubjects.map(voice))
            return {subjects, locationSubject, castSubjects, propSubjects, singerSubjects, speakerOf, voice, vocals, performing, voices}
        }

        const {subjects, locationSubject, castSubjects, propSubjects, singerSubjects, speakerOf, voice, vocals, performing, voices} = buildSubjects()
        // the last frame of the previous clip, after the subjects' pictures: a standalone <Picture N>, the first frame of [Shot 1]
        // Pinned: the frame is the video's real first frame, no longer a picture of its own. Given as a reference
        // picture as well, the model blended the same image in a second time, shifted - a ghost double of the
        // people and displaced wall patches that grew over the clip - so then the prompt only says that the
        // shot goes on from its first frame, without a `<Picture N>` to point at
        const framePicture = startsFrom && !pinStartFrame ? `<Picture ${subjects.length + 1}>` : undefined
        const pinnedFrame = startsFrom !== undefined && pinStartFrame === true

        // The vocals track's audio still covers the whole clip (see tracks below - same "always full clip length"
        // reasoning), but the prompt has to say in words where inside it the singing actually happens, or the
        // model reads an open-ended vocal reference as the singer performing for the whole clip.
        // Padded slightly so the on/offset word isn't clipped, clamped back into the clip's own span.
        const vocalsWindow = performing
            ? (() => {
                  const pad = 0.2
                  const from = slot.start + Math.min(...vocals.map(v => v.start))
                  const to = slot.start + Math.max(...vocals.map(v => v.end))
                  return {start: round(Math.max(slot.start, from - pad)), end: round(Math.min(slot.end, to + pad))}
              })()
            : undefined

        // Same idea as vocalsWindow, for an instrument track: a clip-wide "partially_copy" claim outweighs the
        // per-shot idle notes below when the instrument is only active in some of this clip's shots (e.g. a
        // guitarist who picks the guitar up partway through) - state the real window explicitly.
        // Where in the clip an instrument is heard, in song time: every span of its own, a little wider - undefined when it is
        // heard (nearly) all through the clip. One window from the first to the last moment it is heard lost a silent stretch
        // in between: in an a-cappella line in the middle of a clip the band played on (tides slot-025, #325)
        const instrumentSpans = (stem: PropStem) => {
            const pad = 0.2
            const ranges = (propActivity?.[stem] ?? []).map(r => ({start: r.start - pad, end: r.end + pad}))
            return activeSpans({start: slot.start, end: slot.end}, ranges)
                ?.reduce<{start: number; end: number}[]>((all, r) => {
                    const last = all.at(-1)
                    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
                    else all.push({...r})
                    return all
                }, [])
                .map(r => ({start: round(r.start), end: round(r.end)}))
        }
        // "from 02:40.287 to 02:42.650 and from 02:46.450 to 02:48.229", and the same as "02:40.287-02:42.650 and 02:46.450-02:48.229"
        const spanText = (spans: {start: number; end: number}[]) =>
            spans.map(r => `from ${formatTimestamp(r.start)} to ${formatTimestamp(r.end)}`).join(' and ')
        const spanRanges = (spans: {start: number; end: number}[]) => spans.map(r => `${formatTimestamp(r.start)}-${formatTimestamp(r.end)}`).join(' and ')
        const stillText = (spans: {start: number; end: number}[]) => (spans.length > 1 ? 'between and outside these spans' : 'outside that span')

        // Multi-track audio: one <Audio N> per stem actually audible on screen, cut to the clip's full length
        // (never a narrower window - a short snippet has no clear position inside an 8.5s latent unless it
        // starts at the clip's own t=0, so "the whole clip, with real silence where nothing plays" is the only
        // version that's unambiguously aligned). Drums is always included, purely for cut/blocking timing, even
        // with no drummer on screen - every other stem only appears when a castSubject on that propStem is
        // actually active somewhere in this clip. Subjects sharing a propStem (two guitars, or several
        // characters lumped onto demucs' "other" stem) share the one track for that stem. Without separated
        // stems (alignLyrics: false - clip mode, nobody sings) there's no drums stem either, so the anchor
        // falls back to the whole, unseparated song - same role (cut/blocking timing only), weaker claim.
        // Order matters: whichever track drives an actual visible performance (vocals' lip movement, an active
        // instrument's playing motion - partially_copy) goes first; the always-present anchor track, which only
        // ever grounds cut/blocking timing (weak_reference, never a performance), goes last. Tested live -
        // drums-first measurably desynced lip movement from the vocals track even though the vocals audio
        // itself was untouched; putting the performance-driving track at <Audio 1> fixed it.
        // parts: a track mixed of several stems (stem "mix-..."), with who plays which of them
        type Part = {stem: PropStem; subjects: typeof castSubjects}
        type Track = {label: string; stem: 'drums' | PropStem | 'vocals' | 'song' | MixStem; subjects: typeof castSubjects; parts?: Part[]}
        const clipActive = (stem: PropStem) => (propActivity?.[stem] ?? []).some(r => r.end > slot.start && r.start < slot.end)
        const propGroups = new Map<PropStem, typeof castSubjects>()
        // a player no shot of the clip shows is heard off camera: their track drives nobody's hands (a "performance
        // reference for <Subject 5>'s drumming" put the drummer into every clip, without her kit)
        const shown = (id: string) => !plannedIds.length || plannedIds.includes(id) || singerIds.includes(id)
        for (const s of castSubjects) if (s.propStem && shown(s.id)) propGroups.set(s.propStem, [...(propGroups.get(s.propStem) ?? []), s])

        // MAX_REF_AUDIOS: MiniMaxH3ReferenceToVideo only has 3 ref_audio slots (see comfy/helpers.ts). The vocals (lip-sync)
        // and the drums (cut/blocking timing, and the drummer's playing) always have their own; the other players heard in the
        // clip share what is left - a track each while there are slots, else the last of them one mix of their stems
        // (mixStem, made by lib/music.ts mixStems). Dropping the players that did not fit left the bass of a four-piece band
        // with no audio at all, behind vocals, guitar and the drums. Their activity still comes from each stem on its own.
        const players: Part[] = [...propGroups].filter(([stem]) => stem !== 'drums' && clipActive(stem)).map(([stem, subjects]) => ({stem, subjects}))
        // No drummer in the picture: the drum track only times the cuts, and the whole song is locked into the latent for that
        // already (MiniMaxH3AddGuide in the clip workflows) - its slot goes to the players, so bass and guitar keep a track
        // each instead of one mix (tides: the bass was heard and the bassist did not play, the mix could not tell them apart).
        // A clip with nothing else to give keeps the drums: a workflow needs at least one track.
        const drummerShown = clipActive('drums') && (propGroups.get('drums')?.length ?? 0) > 0
        const anchorKept = !stemsAvailable || drummerShown || (!performing && !players.length)
        const freeSlots = MAX_REF_AUDIOS - (anchorKept ? 1 : 0) - (performing ? 1 : 0)
        const own = players.length <= freeSlots ? players : players.slice(0, Math.max(0, freeSlots - 1))
        const mixed = players.slice(own.length)
        const performanceTracks: Track[] = [
            ...(performing ? [{label: '', stem: 'vocals' as const, subjects: singerSubjects}] : []),
            ...own.map(p => ({label: '', stem: p.stem, subjects: p.subjects})),
            ...(mixed.length > 1
                ? [{label: '', stem: mixStem(mixed.map(p => p.stem)), subjects: mixed.flatMap(p => p.subjects), parts: mixed}]
                : mixed.map(p => ({label: '', stem: p.stem, subjects: p.subjects}))),
        ]
        const anchorTrackDef: Track = stemsAvailable
            ? {label: '', stem: 'drums' as const, subjects: clipActive('drums') ? (propGroups.get('drums') ?? []) : []}
            : {label: '', stem: 'song' as const, subjects: []}
        const tracks = [...performanceTracks.slice(0, MAX_REF_AUDIOS - (anchorKept ? 1 : 0)), ...(anchorKept ? [anchorTrackDef] : [])]
        tracks.forEach((t, n) => (t.label = `<Audio ${n + 1}>`))
        const anchorTrack = tracks.find(t => t.stem === 'drums' || t.stem === 'song')
        const vocalsTrack = performing ? tracks.find(t => t.stem === 'vocals') : undefined

        // Shots: more cuts with more energy, cut on downbeats
        // with context frames the video starts that much earlier: the frames of the clip before, then this clip's own time
        const lead = startsFrom && contextFrames ? (contextFrames + CONTEXT_SETTLE) / FPS : 0
        // a line that starts a moment before the clip is sung from its start - never at a time before it ("-1:59.998", #968)
        const clipTime = (t: number) => formatTimestamp(Math.max(0, t + lead))
        const duration = round(slot.end - slot.start + lead)
        const shotCount = cutsOf.get(slot.id)!.length
        const energyLevel = slot.energy < 0.4 ? 'low' : slot.energy < 0.7 ? 'mid' : 'high'

        // a character of the clip becomes its <Subject N>, anybody else their plain name: from the {Name} tokens of the text,
        // or - in a beat or plan from before them - from the name or id ("Der Mann", "der-mann") written in it
        // a name the planner wrote without its braces ("keeping Elias centred" in a camera line) is the same person: the label too
        // (#824) - the name as the cast spells it, a whole word, the case kept, so that a name that is also a word is not hit
        const bareNames = (text: string) =>
            castSubjects.reduce((t, s) => t.replace(new RegExp(`(?<![\\w{])${escapeRegExp(s.name)}(?![\\w}])`, 'g'), s.label), text)
        // a person as the prompt names them: "<Subject 2>, Elias," - compact says it once, the label alone (#824)
        const named = (s: {label: string; name: string}) => (input.clipPrompt === 'compact' ? s.label : `${s.label}, ${s.name},`)
        const namedInList = (s: {label: string; name: string}) => (input.clipPrompt === 'compact' ? s.label : `${s.label} (${s.name})`)
        const withLabels = (text: string, tokens: boolean) =>
            tokens
                ? bareNames(replaceTokens(text, characters, c => castSubjects.find(s => s.id === c.id)?.label ?? c.name))
                : castSubjects.reduce((t, s) => t.replace(legacyNames(s), s.label), text)

        // with vocals, a cut never falls into a sung word
        const cuts = avoidWords(
            cutsOf.get(slot.id)!,
            vocals.flatMap(v => v.words),
            120 / music.bpm,
            duration,
            fixedCuts.get(slot.id),
        )
        const inShot = (j: number, t: number) => t >= cuts[j]! && (j === cuts.length - 1 || t < cuts[j + 1]!)
        // each shot sings the words heard in it: a line crossing a cut is split there
        // `heard`: where its singing is heard - before its first word when the sound runs into it (a word the timing lost, #738),
        // never back into the cut or the words sung before it; the timing itself stays as it is
        const shotVocals = vocals
            .flatMap(v => splitAtCuts(v, cuts))
            .map((v, _, all) => {
                const cut = cuts.findLast(c => c <= v.start) ?? 0
                const before = Math.max(cut, ...all.filter(o => o !== v && o.start < v.start).map(o => o.end))
                const lead = input.vocalPeaks
                    ? voiceLead(
                          v.words.map(w => ({start: slot.start + w.start, end: slot.start + w.end})),
                          input.vocalPeaks,
                          slot.start + before,
                      )
                    : 0
                return {...v, heard: lead >= MISSING_WORD_LEAD ? round(v.start - lead) : v.start}
            })

        function buildShots() {
            let singingShots = 0
            return cuts.map((at, j) => {
                const plan = flatShotMoments?.[j]
                const written = plan?.action ? {text: plan.action, tokens: planTokens} : {text: spread(moments, j, shotCount).join(' '), tokens: beatTokens}
                const moment = withLabels(written.text, written.tokens)
                // the beat's establishing shot shows everyone, later shots vary the blocking (see pickFocus)
                const firstNamed = idsIn(written.text, written.tokens)[0]
                const named = castSubjects.find(s => s.id === firstNamed)
                const starting = shotVocals.filter(v => inShot(j, v.start))
                const continuing = shotVocals.filter(v => v.start < at && v.end > at)
                // while someone sings, they always stay in frame - the establishing shot still shows everyone, singers first
                const singersHeard = [...new Set([...continuing, ...starting].flatMap(v => v.singers))]
                // staged by the planner: who is in the picture is its call - a singer it left out is heard off screen (a shot of the
                // band while she sings). Pulled in anyway, the singer stood "in the frame" without a place, and the video model
                // merged her into the one woman it had a place for: the singer holding the bassist's bass (tides-261115, slot-019/026)
                const planned = plan?.characters?.map(id => castSubjects.find(s => s.id === id)).filter(s => s !== undefined)
                // a shot of a player's hands on the instrument (plan.hands): that player alone - the face is out of the frame,
                // so the singer of the line is not pulled in
                const player = plan?.hands ? castSubjects.find(s => s.id === plan.hands && s.prop) : undefined
                // the planner put nobody in it: the place alone - a face or a reflection in it would be drawn from whoever's picture the
                // clip has (#1296: the villagers' woman as Narcissus' reflection)
                const placeOnly = !player && plan?.characters !== undefined && !plan.characters.length
                const singersInShot = player || placeOnly ? [] : planned?.length ? singersHeard.filter(s => planned.some(p => p.id === s.id)) : singersHeard
                const focus = player
                    ? [player]
                    : placeOnly
                      ? []
                      : planned?.length
                        ? planned
                        : opensScene && j === 0
                          ? [...new Set([...singersInShot, ...castSubjects])]
                          : pickFocus(castSubjects, singersInShot, blockingCursor++, named)
                // a shot with a line start frames the singer, with a calmer camera
                // a clip that goes on from the last frame of the one before has no cut at its start: the camera move and the
                // framing of that frame go on too, or the picture is seamless and the motion reverses (dolly in -> crane up)
                const goesOn = j === 0 && startsFrom !== undefined && lastCamera !== undefined && lastFraming !== undefined
                const framing = player
                    ? `extreme close-up of the ${player.hands}`
                    : goesOn
                      ? lastFraming!
                      : plan?.framing
                        ? plan.framing
                        : starting.length
                          ? singingFramings[singingShots++ % singingFramings.length]!
                          : framings[beat.kind][j % 4]!
                const cameraLevel = starting.length ? (energyLevel === 'high' ? 'mid' : 'low') : energyLevel
                const camera = goesOn
                    ? lastCamera!
                    : plan?.hold
                      ? 'the camera is held still, locked off'
                      : plan?.camera
                        ? withLabels(plan.camera, planTokens)
                        : nextCamera(cameraLevel, cameraCursor, lastCamera)
                lastCamera = camera
                lastFraming = framing
                return {
                    label: `[Shot ${j + 1}]`,
                    at,
                    framing,
                    camera,
                    plan,
                    hands: player,
                    subjects: [
                        ...(locationSubject ? [locationSubject.label] : []),
                        ...focus.flatMap(s => [s.label, ...s.companions, ...(s.propLabel ? [s.propLabel] : [])]),
                    ],
                    focus,
                    // whom the shot shows singing: a singer the plan shows from behind is in the picture, the line heard, not mouthed
                    singers: singersInShot.filter(s => !plan?.people?.[s.id]?.faceHidden),
                    moment,
                    starting,
                    continuing,
                }
            })
        }

        const shots = buildShots()

        // clip mode: the lyrics are a cue in <Audio 1> - with timing in the shot they're sung in, else spread evenly
        const sung = slot.lyrics.filter(l => !l.startsWith('('))
        const cueLines = (j: number) =>
            slot.vocals
                ? slot.vocals.filter(v => inShot(j, v.start) && !v.wordless).map(v => v.text)
                : sung.filter((_, n) => Math.floor((n * shots.length) / sung.length) === j)
        // `seen`: the singers of the shot's picture - a line nobody of them sings is heard off screen, and nobody in the frame mouths it
        const sings = (v: (typeof vocals)[number] & {continues?: boolean}, seen?: {id: string}[]) => {
            // a wordless sound has no words to mouth: what it is, never quoted as lyrics
            if (v.wordless) {
                const shown = seen ? v.singers.filter(s => seen.some(o => o.id === s.id)) : v.singers
                if (!shown.length) return `the voice of ${joinAnd(v.singers.map(voice))} is heard off screen, a wordless ${v.text}`
                return `${joinAnd(shown.map(voice))} ${shown.length > 1 ? 'let' : 'lets'} out a wordless ${v.text}`
            }
            const words = `<d>[${language}] ${v.continues && !v.text.endsWith('-') ? normalizeLyric(v.text).replace(/\.$/, '') : normalizeLyric(v.text)}</d>`
            const shown = seen ? v.singers.filter(s => seen.some(o => o.id === s.id)) : v.singers
            // nobody in the frame mouths it: the shot's "stays silent, lips together" says so for everyone in it
            if (!shown.length) return `the voice of ${joinAnd(v.singers.map(voice))} is heard off screen, singing ${words}`
            return `${joinAnd(shown.map(voice))} ${shown.length > 1 ? 'sing' : 'sings'} ${words}`
        }

        // "not playing" / "hands off it" reads as a negation to the video model, which tends to render the
        // negated action anyway (it renders "holding", not "not holding") - a concrete, affirmative hand/prop
        // position actually stops the miming. Rotated for variety across shots, never the same phrase twice
        // running. Phrased without assuming human anatomy or clothing (no "pocket", no "hip", and the character's own
        // "hands" - handsOf: paws, tentacles) - the performer behind a propStem isn't always a person in a jacket. Split
        // by whether the instrument is carried (guitar, bass, ...) or stationary (drums, piano - nobody "holds" a drum kit
        // at their side).
        type Pose = (prop: string, hands: string) => string
        const idlePropPoses: Partial<Record<PropStem, Pose[]>> = {
            drums: [
                (prop, hands) => `sits at the ${prop}, ${hands} resting on the heads, motionless`,
                prop => `stands behind the ${prop}, sticks resting on it, still`,
                (prop, hands) => `keeps still at the ${prop}, ${hands} quiet on the rims`,
            ],
            piano: [
                (prop, hands) => `sits at the ${prop}, ${hands} resting on the keys, motionless`,
                (prop, hands) => `stands beside the ${prop}, ${hands} resting on its edge, still`,
                (prop, hands) => `keeps still at the ${prop}, ${hands} quiet on the keys`,
            ],
        }
        const idlePropPosesDefault: Pose[] = [
            (prop, hands) => `rests the ${hands} flat on the body of the ${prop}, motionless`,
            (prop, hands) => `lets the ${prop} hang from its strap, the ${hands} resting still on its body`,
            (prop, hands) => `keeps the ${hands} resting quietly on the body of the ${prop}, unmoving`,
            (prop, hands) => `holds the ${prop} against their side, the ${hands} resting still on its body`,
        ]

        // The prop's real audio state, stated plainly with the character's own prop name - never a fixed verb per instrument.
        // Whoever's stem is heard in the shot always gets it, whatever the moment says: a moment that names the player
        // can still leave them idle ("presses her palms against the rails" while the drums are heard). The planner's
        // "playing:" phrase - what the hands do on it - is the sentence when there is one. An unheard prop gets a still
        // pose only when the moment does not name its player, whose action the pose would contradict.
        function propNote(focus: typeof castSubjects, start: number, end: number, moment: string, shotIndex: number, people?: ShotPlan['people']): string {
            if (!propActivity) return ''
            const notes = focus
                .filter(s => s.propStem && s.prop && propActivity[s.propStem]?.length)
                .flatMap(s => {
                    if (isActive({start, end}, propActivity[s.propStem!]!)) {
                        const plays = people?.[s.id]?.plays?.replace(/[.\s]+$/, '')
                        // heard for part of the shot only: when, in the clip's own time, and held still before or after
                        const spans = activeSpans({start, end}, propActivity[s.propStem!]!)
                        const when = spans
                            ? spans.map(span => `from ${clipTime(span.start - slot.start)} to ${clipTime(span.end - slot.start)}`).join(' and ')
                            : 'through the whole shot'
                        const still = !spans
                            ? ''
                            : spans.length > 1
                              ? ` - in between and outside these times the ${s.prop} is held still`
                              : ` - ${spans[0]!.start > start + 0.05 ? 'before and ' : ''}after that the ${s.prop} is held still`
                        return [
                            plays
                                ? `${named(s)} plays the ${s.prop} ${when}: ${withLabels(plays, planTokens)}${still}.`
                                : `${named(s)} ${spans ? `plays the ${s.prop} ${when}${still}` : `is actively using the ${s.prop} right now`}.`,
                        ]
                    }
                    if (moment.includes(s.label)) return []
                    const poses = idlePropPoses[s.propStem!] ?? idlePropPosesDefault
                    return [`${named(s)} ${poses[shotIndex % poses.length]!(s.prop!, s.hands)}.`]
                })
            // a keyboard is seen from its player's side (#1241): the picture of it shows the keys toward the viewer, and a player facing
            // the lens was drawn behind it, reaching over from the wrong side - the planner's "from the left of the stage" alone did not turn him
            const sides = focus
                .filter(s => s.propStem === 'piano' && s.prop)
                .map(
                    s =>
                        `${named(s)} is seen from the side, in profile, the keys of the ${s.prop} in front of them running across the frame, the ${s.hands} on the keys from their own side.`,
                )
            const all = [...sides, ...notes]
            return all.length ? ` ${all.join(' ')}` : ''
        }

        // The fixed features of the place (step locationAnchors, chosen by the LLM) - repeated in every shot with somebody in
        // it, since a shot with only a location *label* to go on tends to fall back to the characters' own reference pictures'
        // plain grey background instead - observed in practice for solo shots and two-character medium-close-ups, and
        // for groups: three people in a medium close-up and four in a wide shot came out as the reference figures
        // lined up on their grey backdrop (roots-of-the-world), which a group of that size had no anchor against.
        const locationAnchor = locationSubject ? locationAnchors?.[locationSubject.id]?.trim() || undefined : undefined

        function buildShotTexts() {
            return shots.map((shot, j) => {
                const moment = j > 0 && shot.moment === shots[j - 1]!.moment ? `The same action continues, seen closer: ${shot.moment}` : shot.moment
                const propClause = propNote(shot.focus, slot.start + shot.at, slot.start + (cuts[j + 1] ?? duration), moment, j, shot.plan?.people)
                // a singer in frame while nobody sings (an instrumental stretch, or between lines) gets a concrete mouth
                // position, same reasoning as the idle prop poses - the story text may still say they "cry out". Only the
                // lip-sync is ruled out, not the emotion: the retention line keeps expression free. The clause names no face (#755):
                // "the face showing ..." turned a singer seen from behind to the lens, and walking away face first is walking backwards
                // In a wide shot it names no lips either: the faces are small there, and the lips of someone seen from behind
                // (walking away, the back to the lens - a wide shot only) turned him to the lens again, walking backwards
                const onSinger = shot.starting.length > 0 || shot.continuing.length > 0
                // and in a song with a singer, everybody else in frame while nobody sings, too: a guitarist with nothing said of his
                // mouth came out with it open, singing along to the riff (tides, after he was taken out of the singers)
                const silentSingers = shot.focus.filter(
                    s => (singing?.singers.includes(s.id) || (singing?.singers.length && !onSinger)) && !shot.singers.includes(s),
                )
                const silentWho = silentSingers.length > 1 ? joinAnd(silentSingers.map(namedInList)) : silentSingers[0] ? named(silentSingers[0]) : ''
                const silentClause = !silentSingers.length
                    ? ''
                    : shot.plan?.size === 'wide'
                      ? ` ${silentWho} ${silentSingers.length > 1 ? 'are' : 'is'} silent.`
                      : ` ${silentWho} ${silentSingers.length > 1 ? 'keep' : 'keeps'} their lips together and still, silent.`
                // while the singer sings, everyone else in the frame (a shadow, a creature of fog) sits it out - the video
                // model otherwise gives the lip-sync to them too, and the singer ends up in a duet with them
                const others = onSinger ? shot.focus.filter(s => !singing?.singers.includes(s.id)) : []
                const othersClause = others.length
                    ? ` ${others.length > 1 ? joinAnd(others.map(namedInList)) : named(others[0]!)} ${others.length > 1 ? 'stay' : 'stays'} silent, lips together and still, while the singing goes on.`
                    : ''
                const focusLabels = joinAnd(shot.focus.map(s => s.label))
                // "medium shot, three-quarter angle from behind Elias" + " of <Subject 2> in <Subject 1>": the size first, then who and
                // where, then the angle - joined as it was, the sentence read "… from behind Elias of <Subject 2>" (#824, compact only)
                // a name in the framing ("from behind Elias") is the label of this clip - here, not in shot.framing, which the next clip
                // goes on from with labels of its own (#824)
                const framing = bareNames(shot.framing)
                const framed = (rest: string) => {
                    const cut = input.clipPrompt === 'compact' ? framing.indexOf(', ') : -1
                    return cut < 0 ? `${framing}${rest}` : `${framing.slice(0, cut)}${rest}${rest ? ',' : ''} ${framing.slice(cut + 2)}`
                }
                const where = (still: boolean) => (locationSubject ? `${still ? ', still' : ''} in ${locationSubject.label}, ${the(locationSubject.name)}` : '')
                // a shot of a player's hands: both hands at work and the instrument between them, never the face - the hands
                // fill the frame, where the playing is easiest to keep in time with its track
                const opening = shot.hands
                    ? `${shot.label} ${j === 0 ? 'An' : `At ${clipTime(shot.at)}, the shot cuts to an`} extreme close-up of the ${shot.hands.hands} of ${shot.hands.label}, ${shot.hands.name}, on the ${shot.hands.prop}${where(j > 0)}; ${shot.camera}. ${shot.hands.hands === 'hands' ? 'The hand that strikes, picks or strums, the hand that holds, frets or presses,' : `The ${shot.hands.hands} - what strikes, picks or strums and what holds, frets or presses -`} and the body of the ${shot.hands.prop} fill the frame; the face is out of the frame.`
                    : j === 0
                      ? onSinger
                          ? `${shot.label} A ${framed(` of ${focusLabels}${locationSubject ? ` in ${locationSubject.label}, ${the(locationSubject.name)}` : ''}`)}; ${shot.camera}.`
                          : `${shot.label} A ${framed(locationSubject ? ` of ${locationSubject.label}, ${the(locationSubject.name)}` : '')}; ${shot.camera}.`
                      : // repeats the location on every cut, not just the first shot - otherwise a shot with no location
                        // callout tends to fall back to the character reference pictures' plain grey background
                        `${shot.label} At ${clipTime(shot.at)}, the shot cuts to a ${framed(`${shot.focus.length === 1 || onSinger ? ` of ${focusLabels}` : ''}${locationSubject ? `, still in ${locationSubject.label}, ${the(locationSubject.name)}` : ''}`)}; ${shot.camera}.`
                const fromFrame = j === 0 && framePicture ? ` The shot begins from ${framePicture} and goes on from there.` : ''
                // staged: each person's place, posture and movement as the planner wrote them (one position each); a shot without a
                // plan keeps the fixed positions
                const stagedPeople = shot.plan?.people
                // the other members of a group the frame shows several of (see buildSubjects), right next to it
                const together = (s: (typeof shot.focus)[number]) =>
                    s.companions.length
                        ? `, with ${joinAnd(s.companions)} beside ${s.companions.length > 1 ? 'them' : 'it'} - ${s.companions.length > 1 ? `${s.companions.length} more` : 'another one'} of ${the(s.name)}, each the one in their own picture`
                        : ''
                const personInFrame = (s: (typeof shot.focus)[number], n: number) => `${personAlone(s, n)}${together(s)}`
                // a crowd with its fixed place and the band in one shot, told as the picture is built from the lens: the crowd first, nearest,
                // backs to the camera; then the band as one group far beyond it, each by where they are and what they do - no place in the
                // frame of their own. With every player placed in the frame on their own ("sharp, right of centre") the singer was drawn big
                // among the crowd in three renders of tides-261115 slot-028, and the crowd faced the camera (slot-025); told this way she
                // stayed small on the stage in two of two
                const crowd = placeSet?.stage ? shot.focus.find(s => s.isGroup && placeSet.spots[s.id]) : undefined
                const onStage = crowd ? shot.focus.filter(s => !s.isGroup && (s.prop || input.singing?.singers.includes(s.id))) : []
                const personAlone = (s: (typeof shot.focus)[number], n: number) => {
                    const p = stagedPeople?.[s.id]
                    // compact: the token only - the name next to it called one person twice in one sentence (#824)
                    const who = input.clipPrompt === 'compact' ? s.label : `${s.label}, ${s.name}`
                    const far = crowd !== undefined && onStage.includes(s)
                    // not for a singer the plan shows from behind (#822): "three-quarter back view" and "the face clearly visible" cannot both hold
                    const face = shot.singers.includes(s) && !p?.faceHidden && !far ? ', the face clearly visible' : ''
                    if (!shot.plan) return `${who}, ${shot.focus.length === 1 ? 'filling the frame' : positions[n % positions.length]}${face}`
                    // somebody in the picture the planner gave no entry of their own: the shot's "rest" says what they do
                    // A fixed place of theirs (#1119) is where they are: "The audience, in the frame" put the crowd on the stage between
                    // the band in a wide shot of everyone (tides-261115, slot-040)
                    const spot = s.stationary || s.isGroup ? placeSet?.spots[s.id]?.replace(/[.\s]+$/, '') : undefined
                    if (s === crowd && onStage.length)
                        return `${who}, nearest to the camera, their backs to it, facing the band${spot ? ` - in their fixed place: ${spot}` : ''}`
                    if (!p)
                        return `${who}, ${spot ? `${s.stationary ? `at the ${s.stationary}, ${playedFrom}` : 'in their fixed place'}: ${spot}` : 'in the frame'}${face}`
                    // experimental (#1250): a player or singer with a spot on the stage stands there - the code says it, no check asks
                    const ownSpot = !s.stationary && !s.isGroup ? placeSet?.spots[s.id]?.replace(/[.\s]+$/, '') : undefined
                    return `${who}, ${ownSpot ? `in their fixed place: ${ownSpot}; ` : ''}${
                        // compact: the movement is told by the shot's action - told again here, the two differed in detail (#824)
                        [p.state, far ? undefined : p.frame, input.clipPrompt === 'compact' && shot.plan.action ? undefined : p.motion]
                            .filter(Boolean)
                            .map(t => withLabels(t!, planTokens))
                            .join('; ') || 'in the frame'
                    }${face}`
                }
                // who is in the frame without a line of their own is busy with the event too, each in their own way - never
                // standing by: the video model otherwise lets them wait in their reference pose while the shot's two or
                // three people act
                const unstaged = shot.plan ? shot.focus.filter(s => !stagedPeople?.[s.id]) : []
                const rest = said(shot.plan?.rest)
                const restClause = unstaged.length
                    ? ` ${joinAnd(unstaged.map(s => s.label))} ${unstaged.length > 1 ? 'are' : 'is'} in it as well: ${rest && !slot.micro && namesOnlyCast(rest, planTokens) ? withLabels(rest, planTokens).replace(/[.\s]+$/, '') : `${unstaged.length > 1 ? 'each takes' : 'takes'} part in what happens in the shot in their own way, busy with something of their own`}.`
                    : ''
                const viewClause = shot.plan?.view ? ` Camera position: ${withLabels(shot.plan.view, planTokens)}.` : ''
                const holdClause = shot.plan?.hold
                    ? ' The framing stays the same from the first frame to the last: the same size of the faces, everyone keeps their distance to the camera, and the camera stays locked in place.'
                    : ''
                // A close-up of one person says that nobody else is in it: the model fills the empty background of a close-up with people -
                // a stranger, or the same person again (epa-streikt-261104, slot-003). Only what the planner classed as close, never a wide shot,
                // where the others of the scene may stand behind; a group character's companions are in the frame by design
                const alone = shot.focus.length === 1 && !shot.focus[0]!.companions.length && (shot.plan?.size === 'close' || shot.plan?.size === 'extreme')
                const behind = locationAnchor
                    ? alone
                        ? ` Behind ${shot.focus[0]!.label}, out of focus: ${locationAnchor}; no other person is in the frame.`
                        : ` Behind them: ${locationAnchor}.`
                    : alone
                      ? ' No other person is in the frame.'
                      : ''
                // config.propPictures: the prop of everybody in the frame is the one of its picture - drawn from the words alone, it came out
                // another guitar, another kit in every clip (#944)
                // the same object in every frame: Kael's picture has a sword at his hip, and the guitar he lowered became it (tides-261115)
                const shownProps = shot.focus.flatMap(s => propSubjects.filter(p => p.label === s.propLabel))
                const propPictureClause = shownProps.length
                    ? ` In the shot: ${shownProps.map(p => `${p.label}, ${the(p.name)} of ${p.owner}, exactly as in ${p.picture}`).join('; ')} - ${shownProps.length > 1 ? 'each the same object' : 'the same object'} in every frame, never turned into anything else ${shownProps.length > 1 ? 'they carry' : `${shownProps[0]!.owner} carries`}.`
                    : ''
                const stageClause =
                    crowd && onStage.length
                        ? ` ${onStage.length > 1 ? (onStage.length === 2 ? 'Both are' : `All ${onStage.length} are`) : `${onStage[0]!.label} is`} on the stage, far from the camera and small in the picture; nobody of the band is among ${crowd.label} or near the camera.`
                        : ''
                const at = (s: (typeof shot.focus)[number]) => personInFrame(s, shot.focus.indexOf(s))
                // without an entry, a fixed place or a face to show, "in the frame" says nothing, and next to "is in it as well" it named
                // one person twice - the video model drew them twice (aus-draht-wird-haut, slot-023)
                const onlyInRest = (s: (typeof shot.focus)[number]) =>
                    unstaged.includes(s) && !s.companions.length && !shot.singers.includes(s) && !((s.stationary || s.isGroup) && placeSet?.spots[s.id])
                const framedList =
                    crowd && onStage.length
                        ? [
                              at(crowd),
                              `far beyond ${crowd.label}, small on the stage: ${onStage.map(at).join('; ')}`,
                              ...shot.focus.filter(s => s !== crowd && !onStage.includes(s)).map(at),
                          ].join('; ')
                        : shot.focus
                              .filter(s => !onlyInRest(s))
                              .map(at)
                              .join('; ')
                const inFrame = shot.focus.length
                    ? `${viewClause}${framedList ? ` In frame: ${framedList}.${restClause}` : restClause.replace(' in it as well:', ' in it:')}${stageClause}${behind}${propPictureClause}${holdClause}`
                    : `${viewClause}${holdClause}`

                if (performing) {
                    // only who is in the picture sings in it: a singer the plan left out is a voice off screen
                    const seen = (s: {id: string}) => shot.singers.some(o => o.id === s.id)
                    const continuingSingers = [...new Set(shot.continuing.flatMap(v => v.singers))].filter(seen)
                    const keepsSinging = continuingSingers.length
                        ? ` ${joinAnd(continuingSingers.map(voice))} ${continuingSingers.length > 1 ? 'keep' : 'keeps'} singing.`
                        : ''
                    // a singer whose first words come later in the shot: the time before them said in words - the model otherwise
                    // starts the lip-sync with the shot (schwarzer-flur slot-018: a quick flutter of the lips at its start). Only the
                    // lip-sync is held back, the face stays free to show the moment (a laugh, a shout)
                    const notYet = [...new Set(shot.starting.flatMap(v => v.singers))]
                        .filter(s => seen(s) && !continuingSingers.includes(s))
                        .map(s => ({s, from: Math.min(...shot.starting.filter(v => v.singers.includes(s)).map(v => v.heard))}))
                        .filter(({from}) => from - shot.at >= LATE_ONSET_SEC)
                        .map(
                            ({s, from}) =>
                                ` Until ${clipTime(from)}, ${voice(s)} does not sing yet: no lip-sync to ${vocalsTrack?.label ?? 'the vocals'} before then.`,
                        )
                        .join('')
                    // "From 00:02.300 to 00:03.700, <Subject 2> (S1) sings <d>[English] ...</d> while <the story moment>": the span, not
                    // just the onset - with only the onset the model placed the words anywhere after it
                    const lines = shot.starting
                        .map(
                            (v, n) =>
                                ` From ${clipTime(v.heard)} to ${clipTime(Math.min(v.end, duration))}, ${sings(v, shot.singers)}${n === 0 ? ` while ${continueWith(moment)}` : '.'}`,
                        )
                        .join('')
                    // a long held note: the mouth flaps open and shut on it unless told to hold one shape
                    const shotEnd = cuts[j + 1] ?? duration
                    const held = [...shot.continuing, ...shot.starting]
                        .map(v => ({...v, singers: v.singers.filter(seen)}))
                        .filter(v => v.singers.length)
                        .flatMap(v =>
                            v.words
                                .filter(w => w.end - w.start >= HELD_NOTE_SEC && w.start < shotEnd && w.end > shot.at)
                                .map(
                                    w =>
                                        ` From ${clipTime(Math.max(w.start, shot.at))} to ${clipTime(Math.min(w.end, shotEnd))}, ${joinAnd(v.singers.map(voice))} ${v.singers.length > 1 ? 'hold' : 'holds'} the long note of "${w.text.replace(/[^\p{L}\p{N}]+$/u, '')}": one open vowel shape held, the mouth staying open in it for the whole note, only the jaw and the throat moving slightly.`,
                                ),
                        )
                        .join('')
                    return `${opening}${fromFrame}${inFrame}${keepsSinging}${notYet}${lines || ` ${moment}`}${held}${silentClause}${othersClause}${propClause}`.trim()
                }
                // In performance mode the assigned vocals above are the only source of lyrics.
                const lines = singing ? [] : cueLines(j)
                const lyrics = lines.length
                    ? ` When <Audio 1> reaches the phrase <d>[${language}] ${lines.map(normalizeLyric).join(' ')}</d>, the movement lands on the beat of the music.`
                    : ''
                return `${opening}${fromFrame}${inFrame} ${moment}${lyrics}${silentClause}${propClause}`.trim()
            })
        }

        const shotTexts = buildShotTexts()

        function buildPromptText() {
            const appearsIn = (label: string) =>
                shots
                    .filter(s => s.subjects.includes(label))
                    .map(s => s.label)
                    .join(', ')
            const songPosition = `${formatTimestamp(slot.start)} to ${formatTimestamp(slot.end)} of the song`
            const seconds = String(Math.round(duration * 10) / 10)
            const stemName: Record<Exclude<Track['stem'], MixStem>, string> = {
                drums: 'drum',
                vocals: 'vocal',
                bass: 'bass',
                guitar: 'guitar',
                piano: 'piano',
                other: 'instrumental',
                song: 'full mix',
            }
            // a mixed track: who plays which of its stems, and in which span of the song
            const playersOf = (p: Part) => joinAnd(p.subjects.map(s => s.label))
            const partSpans = (parts: Part[]) =>
                parts.flatMap(p => {
                    const spans = instrumentSpans(p.stem)
                    return spans ? [`${playersOf(p)} ${spanText(spans)}`] : []
                })
            // the drummer's own spans, as for any other player - the drum track is there for the cuts in any case
            const drumSpans = (t: Track) => (t.subjects.length ? instrumentSpans('drums') : undefined)
            // beat.summary is written once for the whole scene and often describes how it opens (a character
            // arriving, emerging, appearing) - correct for the first clip of the scene, but repeating it verbatim
            // in later clips of the same scene tells the model everyone re-enters/re-appears each time, which
            // reads as the subjects vanishing and popping back in mid-scene. Only the opening clip gets it as-is.
            // a piece of a fight clip tells what ITS shot does: the beat's summary names everybody ("seven hammers against a
            // dozen orcs"), and the video model fills the people it has no picture for with copies of the ones it has
            // a clip nobody sings in does not open on a beat summary that has someone sing (#755): the intro of a verse beat got
            // "sings while walking forward", and the model turned the walker seen from behind to the lens - its first shot says it instead
            const silentOpening = opensScene && !vocals.length && castSubjects.some(s => singing?.singers.includes(s.id))
            // compact (#824): the summary is the first shot's action - the beat's summary told the same in other words, and differed
            // a beat summary naming people the clip has no picture for is not its opening either: the first shot's action is
            const sceneClause =
                (slot.micro || silentOpening || input.clipPrompt === 'compact' || !namesOnlyCast(beat.summary, beatTokens)) && flatShotMoments?.[0]?.action
                    ? withLabels(flatShotMoments[0].action, planTokens)
                    : opensScene
                      ? withLabels(beat.summary, beatTokens)
                      : !startsFrom
                        ? `The scene goes on at the same time and place, after a cut: ${castSubjects.length ? `${joinAnd(castSubjects.map(s => s.label))} ${castSubjects.length > 1 ? 'are' : 'is'}` : 'everything is'} already present${locationSubject ? ` in ${locationSubject.label}` : ''} from the very first frame.`
                        : `The scene continues directly from the previous clip, at the same time and place: ${castSubjects.length ? `${joinAnd(castSubjects.map(s => s.label))} ${castSubjects.length > 1 ? 'are' : 'is'}` : 'everything is'} already present and mid-action${locationSubject ? ` in ${locationSubject.label}` : ''} from the very first frame.${lead ? ` Its first ${lead.toFixed(2)} seconds are the end of the previous clip, given as its frames: the picture, the people and their movement go on from them in one continuous take, and [Shot 1] continues from there.` : ''}${framePicture ? ` The video begins on ${framePicture} and goes on from it in one continuous take.` : pinnedFrame ? ' The video begins on the frame the previous clip ended on and goes on from it in one continuous take.' : ''}`
            // reference-to-video models default to fading/popping subjects in over the first second unless told
            // otherwise. beat.summary is free to describe a genuine entrance (a rider appears on the horizon, a
            // ghost materializes) when the story calls for it - but most opening clips just start a new beat/shot
            // in the same ongoing performance, with no entrance word in the summary, and still need telling that
            // frame 1 already shows everyone. Continuation clips (sceneClause above) already say this explicitly.
            // beat.entrance is the planner's own reading of the summary (a beat of an older project has none: everybody is there)
            // with the people of the shots only, "everyone from the very first frame" put the one of [Shot 2] into [Shot 1] as well
            const alreadyPresentNote =
                opensScene && beat.entrance !== true
                    ? shotIds && shots.length > 1
                        ? 'Each listed subject is already fully visible, in position and mid-action, from the first frame of the shots it appears in - unless a shot below explicitly describes it entering, arriving or emerging.'
                        : 'Every listed subject is already fully visible, in position and mid-action, starting from the very first frame - unless a shot below explicitly describes a subject entering, arriving or emerging.'
                    : undefined

            // beat.summary is free story text and often describes the whole scene as an ongoing performance
            // ("the musicians are already playing") for flavor - true only for whoever's stem is actually
            // active in this exact clip. Left uncorrected, that claim outweighs the per-shot idle notes below
            // (see shotTexts) since it comes first. Only opensScene gets beat.summary verbatim, so only there
            // does this correction apply - affirmative phrasing throughout, same as idlePropPoses above.
            const idleAtOpen = opensScene
                ? castSubjects
                      .filter(
                          s =>
                              s.propStem &&
                              s.prop &&
                              propActivity?.[s.propStem]?.length &&
                              !isActive({start: slot.start, end: slot.end}, propActivity[s.propStem]!),
                      )
                      .map(s => `${s.label} ${(idlePropPoses[s.propStem!] ?? idlePropPosesDefault)[0]!(s.prop!, s.hands)}`)
                : []
            const sceneClauseFull = sceneClause + (idleAtOpen.length ? ` ${joinAnd(idleAtOpen)}.` : '')

            // subject_definitions line per track: what it is and, for an instrument/vocal track, who it drives
            const trackDefinition = (t: Track) =>
                t.stem === 'drums'
                    ? (() => {
                          const spans = drumSpans(t)
                          return `${t.label} is the isolated drum layer of the ${slot.section} section (${songPosition})${t.subjects.length ? `, the performance reference for ${joinAnd(t.subjects.map(s => s.label))}'s drumming` : ''} - used to time the cuts and blocking to the beat${t.subjects.length ? ' as well' : ''}${spans ? `; ${joinAnd(t.subjects.map(s => s.label))} only actually play${t.subjects.length > 1 ? '' : 's'} ${spanText(spans)} of the song, ${stillText(spans)} the drums are held still` : ''}.`
                      })()
                    : t.stem === 'song'
                      ? `${t.label} is the ${slot.section} section (${songPosition}) of the song's full mix - used to time the cuts and blocking to the beat.`
                      : t.stem === 'vocals'
                        ? `${t.label} is the isolated lead vocal of the ${slot.section} section (${songPosition}), the voice-timbre reference for ${voices} - but ${voices} only actually sings from ${formatTimestamp(vocalsWindow!.start)} to ${formatTimestamp(vocalsWindow!.end)} of the song; outside that span within ${t.label}, keep lips closed and still.`
                        : t.parts
                          ? (() => {
                                const spans = partSpans(t.parts)
                                return `${t.label} is the ${joinAnd(t.parts.map(p => stemName[p.stem]))} layers of the ${slot.section} section (${songPosition}), mixed into one track: the performance reference for ${joinAnd(t.parts.map(p => `${playersOf(p)} (the ${stemName[p.stem]})`))}${spans.length ? ` - but each only actually plays within their own spans of the song: ${spans.join('; ')}; outside them, that one keeps the instrument still` : ''}.`
                            })()
                          : (() => {
                                const spans = instrumentSpans(t.stem as PropStem)
                                return `${t.label} is the isolated ${stemName[t.stem as PropStem]} layer of the ${slot.section} section (${songPosition}), the performance reference for ${joinAnd(t.subjects.map(s => s.label))}${spans ? ` - but ${joinAnd(t.subjects.map(s => s.label))} only actually play${t.subjects.length > 1 ? '' : 's'} ${spanText(spans)} of the song; ${stillText(spans)} within ${t.label}, keep the instrument still` : ''}.`
                            })()
            // retention_analysis line per track
            const trackRetention = (t: Track) =>
                t.stem === 'drums'
                    ? t.subjects.length
                        ? (() => {
                              const spans = drumSpans(t)
                              return `${t.label}: partially_copy - its rhythm and hits drive the drumming motion of ${joinAnd(t.subjects.map(s => s.label))}${spans ? `, confined to ${spanRanges(spans)}; ${stillText(spans)} ${joinAnd(t.subjects.map(s => s.label))} keeps the drums still` : ''}; it also grounds the cut and blocking timing for the whole scene.`
                          })()
                        : `${t.label}: weak_reference - only grounds the cut and blocking timing for the whole scene.`
                    : t.stem === 'song'
                      ? `${t.label}: weak_reference - only grounds the cut and blocking timing for the whole scene.`
                      : t.stem === 'vocals'
                        ? `${t.label}: partially_copy - its timbre and phrasing drive the lip movements of ${voices}, confined to ${formatTimestamp(vocalsWindow!.start)}-${formatTimestamp(vocalsWindow!.end)}; elsewhere in the clip ${voices} keeps lips closed and still.`
                        : t.parts
                          ? `${t.label}: partially_copy - ${t.parts.map(p => `its ${stemName[p.stem]} drives the instrument motion of ${playersOf(p)}`).join(', ')}${partSpans(t.parts).length ? ', each confined to their own span' : ''}.`
                          : (() => {
                                const spans = instrumentSpans(t.stem as PropStem)
                                return `${t.label}: partially_copy - its timbre and playing pattern drive the instrument motion of ${joinAnd(t.subjects.map(s => s.label))}${spans ? `, confined to ${spanRanges(spans)}; ${stillText(spans)} ${joinAnd(t.subjects.map(s => s.label))} keeps the instrument still` : ''}.`
                            })()

            return [
                'subject_definitions:',
                ...subjects.map(s =>
                    s.kind === 'location'
                        ? `${s.label} is ${the(s.name)} environment in ${s.picture}: ${s.description}`.trim()
                        : s.kind === 'prop'
                          ? `${s.label} is ${the(s.name)} of ${s.owner}, the object in ${s.picture}, at the real size such an object has next to ${s.owner}: ${s.description}`.trim()
                          : s.companionOf
                            ? `${s.label} is another one of ${s.name} (the group ${s.companionOf}), the individual in ${s.picture}, clearly a different person from the others of the group; keep facial identity, build, hair, costume and colors from the picture, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                            : s.isGroup && s.companions.length
                              ? `${s.label} is ${s.name}, a group of ${s.count} different individuals (${s.label} is the one in ${s.picture}, ${joinAnd(s.companions.map(c => `${c} the one in ${c.replace('Subject', 'Picture')}`))}${s.count! > s.companions.length + 1 ? `; each of the others looks clearly different from these and from each other - another face, hair, build and clothing${s.others.length ? `; among the others are ${joinAnd(s.others)}` : ''}` : ''}; there are ${s.count} of them in all, never more); keep their build, skin, face, costume and colors from the pictures, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                              : // role ("plays warped rusted guitar behind the vocalist") describes behavior, not
                                // appearance - a subject definition that says a character "plays" something reads as a
                                // standing trait to the video model, and it keeps them miming that action even in shots
                                // that explicitly stage them as idle. Only look/identity belongs here; role stays out.
                                s.isGroup
                                ? // several individuals, not one: a group is never described as a single person
                                  `${s.label} is ${s.name}, a group of ${s.count && s.count > 1 ? `${s.count}` : 'several'}${s.alike ? '' : ' different individuals'} (${s.alike ? `every one of them looks like the one in ${s.picture}` : `${s.picture} shows one of them; each of the others looks clearly different from it and from each other - another face, hair, build and clothing - and they share only the general style of the group${s.others.length ? `; among the others are ${joinAnd(s.others)}` : ''}`}${s.count && s.count > 1 ? `; there are ${s.count} of them in all, never more` : ''}); ${s.alike ? 'keep their build, skin, face, costume and colors from the picture' : 'keep the style and colors of their clothing from the picture, each with a face, hair and build of their own'}, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                                : `${s.label} is ${s.name}, the character in ${s.picture}; keep facial identity, build, hair, costume and colors from the picture, but let facial expression follow the action and emotion described in this shot: ${s.description}${s.kind === 'character' && s.stationary ? ` In the video ${s.label} is only ever at the ${s.stationary}, where it stands, to ${s.propStem ? 'play' : 'use'} it - one person, never also a standing figure like the one in ${s.picture}.` : ''}`.trim(),
                ),
                ...(framePicture
                    ? [
                          `${framePicture} is the first frame of [Shot 1], the last frame of the previous clip, showing the scene at the moment that clip ends: ${joinAnd([locationSubject, ...castSubjects].filter(s => s !== undefined).map(s => s.label))}.`,
                      ]
                    : []),
                ...tracks.map(trackDefinition),
                '',
                'summary:',
                `[reference generation${framePicture ? ' + keyframe completion' : ''} + audio reuse${performing ? ' + audio reference' : ''}] The target video is ${seconds.startsWith('8') || seconds.startsWith('11') ? 'an' : 'a'} ${seconds}-second music-video clip${locationSubject ? ` set in ${locationSubject.label}` : ''}${castSubjects.length ? ` with ${joinAnd(castSubjects.map(s => s.label))}` : ''}: ${sceneClauseFull}${vocalsTrack ? ` ${voices} ${singerSubjects.length > 1 ? 'sing' : 'sings'} the lyrics on screen, lip-synced to the vocals of ${vocalsTrack.label}.` : ''} It is cut in ${shots.length} shot${shots.length > 1 ? 's' : ''} on the downbeats of ${anchorTrack ? anchorTrack.label : 'the music'}.`,
                '',
                'retention_analysis:',
                ...subjects.map(
                    s =>
                        `${s.label} (appears in ${appearsIn(s.label)}): fully_preserved - ${
                            s.kind === 'location'
                                ? `the layout, materials, colors and lighting of ${the(s.name)} are retained.`
                                : s.kind === 'prop'
                                  ? `the shape, size, colors and material of ${the(s.name)} are retained; the plain grey backdrop of its picture is discarded - it is only where the shots put it, with ${s.owner}.`
                                  : `the facial identity, build, hair and costume of ${s.name} are retained; the plain grey studio backdrop and the sheet layout of its picture are discarded${s.stationary ? `, and so is its standing pose - ${s.name} is only at the ${s.stationary}` : ''}, but expression is free to follow the shot's action.`
                        }`,
                ),
                ...(framePicture
                    ? [
                          `${framePicture} ([Shot 1] first frame): fully_preserved - the composition, camera position, lighting and the positions of everyone in it are kept at the start; the action then goes on from it.`,
                      ]
                    : []),
                // the guide: no (Sx) in retention_analysis
                ...tracks.map(trackRetention),
                '',
                'detailed_description:',
                styleOpening(lookBrief),
                ...(locationSubject
                    ? [
                          `The place stays as it is in ${locationSubject.label}: its features and props keep their place and shape, unless the action below changes them.`,
                      ]
                    : []),
                // a reference picture is identity only - without this a shot can come out as the pictures lined up on their own grey backdrop
                ...(locationSubject && castSubjects.length
                    ? [
                          `The whole picture is ${locationSubject.label}: every figure stands inside it, at the positions described below, surrounded by the place itself.`,
                      ]
                    : []),
                // not in a piece of a fight clip: the layout is the whole beat's and names everybody, pictures or not.
                // It is where everyone is when the beat begins - said as a floor plan, not a shot: read as one, the model opened the clip
                // on it, a wide shot of the singer walking down the corridor before [Shot 1] at the window (#740). A later clip of the beat
                // gets the place's floor plan without people: by then they are where its shots put them.
                // A staging that names people without a picture in this clip gives way to the place's floor plan without people, or to nothing
                ...(staging && !slot.micro
                    ? namesOnlyCast(staging, planTokens)
                        ? [layoutLine(opensScene, withLabels(staging, planTokens), placeLayout)]
                        : placeLayout
                          ? [layoutLine(false, '', placeLayout)]
                          : []
                    : []),
                // the fixed spots of this clip's people in the place (#1119): where the drum kit stands, where the audience watches from -
                // with the kit drawn as a picture of its own and no spot for it in the place, every clip put it and the crowd elsewhere
                ...(() => {
                    const spotted = castSubjects.filter(s => (s.stationary || s.isGroup) && placeSet?.spots[s.id])
                    if (!spotted.length) return []
                    const said = spotted.map(
                        s =>
                            `${s.label}, ${s.name}${s.stationary ? `, at the ${s.stationary}, ${playedFrom}` : ''}: ${placeSet!.spots[s.id]!.replace(/[.\s]+$/, '')}`,
                    )
                    return [`Fixed places in ${locationSubject?.label ?? 'the place'}, the same in every shot: ${said.join('; ')}.`]
                })(),
                ...(alreadyPresentNote ? [alreadyPresentNote] : []),
                // a fact that names somebody without a picture in this clip is left out
                ...(state.length
                    ? [
                          `Continuity from earlier scenes: ${state
                              .filter(f => namesOnlyCast(f, beatTokens))
                              .map(f => withLabels(f, beatTokens))
                              .join('; ')}.`,
                      ]
                    : []
                ).filter(line => !line.endsWith(': .')),
                ...shotTexts,
                '',
                'overall_soundscape:',
                `Low ambience of ${the(location?.name ?? 'scene')} sits under the music; footsteps, cloth and prop sounds follow the on-screen action.`,
                '',
                // no single track is "the complete audience-only score" any more - each <Audio N> is just one
                // isolated stem, not a mix. Nothing meaningful to say here.
                'non_diegetic_music:',
                'N/A',
            ].join('\n')
        }

        const prompt = buildPromptText()

        return {
            id: slot.id,
            index: slot.index,
            start: slot.start,
            end: slot.end,
            duration,
            frameStart: frameAt(slot.start),
            frames: frameAt(slot.end) - frameAt(slot.start),
            section: slot.section,
            beatId: beat.id,
            ...(startsFrom ? {startsFrom} : {}),
            ...(dropped.length ? {dropped} : {}),
            ...(droppedProps.length ? {droppedProps} : {}),
            shots: shots.map(({focus, singers, moment, starting, continuing, ...shot}) => shot),
            ...(performing
                ? {
                      vocals: vocals.map(v => ({
                          at: v.start,
                          end: v.end,
                          line: v.line,
                          text: v.text,
                          singers: v.singers.map(s => ({id: s.id, subject: s.label, speaker: speakerOf(s.id)})),
                      })),
                  }
                : {}),
            assets: {
                // pictureId was resolved once in buildSubjects, together with the description bound to it - see the
                // comment there for why they have to be resolved as one pair, not separately
                pictures: [
                    ...subjects.map(s => ({
                        label: s.picture,
                        file:
                            s.kind === 'location' && locationView !== undefined && locationView >= 0
                                ? locationViewAsset(s.pictureId, locationView)
                                : pictureAsset(s.kind, s.pictureId),
                        subject: s.label,
                        kind: s.kind,
                        id: s.id,
                        name: s.name,
                        description: s.description,
                    })),
                    ...(startsFrom
                        ? [
                              {
                                  label: `<Picture ${subjects.length + 1}>`,
                                  file: boundaryFrameAsset(startsFrom, 'lf'),
                                  subject: '',
                                  kind: 'frame' as const,
                                  id: startsFrom,
                                  name: `last frame of ${startsFrom}`,
                                  description: '',
                              },
                          ]
                        : []),
                ],
                // one whole-clip-length file per track, cut from that stem alone - see the Track comment above
                audio: tracks.map(t => ({
                    label: t.label,
                    file: trackAsset(slot.id, t.stem),
                    songStart: slot.start,
                    songEnd: slot.end,
                    stem: t.stem,
                    ...(t.parts ? {mix: t.parts.map(p => p.stem)} : {}),
                })),
            },
            prompt,
        }
    }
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

/** The layout sentence of a clip (see buildClip): the beat's staging where it opens, else the place's own floor plan. */
export function layoutLine(opensScene: boolean, staging: string, placeLayout: string | undefined) {
    if (opensScene) return `Layout of the place when the scene begins - a floor plan, not a shot of its own; the clip opens on [Shot 1]: ${staging}`
    if (placeLayout) return `Layout of the place - a floor plan, not a shot of its own: ${placeLayout}`
    return `Layout of the place as the scene began - a floor plan, not a shot of its own; everyone is now where the shots below put them: ${staging}`
}

// "The smiths raise ..." reads on after "while" as "the smiths raise ..." - names and labels keep their case
function continueWith(moment: string) {
    return moment.replace(/^(The|A|An|They|He|She|His|Her|Their|It|Its)\b/, word => word.toLowerCase())
}

// the guide wants one or two style sentences before [Shot 1]
export function styleOpening(lookBrief: string) {
    // only the first sentence: the second describes the world of every location - the video model draws the kitchen into the attic
    return splitSentences(lookBrief).slice(0, 1).join(' ')
}

// a full stop that ends an abbreviation, not a sentence
const ABBREVIATION_END = /\b(?:e\.g|i\.e|vs|approx|cf|Mr|Mrs|Ms|Dr|St)\.$/
export function splitSentences(text: string) {
    const sentences: string[] = []
    for (const piece of text.split(/(?<=[.!?])\s+/).map(s => s.trim())) {
        if (!piece) continue
        const last = sentences.length - 1
        if (last >= 0 && ABBREVIATION_END.test(sentences[last]!)) sentences[last] += ' ' + piece
        else sentences.push(piece)
    }
    return sentences
}

// items k of n: spreads a list evenly, repeating the nearest item if there are fewer items than parts
function spread<T>(items: T[], k: number, n: number): T[] {
    if (items.length === 0) return []
    const from = Math.floor((k * items.length) / n)
    const to = Math.floor(((k + 1) * items.length) / n)
    return to > from ? items.slice(from, to) : [items[Math.min(from, items.length - 1)]!]
}

// Basic punctuation; a continuation fragment keeps its open hyphen instead of a full stop.
export function normalizeLyric(line: string) {
    const clean = line
        .replace(/\.{2,}|…/g, '.')
        .replace(/[~*]+/g, '')
        .replace(/([!?.,])\1+/g, '$1')
        .trim()
        .replace(/[,;:]+$/, '')
    return /[.?!-]$/.test(clean) ? clean : `${clean}.`
}

/**
 * A name with its article, once: the cast step names a place "the empty rooms" as readily as "Blackwood Forest", and "the " in front
 * of the first made every clip say "the the empty rooms" (#821). A name that brings an article keeps its own.
 */
export const the = (name: string) => (/^(the|a|an)\s/i.test(name) ? name : `the ${name}`)
export const joinAnd = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''))
