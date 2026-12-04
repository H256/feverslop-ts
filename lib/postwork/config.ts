import {existsSync} from 'node:fs'
import {isAbsolute, join} from 'node:path'

// The settings of the post-work steps (docs/postwork.md): optional steps on a finished video, each a command of its own that
// reads one final video and writes a new one next to it - nothing of the project is rendered again.
// Where they come from, the later one winning field by field: the defaults below, "postwork" in the settings file (the same
// for every project: a marker, a channel name), "postwork" in the project's config.json (this project), the options of
// the command. A command keeps what it was given in the project's config.json, always; `--save-default` also in the
// settings file.

export const CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'] as const
export type Corner = (typeof CORNERS)[number]
// credits: only at the start (the light regime of an artistic or fictional work), interval: at the start and again every
// `interval` seconds, always: the whole video
export const LABEL_MODES = ['credits', 'interval', 'always'] as const
export type LabelMode = (typeof LABEL_MODES)[number]

/** The marker over the video (bun run label, #607). */
export type LabelSettings = {
    marker: string // a preset (assets/eu-ai-icons/<name>.png: generated-white, basic-black50, ...) or the path of a PNG
    mode: LabelMode
    seconds: number // how long it is shown at a time (credits, interval)
    interval: number // interval: seconds from one showing to the next
    corner: Corner
    size: number // the marker's height in % of the video's height
    margin: number // its distance from the edges in % of the video's height
}

/** A clip in front of the video (bun run intro, #608): a logo, a channel ident, a title card. */
export type IntroSettings = {
    file: string // the path of the clip, absolute or relative to the project - '' = input/intro.<mp4|mov|mkv|webm> of the project
    fade: number // seconds the intro fades into the video, picture and sound - 0 = a hard cut
}

/**
 * A title card before the video and scrolling credits after it (bun run credits, #609). The facts - the language model, the
 * models of the workflows the project was rendered with, the graphics cards of the ComfyUI servers - are collected by
 * code, never written by a model; what is not known is left out.
 */
export type CreditsSettings = {
    opening: boolean // the title card before the video
    end: boolean // the scrolling credits after it
    openingSeconds: number
    endSeconds: number // 0 = from the number of lines, about 1.5 s each
    title: string // '' = the project's: a film's title, a music video's id
    artist: string // a music video: who sings or plays it - '' = none
    director: string // a film: who made it - '' = none
    artistLabel: string // the words before the artist: "by"
    directorLabel: string // ... before the director: "Directed by"
    disclosure: string // the line on the title card and at the end of the credits - '' = none
    marker: string // a marker on the title card: a preset of the AI marker or the path of a PNG - '' = none
    extra: string[] // lines of your own in the credits: thanks, links, a channel
    hardware: string // a note of your own on the hardware, after the cards the servers report: "LLM: Strix Halo, 128 GB"
    facts: boolean // the facts collected: language model, models, graphics cards, software
    sound: string // the path of a sound file under the end credits, faded out - '' = silence
    font: string // the path of a .ttf or .otf - '' = Lato (assets/fonts/)
}

/**
 * The text for publishing a finished video on YouTube (bun run description, #805): a file next to the video, pasted by hand.
 * What it was made with and how long it took is collected by code, as the credits do; only the story teaser is written by a
 * model.
 */
export type DescriptionSettings = {
    about: string // the paragraph on FeverSlop TS and that it is AI-generated - '' = the built-in one (lib/postwork/description.ts)
    story: boolean // a short teaser of the story, written by the language model from the project's summary
    facts: boolean // how it was made: hardware, models, measured time per phase, the video itself
    hardware: string // your own words after the graphics cards - '' = the credits' hardware
    extra: string[] // lines of your own at the end: links, thanks, a channel
    tags: string[] // hashtags, without the # - the first three show above the title on YouTube
}

/**
 * The sound of a finished video (bun run finish, #1274). In a music video the song is the track and its timing never moves; in a
 * film the clips' own sound is, and music of one's own lies under it.
 */
export type MixSettings = {
    musicVolume: number // the song (a music video) or the music file (a film), 1 = as it is
    clipVolume: number // -1 = as the video has it (a music video: none, a film: 1); the clips' own sound, under a music video's song
    music: string // a film: a music file under the whole of it - '' = none
    musicOffset: number // a film: the seconds into the film its music begins
    fadeIn: number // seconds the sound comes in at the start
    fadeOut: number // seconds it goes at the end
    duck: boolean // the music gets quieter while the voice sounds: a film's clips, a music video's extra sounds
    sounds: string[] // extra sounds: "<file>@<seconds>" or "<file>@<seconds>@<volume>"
}

export type PostworkSettings = {label: LabelSettings; intro: IntroSettings; credits: CreditsSettings; description: DescriptionSettings; mix: MixSettings}
export type PostworkStep = keyof PostworkSettings

export const POSTWORK_DEFAULTS: PostworkSettings = {
    label: {marker: 'generated-white50', mode: 'credits', seconds: 5, interval: 60, corner: 'top-right', size: 6, margin: 3},
    intro: {file: '', fade: 0},
    credits: {
        opening: true,
        end: true,
        openingSeconds: 4,
        endSeconds: 0,
        title: '',
        artist: '',
        director: '',
        artistLabel: 'by',
        directorLabel: 'Directed by',
        disclosure: 'Contains AI-generated content',
        marker: '',
        extra: [],
        hardware: '',
        facts: true,
        sound: '',
        font: '',
    },
    description: {about: '', story: true, facts: true, hardware: '', extra: [], tags: ['AIgenerated', 'feverslop', 'AIvideo']},
    mix: {musicVolume: 1, clipVolume: -1, music: '', musicOffset: 0, fadeIn: 0, fadeOut: 0, duck: false, sounds: []},
}
export const POSTWORK_STEPS = Object.keys(POSTWORK_DEFAULTS) as PostworkStep[]

const ICONS = join(import.meta.dir, '..', '..', 'assets', 'eu-ai-icons')
export const MARKER_PRESETS = ['generated', 'modified', 'basic'].flatMap(icon => ['white', 'white50', 'black', 'black50'].map(variant => `${icon}-${variant}`))
const isPreset = (marker: string) => MARKER_PRESETS.includes(marker)

/** The PNG of a marker: a preset from assets/eu-ai-icons/, else a path - relative to the project. Throws when there is no such file. */
export const INTRO_EXTENSIONS = ['mp4', 'mov', 'mkv', 'webm']

/** The clip of an intro: the path given - absolute, or relative to the project - else input/intro.<ext> of the project. Throws when there is none. */
export function introFile(file: string, projectDir: string): string {
    if (!file.trim()) {
        const found = INTRO_EXTENSIONS.map(ext => join(projectDir, 'input', `intro.${ext}`)).find(f => existsSync(f))
        if (!found) throw new Error(`no intro: put one at input/intro.mp4 (.mov, .mkv, .webm) of the project, or give its path with --file=`)
        return found
    }
    const path = isAbsolute(file) ? file : join(projectDir, file)
    if (!existsSync(path)) throw new Error(`intro: no file ${file} - the path of a video, absolute or relative to the project`)
    return path
}

export function markerFile(marker: string, projectDir: string): string {
    const file = isPreset(marker) ? join(ICONS, `${marker}.png`) : isAbsolute(marker) ? marker : join(projectDir, marker)
    if (!/\.png$/i.test(file)) throw new Error(`marker: ${marker} is no PNG - ffmpeg reads a PNG with its transparency; an SVG would need librsvg`)
    if (!existsSync(file))
        throw new Error(`marker: no file ${marker} - a preset (${MARKER_PRESETS.join(', ')}) or the path of a PNG, absolute or relative to the project`)
    return file
}

type Check = (value: unknown) => string | undefined
const number =
    (min: number, max: number, what: string): Check =>
    value =>
        typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? undefined : `must be ${what}, got ${JSON.stringify(value)}`
const oneOf =
    (values: readonly string[]): Check =>
    value =>
        typeof value === 'string' && values.includes(value) ? undefined : `must be one of ${values.join(', ')}, got ${JSON.stringify(value)}`

const yesNo: Check = value => (typeof value === 'boolean' ? undefined : `must be true or false, got ${JSON.stringify(value)}`)
// one line of text: no line breaks (a line of its own is a line of the list)
const line: Check = value => (typeof value === 'string' && !/[\n\r\0]/.test(value) ? undefined : `must be one line of text, got ${JSON.stringify(value)}`)

/** "<file>@<seconds>[@<volume>]" - undefined for anything else. */
export function parseSound(text: string): {file: string; at: number; volume: number} | undefined {
    const match = /^(.+?)@(\d+(?:\.\d+)?)(?:@(\d+(?:\.\d+)?))?$/.exec(text)
    return match ? {file: match[1]!, at: Number(match[2]), volume: match[3] === undefined ? 1 : Number(match[3])} : undefined
}

const CHECKS: {[S in PostworkStep]: {[K in keyof PostworkSettings[S]]: Check}} = {
    label: {
        marker: value =>
            typeof value === 'string' && value.trim()
                ? undefined
                : `must be a preset like "generated-white" or the path of a PNG, got ${JSON.stringify(value)}`,
        mode: oneOf(LABEL_MODES),
        seconds: number(0.5, 600, 'a number of seconds from 0.5 to 600'),
        interval: number(5, 3600, 'a number of seconds from 5 to 3600'),
        corner: oneOf(CORNERS),
        size: number(1, 50, 'a percentage of the video height from 1 to 50'),
        margin: number(0, 30, 'a percentage of the video height from 0 to 30'),
    },
    intro: {
        file: value =>
            typeof value === 'string' ? undefined : `must be the path of a video, or "" for input/intro.mp4 of the project, got ${JSON.stringify(value)}`,
        fade: number(0, 10, 'a number of seconds from 0 (a hard cut) to 10'),
    },
    credits: {
        opening: yesNo,
        end: yesNo,
        facts: yesNo,
        openingSeconds: number(1, 30, 'a number of seconds from 1 to 30'),
        endSeconds: number(0, 600, 'a number of seconds up to 600, or 0 for as many as the lines need'),
        title: line,
        artist: line,
        director: line,
        artistLabel: line,
        directorLabel: line,
        disclosure: line,
        marker: line,
        hardware: line,
        sound: line,
        font: line,
        extra: value =>
            Array.isArray(value) && value.every(v => !line(v)) ? undefined : `must be a list of lines like ["Thanks to ..."], got ${JSON.stringify(value)}`,
    },
    mix: {
        musicVolume: number(0, 4, 'a volume from 0 to 4, 1 = as it is'),
        clipVolume: number(-1, 4, 'a volume from 0 to 4, or -1 for as the video has it'),
        music: line,
        musicOffset: number(0, 36000, 'a number of seconds'),
        fadeIn: number(0, 60, 'a number of seconds up to 60'),
        fadeOut: number(0, 60, 'a number of seconds up to 60'),
        duck: yesNo,
        sounds: value =>
            Array.isArray(value) && value.every(v => typeof v === 'string' && !line(v) && parseSound(v))
                ? undefined
                : `must be a list like ["input/bell.wav@12.5", "input/voice.wav@40@0.8"], got ${JSON.stringify(value)}`,
    },
    description: {
        about: value => (typeof value === 'string' && !value.includes('\0') ? undefined : `must be text (line breaks allowed), got ${JSON.stringify(value)}`),
        story: yesNo,
        facts: yesNo,
        hardware: line,
        extra: value =>
            Array.isArray(value) && value.every(v => !line(v)) ? undefined : `must be a list of lines like ["youtube.com/@me"], got ${JSON.stringify(value)}`,
        tags: value =>
            Array.isArray(value) && value.every(v => typeof v === 'string' && /^[\p{L}\p{N}_]+$/u.test(v))
                ? undefined
                : `must be a list of hashtags without # and spaces, like ["AIgenerated"], got ${JSON.stringify(value)}`,
    },
}

/** What is wrong with a "postwork" object of a settings file or a config.json - only the fields it has are checked - or undefined. */
export function postworkProblem(raw: unknown): string | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return `postwork must be an object like {"label": {"marker": "generated-white"}}, got ${JSON.stringify(raw)}`
    for (const [step, values] of Object.entries(raw)) {
        const checks = CHECKS[step as PostworkStep] as Record<string, Check> | undefined
        if (!checks) return `postwork.${step}: no such step - the steps are ${POSTWORK_STEPS.join(', ')}`
        if (!values || typeof values !== 'object' || Array.isArray(values)) return `postwork.${step} must be an object, got ${JSON.stringify(values)}`
        for (const [key, value] of Object.entries(values)) {
            const check = checks[key]
            if (!check) return `postwork.${step}.${key}: no such setting - known are ${Object.keys(checks).join(', ')}`
            const wrong = check(value)
            if (wrong) return `postwork.${step}.${key} ${wrong}`
        }
    }
    return undefined
}
