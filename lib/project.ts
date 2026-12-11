import {existsSync} from 'node:fs'
import {partialOf, replaceWithPartial} from './json-file.ts'
import {join} from 'node:path'
import {log, styles} from './log.ts'
import {withStep} from './timings.ts'
import {dropPartials, keepEach, keepFound, type Partials} from './partials.ts'
import {runEvent, stepTitle} from './run-events.ts'
import type {Prop} from './props.ts'
import type {CastingCopies} from './casting.ts'

// prop: a distinctive physical object the character carries/uses throughout the story (weapon, tool, instrument, ...)
// propStem: only set when the prop is a musical instrument audible in the song - which stem its sound belongs to,
// so its on-screen use can be grounded in real audio activity instead of playing continuously in every shot.
// "guitar"/"piano" come from a separate htdemucs_6s pass (lib/music.ts separateInstrumentStems) - htdemucs_ft's
// main 4-stem separation (cleanest for vocals) folds both into "other", too coarse to time a guitar's own entry
export type PropStem = 'drums' | 'bass' | 'other' | 'guitar' | 'piano'
// isGroup: a collective cast entry acting as one individual member of the group (e.g. "Orcs", "Miners") rather
// than a single person - see computeMemberCounts in lib/compose.ts for how this turns into several distinct
// reference images so every member on screen doesn't look identical throughout the video.
// alike: the members of the group look alike - a species, a pack of one kind of creature, a unit in the same uniform -
// so the group has one look and no member variants (a group of recognizably different individuals has them)
// propCarried false: the prop stands in a place (propPlace, a location id) and is used there - the character picture shows only
// what is held of it (propInHand, e.g. drumsticks), the place shows the object itself. Unset: the prop is carried
// hands: what the character holds and plays things with, when it is not hands ("paws", "tentacles") - see handsOf
// playingForm: how they play their instrument when it is heard through a shot - one calm, steady form, written once for the
// character; without it the form of their stem (calmPlayingForms in lib/compose-shots.ts)
export type Character = {
    id: string
    name: string
    role: string
    prop?: string
    propStem?: PropStem
    propCarried?: false
    propInHand?: string
    propPlace?: string
    isGroup?: boolean
    alike?: boolean
    hands?: string
    playingForm?: string
}
/** What a character holds and plays things with, as a plural noun: "hands" unless the cast says otherwise (a creature, a donut). */
export const handsOf = (c: {hands?: string}) => c.hands?.trim() || 'hands'
export type Location = {id: string; name: string}
/**
 * The fixed floor plan of a place (step locationLayouts) and, per view of its sheet (LOCATION_VIEWS), what that view shows.
 * `set`: where a band plays in it, and the fixed spot of everybody who has one there - a player of an instrument that stands
 * in the place (a drum kit), and a crowd watching (#1119) - by character id. A place drawn without its standing instrument
 * (propPictures) has no spot for it in the picture: without one in words, every beat put the kit and the audience elsewhere.
 */
export type LocationSet = {stage: string; spots: Record<string, string>}
/**
 * The set of a place, where there is a band at all: somebody of the cast has an instrument of the song (propStem). Without one
 * a singer and a crowd are no concert - gefangen-261210: courtiers "facing the band", the empress "small on the stage" far
 * behind them, a stage on the dining table. A project planned with such a set is composed without it.
 */
export const bandSet = (characters: {propStem?: string}[], set: LocationSet | undefined) => (characters.some(c => c.propStem) ? set : undefined)
export type LocationLayout = {layout: string; views: string[]; set?: LocationSet}

/**
 * A continuity fact of a beat: of the place it happened in, or of the characters its {Name} tokens name. `ends` quotes the facts
 * of earlier beats it undoes (the gate shut again after "broken open", the armor back after "turned white"): without it a later
 * clip got both and drew either. An empty `fact` only ends earlier ones. `about` names the one thing the fact describes, the same
 * words for the same thing: a later fact about it replaces the earlier one even when "ends" forgot it - tides-261115 had "the
 * halves are converging" from beat 6 in the last clip, after the stage had turned white and back again.
 */
export type Fact = {fact: string; place: boolean; ends?: string[]; about?: string}
/**
 * What the beats planner says a fact is about. Only a fact of the place and one on a character go on to later clips; the others
 * are asked for so the planner has somewhere to put them: told only "never where they are, never how they hold the instrument",
 * it still wrote "{Kael} holds his guitar at his side, not playing", and every later clip of Kael stopped his guitar.
 */
export const FACT_KINDS = ['place', 'on them', 'where', 'doing', 'sound'] as const
export const KEPT_FACT_KINDS: readonly string[] = ['place', 'on them']
export const factText = (fact: string | Fact) => (typeof fact === 'string' ? fact : fact.fact)

// A story beat has no timing - it is stretched onto the music later
export type StoryBeat = {
    id: string
    order: number
    summary: string
    moments: string[] // what visibly happens, in order - spread over the beat's clips and shots
    locationId: string
    characterIds: string[]
    intensity: number // 0-1, matched against the music energy
    weight: number // relative screen time
    kind: 'establish' | 'build' | 'hit' | 'release'
    lyricAnchor?: string // old projects only - beats follow the song's time, not its sections
    // continuity facts that are true after this beat - a beat planned with tokens says of each whether it is a fact of the
    // place (it stays there) or of the characters it names ({Name}, they carry it wherever they go); older beats have strings
    stateAfter: (string | Fact)[]
    // the beat is one unbroken take: each of its clips goes on from the last frame of the one before, with no cut between
    // them (config.continuity). Without it - the default - every clip of the beat is its own cut
    continuous?: boolean
    // for a group character (Character.isGroup) in characterIds: how many distinct individuals of that group are
    // visible together on screen during this beat - drives how many member variant images are worth generating
    groupSize?: Record<string, number>
    // the summary has somebody arrive, appear or emerge during the beat - the beat's own opening clip is then not "everybody
    // is already there". Read from the planner's answer, never from the words of the summary (see compose.ts)
    entrance?: boolean
    // the texts name every character as {Name} (lib/refs.ts); a beat from before that has plain names
    tokens?: boolean
    // never planned, only the user's choice (beat-choices.json, #1414): false - nobody plays on screen in the beat, true - the band
    // plays wherever heard; missing - as the part of the song of each shot says (Project.bandParts)
    performance?: boolean
}

// One shot as the planner staged it (step 11b): the action, who is in the picture and where/how each of them is. Names are
// resolved to character ids when the plan is read (lib/shot-plan.ts). Everything but the action is optional - a plan from
// before this existed has only actions.
export type ShotPlan = {
    action: string
    framing?: string
    camera?: string
    view?: string // where the camera stands and what it looks toward, in terms of the staging
    hold?: boolean // nobody moves and the camera does not: same framing from the first frame to the last
    size?: 'wide' | 'medium' | 'close' | 'extreme' // the shot size as the planner classed it (framing stays its own words)
    risky?: boolean // the planner could only write the action with a blank face or a stand-in object: it is rewritten once
    characters?: string[] // ids of everyone visible in the shot
    // plays: what the hands do on the instrument in this shot, as the planner wrote it in "playing:" (a plan from before has only playing: true)
    // faceHidden: the planner's "face: hidden" - seen from behind, or the face out of the frame (#822); a plan from before says nothing
    people?: Record<string, {state?: string; frame?: string; motion?: string; singing?: boolean; playing?: boolean; plays?: string; faceHidden?: boolean}>
    rest?: string // what everyone in the shot who has no entry of their own does at the same time, each in their own way
    hands?: string // id of the player the shot is about: their hands on the instrument, both hands and the instrument in the frame, the face out of it
    // never stored by the planner: config.strikingHand or the shot's own choice (shot-choices.json), laid on at compose time (#1411)
    strikingHand?: 'hidden' | 'shown'
}
// A beat's shots: the fixed layout of the place, where everybody is when the beat is over (the next beat starts from it)
// tokens: the texts name every character as {Name} (lib/refs.ts); a plan from before that has plain names
// merged: the shots, numbered as planned, that went into the shot before them - one longer shot, one cut less in its clip (compose)
export type BeatShots = {staging?: string; ends?: Record<string, string>; shots: ShotPlan[]; tokens?: boolean; merged?: number[]}
/** Where everybody of a beat is at its start and at its end, and the floor plan - by name, the texts with {Name} tokens. */
export type Blocking = {staging: string; starts: Record<string, string>; ends: Record<string, string>}

// notes: the tags right after the heading tag, how the part sounds ("[Low, gravelly vocals]") - see parseLyricSections
export type LyricSection = {label: string; notes?: string[]; lines: string[]}

export type MusicSection = {label: string; start: number; end: number; energy: number}
export type MusicMap = {
    bpm: number
    /** 4, or 3 for a waltz (#994); a map from before it has none and is 4 */
    beatsPerBar?: 3 | 4
    durationSec: number
    downbeats: number[]
    barEnergy: number[]
    sections: MusicSection[]
}

// One slot = one generated video clip, cut on downbeats
export type Slot = {
    id: string
    index: number
    section: string
    start: number
    end: number
    bars: number
    energy: number
    lyrics: string[] // approximate: section lines spread over its slots
    vocals?: SlotVocal[] // real timing, only when the lyrics are aligned
    micro?: boolean // a piece of a fight clip (config.fightClips): one shot, only its own people as references
}
export type Timeline = {
    maxClipSec: number
    barsPerSlot: number
    aligned: boolean // built with the lyrics timing
    sections: MusicSection[] // the sections the slots were cut from - refined by the lyrics timing if aligned
    slots: Slot[]
}

// Stems of the song, paths relative to the project folder
// The htdemucs_6s guitar/piano stems - separated on top of the four htdemucs_ft stems. Since every song is separated into
// all six at once they are part of Stems; a project separated before has them (if at all) in its own step, instrumentStems.
export type InstrumentStems = Partial<Record<'guitar' | 'piano', string>>
export type Stems = Record<'vocals' | 'drums' | 'bass' | 'other', string> & InstrumentStems

// RMS-energy activity ranges per stem (same method as Transcript.activity, generalized to any stem) - only the
// stems actually claimed by a character's propStem are analyzed
export type PropActivity = Partial<Record<PropStem, {start: number; end: number}[]>>

// Whisper's words on the vocals stem
export type TranscriptWord = {text: string; start: number; end: number; probability: number}
// activity: RMS-energy vocal activity ranges from the vocals stem, independent of whisper - grounds interpolated
// (unheard) word timing in real acoustic evidence instead of spreading them blindly across a whole gap
export type Transcript = {words: TranscriptWord[]; activity?: {start: number; end: number}[]}

export type TimedWord = {text: string; start: number; end: number; joined?: boolean; anchor?: boolean; estimated?: boolean; group?: string}
// One sung line of lyrics.txt with its real timing. `line` numbers the sung lines (performance notes excluded)
export type TimedLine = {
    line: number
    sectionIndex: number
    section: string
    text: string
    start: number
    end: number
    words: TimedWord[]
    confidence: number // 0-1, the share of the line's words found in the transcript
    adlib?: boolean // not in lyrics.txt - sung words whisper heard on top of it (confidence: whisper's own)
    byHand?: boolean // its words placed by hand on the workspace's Timing page (confidence 1 then)
    presenceByHand?: boolean // explicitly enabled/disabled by the user; automatic omission must not undo that decision
    off?: boolean // left out on the Timing page: heard, but not sung (a misheard ad-lib) - no clip sings it
    wordless?: boolean // a sound sung without words (a shriek, a hum), added on the Timing page: its one word is what it is, never sung as text
}
export type LyricsTiming = {lines: TimedLine[]}

// The part of a sung line inside one clip, times relative to the clip's first frame
export type SlotVocal = {line: number; text: string; start: number; end: number; words: TimedWord[]; wordless?: boolean}

// Who sings: character ids, and per sung line (numbered like TimedLine.line) the singer(s). A line whose singer changes
// within it has parts: each from a word of the line on (the index into TimedLine.words) with its own singers - `singers`
// is then all of theirs (lib/singing-parts.ts)
export type Singing = {singers: string[]; lines: {line: number; text: string; singers: string[]; parts?: {from: number; singers: string[]}[]}[]}

export type Assignment = {slotId: string; beatId: string}

export type Project = {
    formatVersion?: number // cached step shapes; versioned migrations live with PROJECT_FORMAT_REDO below - not a step
    inputs?: Record<string, string> // fingerprints of the input files and settings - not a step
    partials?: Partials // answers of a running step, one per element (lib/partials.ts) - not a step
    // which library asset each role or place of casting.json was copied from, in which version (lib/casting.ts) - not a step
    castingCopies?: CastingCopies
    castLayersAsked?: string[] // who carries something and was asked for the layer of the song (lib/cast-stems.ts): the answer "none" is kept by this
    // The YuE2 style/tags prompt written for lyrics.txt (music-style.txt is the optional direction hint for it) -
    // lyrics.txt itself isn't cached here, it's a plain input file like story-idea.txt, generated once into
    // existence and then treated as fixed (delete it, or edit it, to get a new one - see index.ts)
    songStyle?: string
    music?: MusicMap
    stems?: Stems
    instrumentStems?: InstrumentStems // guitar/piano, separated once cast.characters' propStems are known
    transcript?: Transcript
    lyricsTiming?: LyricsTiming
    story?: string
    summary?: string
    cast?: {characters: Character[]; locations: Location[]}
    // config.propPictures: the prop of each character who has one, as a thing of its own with a picture (lib/props.ts) - by character id
    props?: Record<string, Prop>
    singing?: Singing
    lookBrief?: string
    characterLooks?: Record<string, string>
    // group characters only (Character.isGroup with more than one member visible at once, see computeMemberCounts):
    // one look prompt per member, index 0 is always the same text as characterLooks[id]
    characterLookVariants?: Record<string, string[]>
    // the characterLookVariants without the reference sheet, one per member (see characterDescriptions) - every
    // member has its own look, so it needs its own description too: reusing the group's shared characterDescriptions
    // entry for every member described a different-looking anchor image with the wrong member's text, which read
    // as the video model fighting itself and drifting the whole member toward whichever member the text described
    characterDescriptionVariants?: Record<string, string[]>
    locationLooks?: Record<string, string>
    characterDescriptions?: Record<string, string> // the looks without the picture, for the clip prompts
    locationDescriptions?: Record<string, string>
    // per place, two or three of its fixed features as one short phrase, written by the LLM from the description - repeated
    // behind the people of every shot, so a shot is not drawn on the grey backdrop of the character pictures
    locationAnchors?: Record<string, string>
    // per place: its fixed floor plan, and what each of the five views of its sheet shows of it - every beat there is staged in it
    locationLayouts?: Record<string, LocationLayout>
    beats?: StoryBeat[]
    timeline?: Timeline
    mapping?: Assignment[]
    // a band video (#1414): per part of the song (MusicSection.label), whether the band plays on screen there - else the story goes on
    bandParts?: Record<string, boolean>
    propActivity?: PropActivity
    // the activity the shots and the clips are cut and planned by (shotActivityOf): measured as the shots were planned - the step
    // propActivity also shapes the story beats, and redoing it for a better measure made the beats again (#1115)
    shotActivity?: PropActivity
    // beatId -> the floor plan of the beat and where everybody starts and ends (step 11a), each beat from the end of the one
    // before - the shots are planned from it. A beat whose blocking stayed unusable has no entry: its shots plan their own staging
    blocking?: Record<string, Blocking>
    shotViews?: Record<string, number[]> // beatId -> per shot of the beat the view of the place's sheet (0-4, LOCATION_VIEWS), or -1 if still unchosen - only with config.locationView "auto"
    shotViewPlans?: Record<string, string | string[]> // input hash per shot, or per beat in older projects
    shotMoments?: Record<string, BeatShots | string[]> // beatId -> the staged shots of the beat, replacing beat.moments when not --legacy-moments (string[]: a plan from before the staging)
    // clipId -> the clip's short prompt for wan2gp (#1214) - only with videoWorkflowWan2gp; asked per clip and kept in `partials` with
    // a fingerprint of the clip's prompt and pictures, so the step itself is never stored whole
    wan2gpPrompts?: Record<string, string>
}
export type StepName = Exclude<keyof Project, 'formatVersion' | 'inputs' | 'partials' | 'castingCopies' | 'castLayersAsked' | 'shotViewPlans'>

/** An input whose change redoes steps (lib/inputs.ts); `assumed` is the value it had before fingerprints existed. */
export type TrackedInput = {value: string | Uint8Array; steps: StepName[]; assumed?: string}

// Which steps a step reads from - redoing a step also redoes everything built on it
const dependsOn: Record<StepName, StepName[]> = {
    songStyle: [],
    music: [],
    stems: [],
    instrumentStems: ['stems', 'cast'],
    transcript: ['stems'],
    lyricsTiming: ['transcript', 'music'],
    story: [],
    summary: ['story'],
    cast: ['story'],
    props: ['cast'],
    singing: ['cast', 'summary'],
    lookBrief: ['summary'],
    characterLooks: ['cast', 'lookBrief'],
    characterLookVariants: ['characterLooks', 'beats'],
    characterDescriptionVariants: ['characterLookVariants', 'characterDescriptions'],
    locationLooks: ['cast', 'lookBrief', 'summary'],
    characterDescriptions: ['characterLooks'],
    locationDescriptions: ['locationLooks'],
    locationAnchors: ['locationDescriptions'],
    // the singers get a place on the stage of their own
    locationLayouts: ['locationLooks', 'locationDescriptions', 'cast', 'singing'],
    // the loudness and the instruments heard along the song (musicStretches) shape the story's curve
    beats: ['story', 'cast', 'singing', 'music', 'lyricsTiming', 'propActivity', 'bandParts'],
    timeline: ['music', 'lyricsTiming'],
    mapping: ['beats', 'timeline'],
    bandParts: ['timeline', 'cast'],
    // the bar length (music.bpm) is the window the activity is averaged over
    propActivity: ['stems', 'instrumentStems', 'cast', 'music'],
    shotActivity: ['stems', 'instrumentStems', 'cast', 'music'],
    // the floor plan of each beat, in the place and with the people the pictures show (the clips of a fight beat: timeline, mapping)
    blocking: ['beats', 'timeline', 'mapping', 'characterDescriptions', 'locationDescriptions', 'locationLayouts'],
    // the planner stages in the place and with the people the pictures show
    shotMoments: [
        'blocking',
        'beats',
        'timeline',
        'mapping',
        'propActivity',
        'shotActivity',
        'bandParts',
        'singing',
        'characterDescriptions',
        'locationDescriptions',
        'locationLayouts',
    ],
    shotViews: ['shotMoments'],
    // kept per clip by the fingerprint of its prompt - a changed plan asks again for the clips it changed, without a dependency here
    wan2gpPrompts: [],
}

export const STEP_NAMES = Object.keys(dependsOn) as StepName[]

/** Bump when a cached step's persisted shape changes; list the affected root steps in the new version's entry. */
export const PROJECT_FORMAT_VERSION = 1
const PROJECT_FORMAT_REDO: Record<number, StepName[]> = {
    1: [], // all earlier shape changes remain readable through existing adapters; no redo is required
}

/** Cached roots changed between versions and their cached dependents, in pipeline order. */
export function projectFormatRedo(from: number, to: number, data: Partial<Record<StepName, unknown>>, changes = PROJECT_FORMAT_REDO): StepName[] {
    const roots = [...new Set(Array.from({length: Math.max(0, to - from)}, (_, index) => changes[from + index + 1] ?? []).flat())].filter(
        step => data[step] !== undefined,
    )
    return [...roots, ...builtOn(roots, data)]
}

/**
 * The beats a run plans the shots of again: shot plans exist, but not for these (a beat whose answers stayed unusable, a
 * beat whose singers were changed on the workspace's Singers page). The others stay - see "Planning again" in index.ts.
 */
export function unplannedBeats(data: Pick<Project, 'beats' | 'shotMoments'>): string[] {
    if (!data.shotMoments || !data.beats) return []
    return data.beats.filter(b => data.shotMoments![b.id] === undefined).map(b => b.id)
}

/**
 * Drops the shot plans of these beats (and a kept answer of a stopped run for them): the next plan run plans just these
 * again, on the floor plans they have, and the other beats stay (#762). Returns the beats that had a plan.
 */
export function dropBeatPlans(data: Pick<Project, 'shotMoments' | 'partials'>, beatIds: Iterable<string>): string[] {
    const dropped: string[] = []
    for (const beatId of beatIds) {
        if (data.shotMoments?.[beatId] !== undefined) {
            delete data.shotMoments[beatId]
            dropped.push(beatId)
        }
        delete data.partials?.shotMoments?.[beatId]
    }
    return dropped
}

/**
 * The --redo for data changed by hand (an imported picture's texts): the steps with a result that read one of `changed`,
 * without those another of them redoes anyway. The changed steps themselves are never in it - redoing one would ask the
 * language model again and overwrite what was put there.
 */
export const redoAfter = (changed: StepName[], data: Partial<Record<StepName, unknown>>): StepName[] => redoAfterIn(dependsOn, changed, data)

/** As redoAfter, over the steps of a pipeline: `graph` says which steps each step reads from (a film has its own, lib/film/store.ts). */
export function redoAfterIn<S extends string>(graph: Record<S, S[]>, changed: S[], data: Partial<Record<S, unknown>>): S[] {
    const steps = Object.keys(graph) as S[]
    const readers = steps.filter(step => data[step] !== undefined && !changed.includes(step) && graph[step].some(dep => changed.includes(dep)))
    return readers.filter(step => !readers.some(other => other !== step && downstreamIn(graph, other).has(step)))
}

/** Every step built on this one, near or far. */
function downstreamIn<S extends string>(graph: Record<S, S[]>, from: S): Set<S> {
    const steps = Object.keys(graph) as S[]
    const seen = new Set<S>()
    const visit = (name: S) => {
        for (const step of steps)
            if (graph[step].includes(name) && !seen.has(step)) {
                seen.add(step)
                visit(step)
            }
    }
    visit(from)
    return seen
}

/**
 * Every step with a result that is built on one of `changed`, near or far, in the order of the pipeline - what has to go when
 * they are changed by hand (the workspace's story and cast), so that no run goes on from what was made of the old ones.
 */
export function builtOnIn<S extends string>(graph: Record<S, S[]>, changed: S[], data: Partial<Record<S, unknown>>): S[] {
    const reached = new Set(changed.flatMap(name => [...downstreamIn(graph, name)]))
    return (Object.keys(graph) as S[]).filter(step => reached.has(step) && !changed.includes(step) && data[step] !== undefined)
}
export const builtOn = (changed: StepName[], data: Partial<Record<StepName, unknown>>): StepName[] => builtOnIn(dependsOn, changed, data)

/** Existing results that invalidating these steps would remove, in pipeline order. */
export function redoneByIn<S extends string>(graph: Record<S, S[]>, names: S[], data: Partial<Record<S, unknown>>): S[] {
    const redone = new Set<S>()
    const steps = Object.keys(graph) as S[]
    const visit = (name: S) => {
        if (data[name] !== undefined) redone.add(name)
        for (const step of steps) {
            if (graph[step].includes(name) && data[step] !== undefined && !redone.has(step)) visit(step)
        }
    }
    for (const name of names) visit(name)
    return steps.filter(step => redone.has(step))
}

/** The fingerprint project.json keeps of an input (inputs) - the same one lib/song-library.ts keeps of a song. */
export const fingerprintOf = (value: string | Uint8Array) => Bun.hash(value).toString(16)

const fingerprintsOf = (inputs: Record<string, TrackedInput>) =>
    Object.fromEntries(Object.entries(inputs).map(([name, {value}]) => [name, fingerprintOf(value)])) as Record<string, string>

export class ProjectStore {
    readonly dir: string
    readonly file: string
    data: Project = {}
    // the steps generated in this run (not taken from project.json)
    readonly generated = new Set<StepName>()
    private formatMigrationPending = false

    constructor(readonly id: string) {
        this.dir = join('projects', id)
        this.file = join(this.dir, 'project.json')
    }

    input(name: string) {
        return join(this.dir, 'input', name)
    }

    async load() {
        if (!existsSync(this.file)) return
        try {
            this.data = await Bun.file(this.file).json()
        } catch (e) {
            throw new Error(
                `${this.file} is not valid JSON (${e instanceof Error ? e.message : String(e)}) - fix it by hand, or delete it to start over (every step is generated again)`,
            )
        }
        if (!this.data || typeof this.data !== 'object' || Array.isArray(this.data))
            throw new Error(`${this.file} must be a JSON object - fix it by hand, or delete it to start over (every step is generated again)`)
        const previous = this.data.formatVersion ?? 0
        if (!Number.isSafeInteger(previous) || previous < 0) throw new Error(`${this.file}: formatVersion must be a non-negative whole number - fix it by hand`)
        if (previous > PROJECT_FORMAT_VERSION)
            throw new Error(
                `${this.file} uses project format ${previous}, newer than this program supports (${PROJECT_FORMAT_VERSION}) - update feverslop-ts before opening it`,
            )
        if (previous < PROJECT_FORMAT_VERSION) {
            const redo = projectFormatRedo(previous, PROJECT_FORMAT_VERSION, this.data)
            if (redo.length) {
                this.formatMigrationPending = true
                log.warn(
                    `${this.file} uses project format ${previous}; cached step shapes changed. Redo them with: bun index.ts ${this.id} --redo=${redo.join(',')}`,
                )
            } else {
                this.data.formatVersion = PROJECT_FORMAT_VERSION
                await this.save()
            }
        }
    }

    // saves one after the other: elements of a step asked at once (llm.parallel) save as each answer comes in
    private saving: Promise<void> = Promise.resolve()

    // written next to the target first, so a crash mid-write never leaves a truncated project.json
    save() {
        if (!this.formatMigrationPending) this.data.formatVersion = PROJECT_FORMAT_VERSION
        this.saving = this.saving
            .catch(() => {})
            .then(async () => {
                await Bun.write(partialOf(this.file), JSON.stringify(this.data, null, 2))
                replaceWithPartial(this.file)
            })
        return this.saving
    }

    // what a redo dropped, for this run: a step that asks per element can take an old answer whose input is the same (before())
    private dropped: Partial<Project> = {}

    /** The result a step had before this run redid it - undefined when it was not there. */
    before<K extends StepName>(name: K): Project[K] | undefined {
        return this.dropped[name] as Project[K] | undefined
    }

    invalidate(name: StepName) {
        if (this.data[name] !== undefined) {
            log.step('Redo', styles.name(name))
            ;(this.dropped as Record<string, unknown>)[name] = this.data[name]
        }
        delete this.data[name]
        dropPartials(this.data, name)
        for (const [step, deps] of Object.entries(dependsOn) as [StepName, StepName[]][]) {
            if (deps.includes(name) && (this.data[step] !== undefined || this.data.partials?.[step])) this.invalidate(step)
        }
    }

    /** The inputs that changed since the last run, with the steps each redoes - read-only. `prints`: their fingerprints, when made already. */
    changedInputs(inputs: Record<string, TrackedInput>, prints = fingerprintsOf(inputs)): {name: string; steps: StepName[]}[] {
        const previous = this.data.inputs ?? {}
        const hasSteps = Object.keys(this.data).some(key => key !== 'inputs')
        return Object.entries(inputs).flatMap(([name, {steps, assumed}]) => {
            const current = prints[name]!
            const before = previous[name] ?? (assumed !== undefined && hasSteps ? fingerprintOf(assumed) : current)
            return before !== current ? [{name, steps}] : []
        })
    }

    /** The steps with a result that invalidating these would remove - what invalidate() does, without doing it. */
    redoneBy(names: StepName[]): StepName[] {
        return redoneByIn(dependsOn, names, this.data)
    }

    /**
     * Redoes the steps built on an input that changed since the last run. Every input is fingerprinted in
     * project.json; `assumed` is the value an input had before fingerprints existed (else it counts as unchanged).
     */
    async syncInputs(inputs: Record<string, TrackedInput>) {
        // each input fingerprinted once - one of them is the whole song
        const current = fingerprintsOf(inputs)
        for (const {name, steps} of this.changedInputs(inputs, current)) {
            if (!steps.length) continue
            log.step('Changed', `${styles.name(name)} ${styles.muted(`- redoing ${steps.join(', ')}`)}`)
            for (const step of steps) this.invalidate(step)
        }
        if (JSON.stringify(current) !== JSON.stringify(this.data.inputs ?? {})) {
            this.data.inputs = current
            await this.save()
        }
    }

    // Runs a step unless its result is already in project.json
    async step<K extends StepName>(name: K, title: string, run: () => Promise<NonNullable<Project[K]>>): Promise<NonNullable<Project[K]>> {
        const cached = this.data[name]
        if (cached !== undefined) {
            log.cached(name, title)
            runEvent({type: 'step', state: 'cached', name, title: stepTitle(title)})
            return cached as NonNullable<Project[K]>
        }
        log.section(title)
        runEvent({type: 'step', state: 'started', name, title: stepTitle(title)})
        const result = await withStep(name, run)
        runEvent({type: 'step', state: 'done', name, title: stepTitle(title)})
        this.generated.add(name)
        this.data[name] = result
        dropPartials(this.data, name)
        await this.save()
        return result
    }

    /** One element of a step that asks per element: its answer is kept at once and not asked again for the same input (lib/partials.ts). */
    each<T>(name: StepName, key: string, input: unknown, run: () => Promise<T>): Promise<T> {
        return keepEach(
            this.data,
            () => this.save(),
            name,
            key,
            input,
            () => withStep(name, run),
        )
    }

    /** As each(), for an element that can end without an answer: that one is not kept, the next run asks again. */
    eachFound<T>(name: StepName, key: string, input: unknown, run: () => Promise<T | undefined>): Promise<T | undefined> {
        return keepFound(
            this.data,
            () => this.save(),
            name,
            key,
            input,
            () => withStep(name, run),
        )
    }
}

/**
 * The activity the shots of a project are cut and planned by: its own measure (shotActivity) when the shots were planned with it,
 * else the one the beats were made from - a project planned before the step keeps its cuts until its shots are planned again.
 */
export const shotActivityOf = (data: Pick<Project, 'propActivity' | 'shotActivity'>) => data.shotActivity ?? data.propActivity
