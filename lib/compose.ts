import type {MixStem} from './compose-assets.ts'
import {soloOf} from './rests.ts'
import {ClipBuilder} from './compose-clip.ts'
import {legacyNames, splitSentences, spread} from './compose-text.ts'
import {activeSpans, avoidWords, isActive} from './compose-timing.ts'
import type {ProjectConfig} from './config.ts'
import {CONTEXT_SETTLE, round} from './frames.ts'
import {howStemPlays, leadOf} from './instrument-parts.ts'
import type {Assignment, BeatShots, Character, Location, LyricsTiming, MusicMap, PropActivity, PropStem, Singing, Slot, StoryBeat} from './project.ts'
import {factText, type LocationSet} from './project.ts'
import type {Prop} from './props.ts'
import {readTokens} from './refs.ts'
import {bandBreaks, barCuts, breakChanges, mergeShots, shotCuts} from './shot-cuts.ts'
import {asBeatShots, type ShotHow, type ShotProps} from './shot-plan.ts'
import {splitBySinger} from './singing-parts.ts'

export {boundaryFrameAsset, groupMemberId, mixStem, pictureAsset} from './compose-assets.ts'
export {HELD_NOTE_SEC, LATE_ONSET_SEC, positions} from './compose-shots.ts'
export {joinAnd, layoutLine, normalizeLyric, splitSentences, styleOpening, the} from './compose-text.ts'
export {activeSpans, avoidWords} from './compose-timing.ts'

// Cap on how many distinct member images a group character gets, how ever many are visible at once in a beat -
// each one is a full extra image (and, with sequence sheets on, a full extra reference video) to generate.
const MAX_GROUP_MEMBERS = 5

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

export {CONTEXT_SETTLE}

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
    // the parts of the song the band plays on screen in (step bandParts, #1414) - their band shots are short (#1429)
    bandParts?: Record<string, boolean>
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
    // config.strikingHand and the user's choice per shot id (shot-choices.json, #1411)
    strikingHand?: 'hidden' | 'shown'
    shotChoices?: Record<string, {strikingHand?: 'hidden' | 'shown'}>
    // config.propPictures: the prop of each character who has one, with a picture of its own (step props, lib/props.ts) - by character id
    props?: Record<string, Prop>
}

// Whether the clips of the beat go on from each other's last frame without a cut (config.continuity)
export const isContinuous = (beat: StoryBeat, mode: ProjectConfig['continuity'] = 'auto') => mode === 'always' || (mode === 'auto' && beat.continuous === true)

// the most facts a clip's "Continuity from earlier scenes" lists
const MAX_CONTINUITY_FACTS = 6

// a quoted fact matched to the one it quotes: case, spaces and the closing stop do not count - the words do
const sameFact = (fact: string) =>
    fact
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/^[\s"']+|[\s"'.]+$/g, '')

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
type CutsInput = Pick<Input, 'slots' | 'mapping' | 'beats' | 'characters' | 'music' | 'propActivity' | 'shotMoments'> & {
    unmerged?: boolean
    // the parts of the song the band plays on screen in (#1414): their band shots are short (#1429)
    bandParts?: Record<string, boolean>
}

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

// a band shot runs about this long at most (#1429): one musical event, then a cut - a band in one shot over 9 s looked untimed
const BAND_SHOT_SEC = 4

function cutsOfClips({slots, mapping, beats, characters, music, propActivity, shotMoments, unmerged, bandParts}: CutsInput) {
    const beatById = new Map(beats.map(b => [b.id, b]))
    const out = new Map<string, number[]>()
    const fixed = new Map<string, number[]>()
    for (const {beat, scene} of scenesOf(slots, mapping, beatById)) {
        const stems = [...new Set(characters.filter(c => beat.characterIds.includes(c.id) && c.propStem).map(c => c.propStem!))]
        const breaks = bandBreaks(
            stems.map(stem => propActivity?.[stem] ?? []).filter(r => r.length),
            music.durationSec,
        )
        // a clip in a part of the song with the band on screen, of a beat with players in it
        const band = (slot: Slot) => stems.length > 0 && bandParts?.[slot.section] === true
        const count = (slot: Slot, k: number) =>
            Math.max(shotCountFor(slot, beat, k === 0), band(slot) && !slot.micro ? Math.min(slot.bars, Math.ceil((slot.end - slot.start) / BAND_SHOT_SEC)) : 0)
        const onBars = scene.map((slot, k) => barCuts(slot, count(slot, k), music.downbeats))
        // a piece of a fight clip is one shot
        const cutAt = scene.map((slot, k) => (slot.micro ? onBars[k]! : shotCuts(slot, count(slot, k), music.downbeats, breaks)))
        // no more shots than the beat has moments (#1290): the cuts that would repeat one are merged into longer shots - not for the
        // band, whose shots are each one event of the music, not a moment of the story
        const withBreaks =
            beat.moments?.length && !scene.some(band)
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
function shotWindowsPerBeat(input: CutsInput & Partial<Pick<Input, 'singing'>>): Record<string, {start: number; end: number; section: string}[]> {
    const {cuts: planned, fixed} = cutsOfClips(input)
    const cuts = new Map(
        input.slots.map(slot => {
            const at = planned.get(slot.id)!
            if (!input.singing || !slot.vocals?.length) return [slot.id, at] as const
            const words = slot.vocals.flatMap(v => v.words)
            return [slot.id, avoidWords(at, words, 120 / input.music.bpm, slot.end - slot.start, fixed.get(slot.id))] as const
        }),
    )
    const windows: Record<string, {start: number; end: number; section: string}[]> = {}
    input.slots.forEach((slot, i) => {
        const beatId = input.mapping[i]!.beatId
        const at = cuts.get(slot.id)!
        ;(windows[beatId] ??= []).push(
            ...at.map((t, j) => ({start: round(slot.start + t), end: round(slot.start + (at[j + 1] ?? slot.end - slot.start)), section: slot.section})),
        )
    })
    return windows
}

// a shot in which a stem is this far below its own playing level hears it only quietly, under the others (lib/instrument-parts.ts)
const QUIET_DB = -15
// Per beat, for every on-screen character whose prop is a musical instrument the song's stems were analyzed for:
// one active/inactive flag per shot of that beat, in shot order - grounding for step 9b so it only writes a
// character actively playing/using their prop when that instrument is actually audible at that point in the song.
// `heardPerShot`: when in a shot it is heard, in seconds of the shot, where that is not (nearly) the whole of it - the planner
// writes the playing for those times only, and the stopping and coming back in (#968).
// Characters without a stem-bound prop (a non-instrument prop, or no prop at all) never appear here.
/** A stem as the shots read it: its frame power and its own playing level (stemLoudDb). */
export type StemPower = {power: number[]; hopSec: number; loudDb: number}

export function propActivityPerBeat(
    input: CutsInput & Partial<Pick<Input, 'singing'>> & {bandParts?: Record<string, boolean>; solos?: PropActivity},
    activity: PropActivity,
    stems?: Record<string, StemPower>,
): Record<string, ShotProps> {
    const {beats, characters} = input
    const windows = shotWindowsPerBeat(input)
    const propped = characters.filter((c): c is Character & {prop: string; propStem: PropStem} => Boolean(c.prop && c.propStem && activity[c.propStem]?.length))
    const playerStems = new Set<string>(propped.map(c => c.propStem))
    const result: Record<string, ShotProps> = {}
    for (const beat of beats) {
        const beatWindows = windows[beat.id] ?? []
        // a band video (#1414): the band plays on screen in the parts of the song it performs in, the story goes on in the others -
        // the user's choice for the beat over it (beat-choices.json)
        const shown = beatWindows.map(w => (beat.performance !== undefined ? beat.performance : input.bandParts?.[w.section] !== false))
        const onScreen = shown.some(Boolean) ? propped.filter(c => beat.characterIds.includes(c.id)) : []
        if (!onScreen.length) continue
        result[beat.id] = onScreen.map(c => {
            const stem = stems?.[c.propStem]
            const own = (w: {start: number; end: number}) => (stem ? howStemPlays(stem.power, stem.hopSec, stem.loudDb, w.start, w.end) : undefined)
            // the stem itself has the last word: still in the shot is not heard, whatever the bar average of the activity says
            const activePerShot = beatWindows.map((w, j) => shown[j]! && isActive(w, activity[c.propStem]!) && own(w)?.articulation !== 'still')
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
                          // a solo set by hand (#1256) has the last word: a guitar loud all along never stands out of the mix
                          const leads = (soloOf(input.solos, w) ?? leadOf(rel)) === c.propStem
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
    const {slots, mapping, beats, characters, shotMoments} = input
    // a group numbered in one beat has that number where another says none - its shots can show it there too (the planner put the
    // chefs at a table their beat did not list, and they came out as a row of ten of one picture, gefangen-261210)
    const numbered: Record<string, number> = {}
    for (const b of beats) for (const [id, n] of Object.entries(b.groupSize ?? {})) numbered[id] = Math.max(numbered[id] ?? 0, n)
    const beatById = new Map(beats.map(b => [b.id, {...b, groupSize: {...numbered, ...b.groupSize}}]))
    // Who a text is about: the beats and the shot plans write every character as {Name} (lib/refs.ts) and are read by their
    // tokens. Beats and plans from before the tokens (no "tokens" mark) name characters in plain words - only for those the
    // names are still looked for in the text, until the project plans them again (--redo=beats)
    const beatTokens = beats.length > 0 && beats.every(b => b.tokens === true)
    const idsIn = (text: string, tokens: boolean) =>
        tokens ? readTokens(text, characters).ids : characters.filter(c => new RegExp(legacyNames(c).source, 'i').test(text)).map(c => c.id)
    // >1 only for a group character (Character.isGroup) - which member image a given clip's subject resolves to
    const memberCounts = computeMemberCounts(beats, characters)
    const requests: ClipRequest[] = []
    // continuity facts in story order, with the beat and place they came from - see continuityFor
    // place: whether the fact is one of the place (undefined: a beat from before the facts said so), ids: whom it names
    let stateSoFar: {fact: string; beatId: string; locationId: string; place?: boolean; ids: string[]; about?: string}[] = []
    // where every clip is cut - the planner's shots were counted from the same cuts
    const {cuts: cutsOf, fixed: fixedCuts} = cutsOfClips(input)
    const builder = new ClipBuilder({input, beatTokens, idsIn, memberCounts, cutsOf, fixedCuts})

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
            const first = shotCursor
            const flatSlice = flat
                ?.slice(shotCursor, shotCursor + shotCount)
                .map((s, n) => ({...s, strikingHand: input.shotChoices?.[`${beat.id}:shot${first + n + 1}`]?.strikingHand ?? input.strikingHand ?? 'hidden'}))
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
                builder.build({
                    slot,
                    beat,
                    moments: spread(moments, k, scene.length),
                    flatShotMoments: flatSlice,
                    state: continuityFor(beat, shown),
                    opensScene,
                    startsFrom,
                    staging: staged?.staging,
                    locationView: view,
                    planTokens: staged?.tokens === true,
                }),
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
    function instrumentFact(s: {about?: string; ids: string[]}) {
        const about = s.about?.toLowerCase()
        return (
            about !== undefined &&
            characters.some(c => c.propStem && c.prop && s.ids.includes(c.id) && about.includes(c.prop.replace(/^(a|an|the)\s+/i, '').toLowerCase()))
        )
    }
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
                    // the instrument of a player is the song's to show in every shot, never an earlier scene's: "{Vane}'s bass
                    // rests against the bench" drew a second bass beside the one he played (#1421)
                    .filter(s => !instrumentFact(s))
                    .map(s => s.fact),
            ),
        ].slice(-MAX_CONTINUITY_FACTS)
    }
}
