import type {Route} from './route.ts'
/**
 * Browser-safe wire contracts of the workspace: what the editor server sends and accepts as JSON. No runtime imports, nothing
 * from the pipeline - the server modules re-export these, so a change on either side is a type error on the other.
 */

export type ProjectKind = 'music' | 'film'
/**
 * The pages of a project besides its timeline, by the last part of their address: /p/<kind>/<id>/<page>. One list (#840) - the
 * server answers these addresses with the page, the client's router has a route for each and the layout a tab.
 */
export const PROJECT_PAGES = ['story', 'casting', 'singers', 'timing', 'look', 'direction', 'references', 'postwork', 'settings'] as const
export type ProjectPage = (typeof PROJECT_PAGES)[number]
export type Media = {file: string; v: number}
export type PlanStage = 'story' | 'cast' | 'look' | 'plan'
export type Freshness = 'pinned' | 'current' | 'stale'
// variant: no final video of its own, but a made-over one (bun run refinish) - a video to publish (#832)
export type FinalState = 'missing' | 'current' | 'older' | 'variant'
export type RunState = 'running' | 'stopped' | 'failed' | 'finished'
// page: the page of the project where it is done (#782)
export type Explained = {text: string; action: string; page?: 'direction'}
export type LastRun = {state: RunState; command: string; startedAt: string; failures: string[]; explained: Explained[]}
export type AssetKind = 'character' | 'location'
export type ElementKind = AssetKind

////////// THE START PAGE AND THE LIBRARY
export type ProjectListing = {
    id: string
    kind: ProjectKind
    title: string
    group: string
    clips: number
    rendered: number
    pictures: number
    changed: number
    final: FinalState
    newest?: string // the newest finished video of the project, a step of the post-work or a refinished one among them (#832)
    thumb?: Media
    stage?: PlanStage // a project without clips yet: how far its plan is
    lastRun?: LastRun
}
export type LibraryEntry = {
    kind: AssetKind
    id: string
    name: string
    description: string
    anchors?: string
    source?: string
    created?: string
    picture?: Media
    anchor?: Media
    video?: Media
    frames: Media[]
    usedBy: {kind: ProjectKind; id: string; role: string}[]
}
/** A song of the library (bun run export-song): how long, what is worked out of it, the music videos made of it (#835). */
export type LibrarySongEntry = {
    id: string
    name: string
    seconds?: number
    stems: number
    lines: number
    byHand: number
    source?: string
    audio?: Media
    usedBy: {kind: ProjectKind; id: string}[]
}
export type Library = {dir: string; assets: LibraryEntry[]; songs: LibrarySongEntry[]}
/** A library entry renamed, described anew or put away - what `bun run library rename|describe|remove` does (#835). */
export type LibraryChange =
    | {action: 'rename'; kind: AssetKind | 'prop' | 'song'; id: string; name: string}
    | {action: 'describe'; kind: AssetKind | 'prop'; id: string; description: string}
    | {action: 'remove'; kind: AssetKind | 'prop' | 'song'; id: string}
/** One group of measured jobs of `bun run stats` (#836): a workflow variant on a GPU, or a language model. Seconds. */
export type StatsRow = {key: string; n: number; median: number; p90: number; cold: number; retries: number; failed: number}
/** The Stats page: what `bun run stats --json` reports, with the fields its tables show. */
export type StatsView = {
    summary: {measurements: number; projects: number; successful: number; failed: number; retries: number; again: number; jobHours: number}
    renders: StatsRow[]
    llm: StatsRow[]
}
/** A new music video as the start page asks for it: the options of `bun run init` (#831). `song`: a file on this machine. */
export type NewProject = {
    id: string
    song?: string
    idea?: string
    librarySong?: string // the id of a song of the library: its lyrics and timing come with it (#835)
    lyrics?: string
    storyIdea?: string
    style?: string
    musicStyle?: string
    singers?: string
    voice?: string // who sings the song: auto, female, male or mixed (--voice)
    songLength?: string // seconds, for a song to be made (--song-length)
    language?: string
    delivery?: string // how the video tells its story: auto or an id (--delivery, #1277)
    look?: string // how it looks: an id of the looks (--look)
    cast?: NewCastRef[]
}
/**
 * A person or place set before the story (#1252): `--character` / `--location` of init and film:init. source: "library:<id>",
 * or the path of a picture (one sent by the form, /api/uploads/cast-picture); description: empty for the vision model to write.
 */
export type NewCastRef = {kind: 'character' | 'location'; name: string; source: string; description?: string}
/** A new film, as the start page's form asks it: the options of `bun run film:init` (#831, #827). */
export type NewFilm = {id: string; idea?: string; screenplay?: string; style?: string; length?: string; language?: string; cast?: NewCastRef[]}
/** Another music video with finished characters or places of a kind: what import-asset can take over (#835). */
export type AssetSource = {project: string; assets: {id: string; name: string; described: boolean}[]}
/** The settings of this machine's servers, keys masked: `bun run setup show --json` (#827, #831). */
export type SetupView = {
    file: string
    llm: {url?: string; apiKey?: string; model?: string; parallel: number; vision?: {url?: string; apiKey?: string; model?: string}}
    comfy: {name: string; url: string; auth?: string; engine?: 'wan2gp'; modelsDir?: string; companion?: string}[] // the render servers, ComfyUI and wan2gp (#1204)
    sources: Record<string, string>
}
/** A change of the servers, as the Machine panel asks it: `bun run setup <command> --<option>=…`. */
// render: the render servers, ComfyUI and wan2gp (#1204) - "comfy" was its name before, still taken
export type SetupChange = {command: 'llm' | 'vision' | 'render' | 'comfy'; options: Record<string, string | boolean>}
////////// THE MODEL FILES (#1270): `bun run models --json`
export type ModelState = 'present' | 'missing' | 'partial' | 'wrong size'
export type ModelEntry = {
    folder: string
    file: string
    /** "<folder>/<file>" under models/, as it is (or is to be) on the server */
    path: string
    role: string
    state: ModelState
    /** on the server - unknown when only ComfyUI's list says it is there */
    bytes?: number
    /** what the source has */
    size?: number
    /** the page of the source - none: the file is copied there by hand */
    source?: string
    /** there, but not to be used: full weights in a LoRA folder */
    problem?: string
}
export type ModelWorkflow = {name: string; ready: boolean; files: ModelEntry[]; nodes: {node: string; pack?: string}[]; nodesKnown: boolean; note?: string}
// way: how the files of the server are reached - its models folder, the companion next to it, or only ComfyUI's own list (read only)
export type ModelServer = {name: string; way: 'folder' | 'companion' | 'comfy'; error?: string; workflows: ModelWorkflow[]}
export type ModelCatalog = {workflows: string[]; servers: ModelServer[]}
// what the page asks: a download of what a server misses (all default workflows, or these), a stop, or a file put into the trash
export type ModelAction =
    {type: 'pull'; server: string; workflows?: string[]} | {type: 'stop'; server?: string} | {type: 'remove'; server: string; path: string}
// the download the workspace started: what `bun run models pull` printed, and how it ended
export type ModelRun = {running: boolean; server?: string; lines: string[]; exit?: number}

/** One line of `bun run doctor`: what the machine has, and what to do about what it lacks. */
export type MachineCheck = {what: string; state: 'ready' | 'missing' | 'note'; found: string; fix?: string}
// unset: no server is set up - this is the default address, tried on the chance that one runs there (#831)
export type EditorServer = {
    name: string
    reachable: boolean
    running: number
    pending: number
    device?: string
    freeGb?: number
    totalGb?: number
    unset?: boolean
}

////////// THE FINISH OF A VIDEO (#1274): the options of `bun run finish`, as the page asks them - what is absent stays as the project has it
export type FinishAsk = {
    look?: string
    lut?: string
    matchColour?: boolean
    exposure?: number
    contrast?: number
    saturation?: number
    temperature?: number
    vignette?: number
    sharpen?: number
    grain?: number
    musicVolume?: number
    clipVolume?: number
    music?: string
    musicOffset?: number
    fadeIn?: number
    fadeOut?: number
    duck?: boolean
    sounds?: string[]
}
// the finish and the sound a project has, for the fields of the page
export type FinishView = {
    picture: {
        look: string
        lut: string
        colorMatch: number
        exposure: number
        contrast: number
        saturation: number
        temperature: number
        vignette: number
        sharpen: number
        grain: number
    }
    on: boolean
}

////////// LOOKS AND DELIVERIES (#1277): what the pickers show
export type LookTile = {id: string; name: string; group: string; style: string; testedOn: string[]; preview?: string}
export type LooksView = {
    looks: LookTile[]
    deliveries: {id: string; name: string; about: string}[]
    workflow: string // the clip workflow a look is judged on: the project's, else the default
    look: string
    delivery: string
    chosen?: {id: string; reason: string} // the delivery the planner chose for "auto", and why
}

////////// A PROJECT
export type EditorPerson = {name: string; text: string}
// who is in the picture of a shot (its plan's characters) and whether they sing, play or speak in it - the timeline's cast lanes
export type EditorCast = {id: string; name: string; does: ('sings' | 'plays' | 'speaks')[]}
export type EditorShot = {
    label: string
    at: number
    framing: string
    camera: string
    subjects: string[]
    action?: string
    people: EditorPerson[]
    directionId?: string
    cast?: EditorCast[]
    // a shot with a guitar or bass player (#1411): the shot's own choice, if any, and what the project's config says
    strikingHand?: {choice?: 'hidden' | 'shown'; project: 'hidden' | 'shown'}
}
// a sung or spoken line: seconds from the clip's start
export type EditorLine = {at: number; end?: number; text: string; who: string; line?: number}
export type EditorPicture = {
    id: string
    label: string
    file: string
    kind: string
    name: string
    subject: string
    description: string
    exists: boolean
    v?: number
}
// grittier: texture-chains found more fine detail at a continuing join than at an ordinary cut; join: film:check-joins found the cut does not fit (#836)
export type EditorMark = {kind: 'failed' | 'backdrop' | 'backdrop-attempt' | 'older-start' | 'dropped' | 'grittier' | 'join' | 'plan' | 'check'; text: string}
// a film: the views of its place the clip can be given, and the one it has
export type EditorViews = {locationId: string; chosen?: number; options: {n: number; name: string; shows: string; file: string; v?: number}[]}
export type EditorOverride = {placeView?: number; order?: string[]; without?: string[]}
export type EditorClip = {
    id: string
    frameStart: number
    frames: number
    start: number // seconds on the whole video's timeline
    end: number
    group: string // the section of a song, the scene of a film
    context: {label: string; text?: string; staging?: string} // the beat or scene it comes from
    startsFrom?: string
    next?: string // the clip that goes on from this one
    prompt: string
    shots: EditorShot[]
    lines: EditorLine[]
    pictures: EditorPicture[]
    audio: {label: string; stem?: string; songStart: number; songEnd: number}[]
    dropped: string[]
    // moved (#769): rendered for another part of the song - the seconds it is off, later (+) or earlier (-) in the song
    video?: {file: string; v: number; workflow?: string; size?: string; seed?: number; renderedFrames?: number; moved?: number; pinned?: boolean; took?: number}
    versions?: number // the takes put away: older versions of it (#1275)
    firstFrame?: Media
    lastFrame?: Media
    marks: EditorMark[]
    views?: EditorViews
    override?: EditorOverride
    preview?: {file: string; v: number; approximate?: boolean}
    refined: {variant: string; file: string; v: number; size?: string; seed?: number; denoise?: number}[] // larger versions of it (bun run refinish)
    // how it comes in at the export (#1195, bun run transition): a crossfade or a fade from the clip before; none: a cut
    transition?: {type: 'crossfade' | 'fade-black' | 'fade-white'; seconds: number}
}
export type EditorGroup = {id: string; label: string; start: number; end: number}
// who is in which beats or shots of a planned music video (#765, #767): characters of the cast and new ones joining it come in,
// characters go out (`without`), with what they do there. `beats`: whole beats; `clips`: only those clips (their beats are planned again)
export type BeatCastChange = {
    beats?: string[]
    clips?: string[]
    characters?: string[]
    join?: {name: string; role: string}[]
    without?: string[]
    note?: string
}
// joined: the ids of the new characters; remade: the steps written again for them only; replanned: the beats whose shots go;
// removed: taken out of a whole beat's cast; shots: the shots the change is about (beat-07:shot2), when only some of a beat
export type BeatCastResult = {
    beats: string[]
    joined: string[]
    remade: string[]
    added: {beat: string; character: string}[]
    removed?: {beat: string; character: string}[]
    shots?: string[]
    replanned: string[]
    rules?: number
}
// a beat of a music video along the timeline (#761): planned - its shots have a plan; without one the next plan run plans them
export type EditorBeat = {
    id: string
    label: string
    start: number
    end: number
    planned: boolean
    clips: string[]
    characters: string[]
    /** a band video (#1414): false a story beat, nobody plays on screen; true the band plays; missing - not decided (an older plan) */
    performance?: boolean
    /** the performance is the user's choice (bun run beat-choice), not the planner's */
    chosen?: boolean
}
export type EditorFinal = {
    file: string
    v: number
    label: string
    state: FinalState
    preview: boolean
    width?: number
    height?: number
    fps?: number
    /** made by a post-work step: on the Post-work page, not on the timeline */
    postwork?: boolean
    /** its YouTube text (<name>.youtube.txt of bun run description), when there is one */
    youtube?: string
}
export type EditorProject = {
    id: string
    kind: ProjectKind
    title: string
    fps: number
    seconds: number
    bpm?: number
    song?: Media // what plays under the whole video: only when the final video has it too
    groups: EditorGroup[]
    beats?: EditorBeat[] // a music video's beats; a film has none
    clips: EditorClip[]
    pictures: {id: string; kind: string; name: string; file: string; exists: boolean; v?: number}[]
    final: {state: FinalState; file?: string; v?: number}
    previewVideo?: Media
    refinedVariants: string[]
    finals: EditorFinal[] // every finished video there is of it: the final one, finished, at another frame rate
    lastRun?: LastRun
    command: string // how this project is run, for the commands the page shows
    sings?: boolean // someone sings: who sings which line can be changed (the Singers page)
    plan: {stage?: PlanStage; next?: PlanStage} // how far the plan is: the last stage it has, the one a plan run makes next
    timed?: boolean // the lyrics are aligned: when they are sung can be changed (the Timing page)
    postwork: PostworkView // the post-work steps on a finished video, as this project has them set (docs/postwork.md)
}
/** The settings of the post-work steps of a project - the defaults, the settings file and its config.json put together - for their forms. */
export type PostworkView = {
    finish?: FinishView
    mix: {musicVolume: number; clipVolume: number; music: string; musicOffset: number; fadeIn: number; fadeOut: number; duck: boolean; sounds: string[]}
    label: {marker: string; mode: string; seconds: number; interval: number; corner: string; size: number; margin: number}
    intro: {file: string; fade: number}
    credits: {
        opening: boolean
        end: boolean
        openingSeconds: number
        endSeconds: number
        title: string
        artist: string
        director: string
        artistLabel: string
        directorLabel: string
        disclosure: string
        marker: string
        extra: string[]
        hardware: string
        facts: boolean
        sound: string
        font: string
    }
    description: {about: string; story: boolean; facts: boolean; hardware: string; extra: string[]; tags: string[]}
    introFound?: string // input/intro.<ext> of the project, when there is one: the intro without a file set
    markers: string[] // the presets of the marker: the EU icons in assets/eu-ai-icons/
    /** the timelines for a video editor there are (#836): a music video's --export (Shotcut/Kdenlive, OpenShot), a film's EDL written as it is assembled */
    edits: {format: 'mlt' | 'openshot' | 'edl'; file: string; changed: number}[]
    problem?: string // what is wrong with the settings when they cannot be read: the steps take their defaults then, and the form says it
}
// previews: a music video's previews, as the clips - "pinned" for one whose record does not say what it was made from (#1117)
// offStyle: the pictures the style check (bun run check-style, #1228) found not in the look, for the picture and the look as they are now
export type EditorFreshness = {clips: Record<string, Freshness>; pictures: Record<string, Freshness>; previews?: Record<string, Freshness>; offStyle?: string[]}
/** What `bun run status` says of a project, as far as the page shows it. */
export type ProjectStatus = {
    /** every step with where it stands: done, redone by the next run, not generated yet, not used by this project */
    steps: {step: string; state: 'done' | 'redo' | 'missing' | 'unused'}[]
    /** the inputs and settings that changed since the last run, each with the steps it redoes */
    changed: {name: string; steps: string[]}[]
    pictures: {total: number; missing: number; stale: number}
    clips: {total: number; missing: number; stale: number}
    final: FinalState
    // page: the next step is done on that page of the project, not by a run (a direction waiting for its review, #782)
    next: {command?: string; why: string; estimate?: string; page?: 'direction'}
    /** a music video's route to the finished video (#1271, shared/route.ts) - a film has none */
    route?: Route
}
/** The overview only reads these fields of a status. */
export type ListingStatus = Pick<ProjectStatus, 'clips' | 'pictures' | 'next' | 'route'>
export type ClipProgress = 'waiting' | 'rendering' | 'done' | 'failed'
export type RunProgress = {clips: Record<string, ClipProgress>; done: number; total: number}
/**
 * What a run says as data (#829), one JSON line each in `<project>/logs/<run>.events.jsonl` next to its log - the workspace reads
 * these, never the wording of the log. `at`: milliseconds since 1970.
 */
export type RunEvent = {at: number} & (
    | {type: 'step'; state: 'started' | 'cached' | 'done'; name: string; title: string}
    | {type: 'warning'; message: string}
    | {type: 'failed'; message: string; advice?: string}
    | {type: 'cancelled'; message: string}
    | {type: 'done'; output?: string; next?: string; warnings: number}
    // the jobs this run is to render, said before it begins - clips by id - and each job as it goes: on which server, done or failed
    | {type: 'jobs'; kind: string; ids: string[]}
    | {type: 'job'; state: 'running' | 'done' | 'failed'; kind: string; id: string; server?: string}
    // a review gate waits for an answer in the terminal (--review)
    | {type: 'ask'; message: string}
)
/** The events of the newest run from `from` on: `from` 0 starts a run's list anew (another run, or a page that asks again). */
export type RunEvents = {events: RunEvent[]; from: number; next: number}
/** What a plan run would do, said before it runs: `bun index.ts <id> --dry-run --json` (#836). */
export type DryRun = {
    /** what makes it redo steps - --redo, a changed input or setting - with the steps each names */
    reasons: {why: string; steps: string[]}[]
    /** every step made again, along what is built on what */
    redone: string[]
    /** beats whose shots are planned again (--beats, or none planned yet) - a film: its scenes (--scenes) - and the clips that turn stale by it */
    plannedAgain: string[]
    staleAfter: string[]
    /** steps not made yet that the run makes */
    generated: string[]
    pictures?: {count: number; estimate?: string}
    clips?: {ids: string[]; estimate?: string}
    final?: {missingClips: number}
    warnings: string[]
}
export type Estimate = {estimate: string; risks?: string[]; fixedSeed?: number}

////////// VERSIONS - what was put away when something was made again
export type ClipVersion = {
    id: string // what to ask for it by: its place, relative to the project
    video: string
    firstFrame?: string
    lastFrame?: string
    source: 'again' | 'stale' | 'leak' | 'size'
    made: number // when it was rendered: the time of its file
    seed?: number
    workflow?: string
    size?: string
    fingerprint?: string
}
export type ClipVersionView = ClipVersion & {v: number; fromThisPlan?: boolean}

////////// THE REFERENCES
export type EditorReference = {
    id: string
    kind: 'character' | 'location' | 'prop'
    name: string
    prompt: string
    description: string
    file: string
    picture?: Media
    anchor?: Media
    video?: Media
    frames: Media[]
    hasSheet: boolean
    editedPrompt?: string // rendered from a prompt the user edited (pinned): it, not the plan's prompt, is what the picture shows
    ownPicture: boolean // the picture is the user's own (put in place, not rendered here): rendering it again puts it away
    ownAnchor: boolean // so is its anchor: a new anchor puts it away, a new sheet is drawn from it
    look?: {base: string; change: string}
    looks: string[] // its other looks: drawn from its anchor, so a new anchor makes them stale
    library?: string // played by this asset of the library (casting.json): it is not rendered here
    clips: string[]
    versions: {id: string; picture: Media; anchor?: Media; video?: Media; source: string; made: number; seed?: number; prompt?: string; fingerprint?: string}[]
    readsViews: boolean // a film's place without designed views: a new sheet is read again by the vision model
}

////////// THE PREPRODUCTION
export type BookView = {
    text?: string // the story; a film: its screenplay as a script reads
    storyBrief?: string // a music video's input/story-idea.txt
    editable: boolean // a music video's story is one text; a film's screenplay is changed in its script or in project.json
    builtOn: string[] // the steps that go when it is changed
    stage?: PlanStage
    next?: PlanStage
    proposal?: string // the story written anew for the cast as it is now, waiting to be taken or dropped - a film: its screenplay told anew for a role added or taken out
    proposalCast?: {added: string[]; removed: string[]} // a film: who comes and who goes with the proposal, by name
    keptByCast: string[] // what goes when it is told anew for the same cast: the summary and the plan from the beats on (a film: what is read from the script)
    scriptNotes?: string[] // a film: what the script contradicts itself in, as the plan run read it - repaired by a plan run with --fix-script (#836)
    scriptFixes?: number // a film: how many repairs of the script were made so far
}
export type StoryResult = {changed: boolean; dropped: string[]}
export type StoryForCast = {proposal?: boolean; renamed?: {from: string; to: string}[]}

export type CastMember = {
    id: string
    name: string
    role?: string // characters: who they are in the story
    prop?: string // music video characters: the thing they carry or play
    appearance?: string // film characters: what they look like, as the script says it
    voice?: string // film characters: how they sound
    voiceOnly?: boolean // film characters: never on screen
    description?: string // film places
    group?: boolean // music video: a group character - shown, its members are not changed here
}
export type CastView = {
    characters: CastMember[]
    locations: CastMember[]
    canAdd: boolean // a music video's cast comes from its story and can grow; a film's is the script's
    builtOn: string[] // the steps that go when the cast is changed: planned again by the next plan run
    remakes: string[] // the steps written again only for whoever is new or changed (a music video's looks): the others keep theirs
    stage?: PlanStage
    // a film: a role comes or goes with its screenplay told anew (#589) - refused where the script is the user's; dropped: what goes when it is taken
    adapt?: {refused?: string; dropped: string[]}
    // a music video: who carries something with no layer of the song while others of the band play an instrument, and was not asked yet (#1085)
    layerQuestion?: {name: string; prop: string}[]
}
// who was asked, who got a layer, and the steps that go with it (the looks and the beats stay)
export type CastLayersResult = {players: string[]; asked: string[]; given: {id: string; name: string; propStem: string}[]; dropped: string[]}
export type CastChange = {characters: (Partial<CastMember> & {name: string})[]; locations: (Partial<CastMember> & {name: string})[]}
// dropped: steps gone as a whole; remade: steps made again for some of their elements, "step: id, id"
// renamed: who kept their id and got another name - the story still says the old one
export type CastResult = {changed: boolean; dropped: string[]; remade: string[]; added: string[]; removed: string[]; renamed: {from: string; to: string}[]}

export type CastingRole = {
    kind: AssetKind
    id: string
    name: string
    role?: string
    prop?: string // a character of a music video: what they carry or play
    propPlace?: string // the name of the place where the prop stands - none: carried
    entry?: string // what casting.json says; none: it runs as "project:"
    libraryId?: string
    copied: boolean // the library asset is in the project already
    picture?: Media
    clips: string[] // the clips that have its picture
    errors: string[]
    warnings: string[]
}
// A character's prop with a picture of its own (config.propPictures, #944): the cast's, or one taken from the library
export type CastingProp = {
    character: string // the character it belongs to
    characterName: string
    id: string
    name: string
    description: string
    picture?: Media
    libraryId?: string // its picture was copied from this prop of the library
    clips: string[] // the clips that have its picture
}
/** A prop of the library, to take for a character's prop. */
export type LibraryProp = {id: string; name: string; description: string}
// propPictures: the project's setting - without it there are no props to show; props: one per character with a prop
export type CastingView = {
    roles: CastingRole[]
    errors: string[]
    warnings: string[]
    options: Record<AssetKind, string[]>
    propPictures: boolean
    props: CastingProp[]
    libraryProps: LibraryProp[]
}
export type CastingRedo = {
    changes: string[] // what casting.json says now that the project does not have yet, in words
    redo: string[] // the --redo that makes what was planned from the old texts again; none: nothing was planned from them
}

export type LookField = 'look' | 'description' | 'anchors' | 'layout'
export type LookElement = {
    kind: ElementKind
    id: string
    name: string
    library?: string // played by a library asset: its texts are the library's, changed there
    look?: string // the prompt of its reference picture
    description?: string // the look without the picture's pose, background and light - what the clip prompts say of it
    anchors?: string // music video places: the fixed features kept behind the people of every shot
    layout?: string // music video places: the floor plan every beat there is staged in
}
export type LookView = {
    lookBrief?: string
    characters: LookElement[]
    locations: LookElement[]
    briefBuiltOn: string[] // what goes when the look of the whole is changed
    builtOn: string[] // what goes as a whole when the look of one character or place changes
    stage?: PlanStage
    style?: string // input/style.txt (#1225): what the look of the whole is written from
}
export type LookChange = {
    lookBrief?: string
    elements?: ({kind: ElementKind; id: string} & Partial<Record<LookField, string>>)[]
    again?: {kind: ElementKind; id: string}[] // written anew by the language model, with everything written from it
}
export type LookResult = {changed: boolean; dropped: string[]; remade: string[]}

////////// WHO SINGS, AND WHEN
export type SingingPart = {from: number; singers: string[]}
export type SingingLine = {
    line: number
    text: string
    section?: string
    start?: number // seconds in the song
    end?: number
    singers: string[]
    parts?: SingingPart[] // the singer changes within the line: from word n on
    words: {text: string; start: number; end: number}[] // the line's words with their song times - where a part can start
    off?: boolean // left out on the Timing page: not sung, its singers do not count
    estimated: boolean // the times are barely found in the transcript, only spread over the line: a split can be off
    beats: string[] // the beats of the clips it is sung in
    clips: string[]
}
export type SingingCharacter = {id: string; name: string; role?: string; picture?: Media; beats: string[]; clips: string[]}
export type SingingView = {
    singers: string[] // the singers of the song, the lead first
    lines: SingingLine[]
    characters: SingingCharacter[]
    beats: {id: string; characterIds: string[]; planned: boolean; clips: string[]}[]
    unplanned: string[] // beats without a shot plan: the next plan run plans them
    audio?: Media // what to listen to a line in: the vocals stem, else the song
}
// a line is sung by `singers` as a whole, or with `parts` by each part's singers from its word on (singers is then ignored)
export type SingingChange = {lines: {line: number; singers: string[]; parts?: SingingPart[]}[]}
export type SingingResult = {
    changed: number[] // the lines that changed
    replanned: string[] // the beats that lost their shot plan
    added: {beat: string; character: string}[] // singers who were not in the beat and are now
    newSingers: string[] // sing now and did not before: every clip they are in changes
    formerSingers: string[] // sang before and no longer do: the same
    staleClips: string[]
}

export type TimingWord = {text: string; start: number; end: number; joined?: boolean; anchor?: boolean; estimated?: boolean; group?: string}
export type TimingLine = {
    line: number
    section: string
    text: string
    words: TimingWord[]
    estimated: boolean // the times are a guess: barely found in the transcript
    byHand: boolean // placed on this page
    adlib?: boolean // not in lyrics.txt: heard by the transcription - a suggestion, sung once taken (off: false)
    wordless?: boolean // a sound sung without words (a shriek): its one word names it
    problem?: string // what is wrong against lyrics.txt: missing words, not placed, there twice (#738)
    unplaced?: boolean // found sung nowhere: its words are only laid out at its place in the lyrics, to be dragged where it is sung
    off?: boolean // left out: heard, but not sung - no clip sings it
    beats: string[] // the beats of the clips it is sung in
}
export type TimingView = {
    duration: number
    lines: TimingLine[]
    cuts: {id: string; start: number; end: number; beat?: string}[] // the clips of the song as the plan cut it
    beats: {id: string; planned: boolean; clips: string[]}[]
    unplanned: string[]
    /** Clips whose request - the prompt - still has other vocals than the timing now says: a line moved since the last plan run. */
    outdated: {clip: string; lines: number[]}[]
    audio?: Media // the vocals stem, else the song
}
/** The lip-sync preview (#1016): the clips of the cut as a dummy singer sings them, and whether each is made from what the project has now. */
export type LipsyncView = {
    clips: {
        id: string
        start: number
        end: number
        /** missing: not rendered; current: made from the prompt, cut, size and audio as they are; outdated: made from another request */
        state: 'missing' | 'current' | 'outdated'
        video?: Media
        /** the dummies it shows, one per shot: 0 or 1 */
        shots: {at: number; dummy: number}[]
    }[]
    settings: {scale: number; dummies: 1 | 2; size?: string}
}
// words: the line's words moved; off: the line left out (true) or sung again (false) - one of the two, or both
// reset: the line as the automatic alignment has it, worked out again from the transcript - what was placed by hand goes
export type TimingChange = {
    // afterLine -1: before the first line. wordless: one word naming a sound sung without words (a shriek), never sung as text
    add?: {afterLine: number; expectedText: string; words: TimingWord[]; wordless?: boolean}
    lines: {
        line: number
        words?: (Pick<TimingWord, 'start' | 'end'> & Partial<Omit<TimingWord, 'start' | 'end'>>)[]
        off?: boolean
        reset?: boolean
        insert?: {at: number; words: TimingWord[]; expected: TimingWord[]}
        /** Confirm a range of saved words. Their text and times guard against applying it to a newer edit. */
        review?: {first: number; words: Pick<TimingWord, 'text' | 'start' | 'end'>[]}
    }[]
}
export type TimingResult = {
    changed: number[] // the lines that moved
    slots: string[] // the clips of the cut whose vocals changed
    replanned: string[] // the beats that lost their shot plan
    staleClips: string[]
    crossing: {line: number; word: string; cut: number}[] // words a cut falls into now: cutting the song again helps
}

////////// RUNS
/** What the page may ask a run for. The server adds what only it sets (a picture's edited prompt, the look stage). */
export type RunRequest =
    | {type: 'clips'; ids: string[]; again?: boolean; preview?: boolean; trial?: boolean}
    | {type: 'direction'; shotId?: string}
    | {type: 'lipsync'; only?: string[]; again?: boolean} // the lip-sync preview of the lyric timing (#1016): bun run lipsync
    | {type: 'look-pictures'}
    | {type: 'choose-look'; look: string} // a music video put into another look: bun run look <id> --look= (#1277)
    | {type: 'make'; stopAt?: string[]; skip?: string[]; auto?: boolean; restart?: boolean} // the whole route to the finished video: bun run make (#1271)
    // pictures rendered again from the plan's prompts - a new sheet from the same anchor, or a new anchor. An edited prompt or an
    // uploaded anchor comes through a route of its own (references/:id/...), never as a path from the page
    // restyle: each anchor drawn again in the project's look (image edit) - the same person or place (#1228)
    | {type: 'pictures'; ids: string[]; again?: boolean; newAnchor?: boolean; restyle?: boolean}
    | {type: 'check-style'} // the pictures not made from their prompts, against the look (#1228): bun run check-style
    | {type: 'adapt-story'; add?: {name: string; role: string}[]; remove?: string[]} // add, remove: a film's roles (#589)
    | {type: 'final'; preview?: boolean}
    | {type: 'plan'; until?: string; redo?: string[]; beats?: string[]; scenes?: string[]; fixScript?: boolean} // beats: a music video's beats whose shots are planned again (#762); scenes: a film's (#836)
    | {type: 'retake'; clip: string; range: string}
    | {type: 'repeat'; command: string}
    | {type: 'next'; command: string}
    | {type: 'leak-scan'}
    | {type: 'check'; ask?: boolean} // a music video's plan and renders checked: bun run check (#1272)
    | {type: 'texture-chains'} // the fine detail along the chains of continuing clips (#836)
    | ({type: 'finish'; from?: string; plain?: boolean} & FinishAsk) // colour and sound of a finished video: bun run finish (#1274)
    | {type: 'export-resolve'} // the cut as a timeline for DaVinci Resolve (#1274)
    | {type: 'check-joins'} // a film: the cuts within a scene, read by a model that sees pictures (#836)
    | {type: 'export'; formats: string[]} // a music video's timeline for a video editor: --export=mlt,openshot (#836)
    | {type: 'export-asset'; asset: string; as?: string}
    // a character's picture replaced in what is planned (#835): bun run replace-character | film:replace-character with its options
    | {type: 'replace-character'; character: string; picture: string; description: string; renderSheet?: boolean}
    // a finished character or place of another music video taken over (#835): bun run import-asset <id> <asset> --from=<project>:<asset>
    | {type: 'import-asset'; asset: string; project: string; from: string; description: 'source' | 'vision' | 'keep'}
    // a prop of the library for a character's prop (#944): bun run import-asset <id> prop <prop> --for=<character>
    | {type: 'import-prop'; prop: string; character: string}
    | {type: 'export-song'; as?: string; name?: string}
    | {type: 'add-view'; location: string; name: string; shows: string}
    | {type: 'refinish'; preset?: string; upscale?: string; size?: string; denoise?: number; fps?: number; finish?: boolean; only?: string[]}
    // the post-work steps: from = the file name of a final video of the project; save = keep the options in its config.json
    // saveDefault = keep them in the settings file, for every project
    | {
          type: 'label'
          from?: string
          marker?: string
          mode?: string
          seconds?: number
          interval?: number
          corner?: string
          size?: number
          margin?: number
          save?: boolean
          saveDefault?: boolean
      }
    | {type: 'intro'; from?: string; file?: string; fade?: number; save?: boolean; saveDefault?: boolean}
    | {type: 'publish-video'; from: string; settings?: {[S in 'label' | 'credits' | 'intro']?: Partial<PostworkView[S]>}}
    // the text fields as the command takes them; extra = the lines of your own, [] = none
    | {
          type: 'credits'
          from?: string
          opening?: boolean
          end?: boolean
          openingSeconds?: number
          endSeconds?: number
          title?: string
          artist?: string
          director?: string
          disclosure?: string
          marker?: string
          extra?: string[]
          hardware?: string
          facts?: boolean
          sound?: string
          save?: boolean
          saveDefault?: boolean
      }
    // the YouTube text of the video chosen (#805): newStory = let the model write the teaser again
    | {
          type: 'description'
          from: string
          story?: boolean
          newStory?: boolean
          facts?: boolean
          hardware?: string
          extra?: string[]
          tags?: string[]
          save?: boolean
          saveDefault?: boolean
      }
export type RunInfo = {
    source: 'here' | 'terminal'
    command: string
    pid: number
    startedAt: string
    running: boolean
    code?: number
}
/** A run asked for while another went on, to start after it - kept in the project's logs/queue.json (#837). */
// files: folders of what the run is given for itself (an edited prompt, an uploaded anchor), kept in the project's logs/queued/<id> until it has run
export type QueuedRun = {id: string; request: {type: string; [field: string]: unknown}; command: string; servers?: string[]; askedAt: string; files?: string[]}
/** A run that ended, from the project's logs/runs.jsonl: its command, how it ended, its log in logs/ (#837). */
export type PastRun = {
    command: string
    startedAt: string
    endedAt?: string
    state: 'running' | 'stopped' | 'failed' | 'finished'
    log?: string
    failure?: string
}
export type RunHistory = {queue: QueuedRun[]; past: PastRun[]}
/** The server-sent events of a run: its log lines from a cursor on, and its state when it changes. */
export type RunLines = {lines: string[]; next: number}

////////// THE SETTINGS OF A PROJECT (config.json)
/** One setting of a project as the page edits it: what it is called, how it is chosen, and what it says. */
export type SettingView = {
    key: string
    label: string
    group:
        | 'Workflows'
        | 'Size'
        | 'Sampling'
        | 'Continuing clips'
        | 'Seed and retries'
        | 'Language model'
        | 'Final video'
        | 'Finish'
        | 'Lip-sync preview'
        | 'Delivery and look'
    /** select: one of `choices`; text: a free value (a size, a ratio, a file name); number: a number, whole unless `step` says otherwise */
    control: 'select' | 'text' | 'number'
    multiline?: boolean
    step?: number
    /** a setting that only does something while this one is on: shown, but not to be changed while it is off */
    needs?: string
    choices?: {value: unknown; label: string}[]
    /** The value that means "not set by you" (-1: the workflow's own, a random seed): the page shows the label, the file keeps the value (#834). */
    auto?: {value: unknown; label: string}
    note: string
    value: unknown // what the project has now: its own, else the default
    default: unknown
    own: boolean // written in config.json
}
export type ConfigView = {settings: SettingView[]}
/** What to change: key to value; `null` takes a key back out of config.json, to its default. */
export type ConfigChange = Record<string, unknown>
export type ConfigImpact = {
    /** What is wrong with the change, in the words of the loader: nothing is written then. */
    problems: string[]
    changed: string[]
    /** Clips and pictures that are rendered now and would be made from another plan, so stale */
    stale: {clips: string[]; pictures: string[]}
    rendered: {clips: number; pictures: number}
    /** What the loader would warn about */
    notes: string[]
}
export type ConfigResult = ConfigImpact & {written: boolean}
