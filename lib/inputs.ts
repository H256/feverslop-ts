import {existsSync} from 'node:fs'
import {join} from 'node:path'
import type {ProjectConfig} from './config.ts'
import type {Project, StepName, TrackedInput} from './project.ts'

// The inputs of a project whose change redoes steps - the files in input/ and the settings of config.json that steps are
// built on, each with the steps it redoes. One place for index.ts (which redoes them) and bun run status (which only says so).

/** An input file's text, trimmed - '' when there is none. */
export async function readInputFile(file: string) {
    return existsSync(file) ? (await Bun.file(file).text()).trim() : ''
}

/** input/<name> of a project or a film, trimmed - '' when there is none. */
export const readInput = (dir: string, name: string) => readInputFile(join(dir, 'input', name))

/** The song a project uses: input/song.wav, else a hand-supplied input/song.mp3 or song.flac - song.wav when there is none (yet). */
export function songFileOf(dir: string) {
    const wav = join(dir, 'input', 'song.wav')
    const mp3 = join(dir, 'input', 'song.mp3')
    const flac = join(dir, 'input', 'song.flac')
    return existsSync(wav) ? wav : existsSync(mp3) ? mp3 : existsSync(flac) ? flac : wav
}

export async function projectInputs(dir: string, config: ProjectConfig): Promise<Record<string, TrackedInput>> {
    const songFile = songFileOf(dir)
    return {
        // no "assumed" for these three - unlike the ones below, they never existed before this feature, so there is
        // no old project to treat as unchanged; on a real first run "previous" is simply undefined and nothing redoes
        'idea.txt': {value: await readInput(dir, 'idea.txt'), steps: ['songStyle']},
        'music-style.txt': {value: await readInput(dir, 'music-style.txt'), steps: ['songStyle']},
        'song.wav': {value: existsSync(songFile) ? await Bun.file(songFile).bytes() : '', steps: ['music', 'stems']},
        'lyrics.txt': {value: await readInput(dir, 'lyrics.txt'), steps: ['story', 'transcript', 'singing', 'songStyle']},
        'story-idea.txt': {value: await readInput(dir, 'story-idea.txt'), steps: ['story']},
        'style.txt': {value: await readInput(dir, 'style.txt'), steps: ['lookBrief'], assumed: ''},
        singers: {value: JSON.stringify(config.singers), steps: ['singing'], assumed: '[]'},
        singerVoice: {value: config.singerVoice, steps: ['story', 'songStyle'], assumed: 'auto'},
        lyricsLanguage: {value: config.lyricsLanguage, steps: ['transcript'], assumed: 'en'},
        // which beats run on without a cut changes what their shots have to tell
        // assumed: what a project recorded before the default became "never" ran with - so it is not redone by the new default alone
        continuity: {value: config.continuity, steps: ['blocking'], assumed: 'auto'},
        // the choice of views is made again when the mode changes - it is only made at all with "auto"
        locationView: {value: String(config.sequenceSheets ? config.locationView : -1), steps: ['shotViews'], assumed: '-1'},
        // fight beats cut into one-bar pieces change how many shots a beat has
        fightClips: {value: String(config.fightClips), steps: ['blocking'], assumed: 'false'},
        // a silent lead-in or tail cut off into a clip of its own changes the clips
        // assumed: the default - a project made before is not cut anew by the new setting alone
        vocalGap: {value: String(config.vocalGap), steps: ['timeline'], assumed: '1.5'},
        // the props as things of their own, and the looks of the cast and the places drawn with or without them - a project made
        // before has it off
        propPictures: {value: String(config.propPictures), steps: ['props', 'characterLooks', 'locationLooks'], assumed: 'false'},
    }
}

/** The stems whose files are not all there any more - they are separated again. The run, the dry run and the status ask this (#1150). */
export const lostStems = (project: {dir: string; data: Project}) =>
    (['stems', 'instrumentStems'] as const).filter(
        step => project.data[step] && Object.values(project.data[step]!).some(file => !existsSync(join(project.dir, file))),
    )

/** Whether the pipeline runs a step at all for this project - the others are not missing, they are not used. */
export function stepUsed(step: StepName, dir: string, data: Project, config: ProjectConfig): boolean {
    const props = new Set((data.cast?.characters ?? []).flatMap(c => (c.propStem ? [c.propStem] : [])))
    switch (step) {
        // a song from lyrics of your own has no idea.txt - its style is there once it was written
        case 'songStyle':
            return existsSync(join(dir, 'input', 'idea.txt')) || data.songStyle !== undefined
        case 'stems':
        case 'transcript':
        case 'lyricsTiming':
            return config.alignLyrics
        // a song separated into all six stems has guitar and piano already
        case 'instrumentStems':
            return config.alignLyrics && (['guitar', 'piano'] as const).some(name => props.has(name) && !data.stems?.[name])
        case 'propActivity':
            return config.alignLyrics && props.size > 0
        // made when the shots are planned: shots planned before the step existed keep the activity they were cut by
        case 'shotActivity':
            return config.alignLyrics && props.size > 0 && (data.shotActivity !== undefined || data.shotMoments === undefined)
        case 'props':
            return config.propPictures && (data.cast?.characters ?? []).some(c => c.prop)
        case 'singing':
            return config.singers.length > 0
        case 'shotViews':
            return config.sequenceSheets && config.locationView === 'auto'
        // made only when the shots are planned: shots planned before the step existed stay without it
        case 'blocking':
            return data.blocking !== undefined || data.shotMoments === undefined
        // asked only for a wan2gp project (lib/pipeline/wan2gp-prompts.ts): on ComfyUI it is never made, so it never counts as missing
        case 'wan2gpPrompts':
            return config.renderEngine === 'wan2gp'
        case 'characterLookVariants':
        case 'characterDescriptionVariants':
            return (data.cast?.characters ?? []).some(c => c.isGroup && !c.alike)
        default:
            return true
    }
}
