import {DELIVERIES, deliveryOf} from '../shared/deliveries.ts'
import {lookOf} from './looks.ts'
import {existsSync, statSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {languageName, type ProjectConfig, type SingerVoice} from './config.ts'
import type {RenderEngine} from './settings.ts'
import {projectExists, type ProjectSeed, validProjectId} from './project-setup.ts'
import {CAST_OPTIONS, CAST_USAGE, castOfOptions, setCast} from './init-cast.ts'

// A music-video project made by options instead of questions (#827): for a script, and for the workspace, which starts commands
// with no terminal to ask in. The wizard of tools/init.ts stays for a person at a terminal; both write through writeProject.

export const INIT_USAGE =
    'usage: bun run init [project-id]   (asks the rest)\n' +
    '       bun run init <project-id> --song=<file> | --idea=<text|file> | --library-song=<song-id> [--lyrics=<text|file>] [--story-idea=<text|file>] [--style=<text|file>] [--music-style=<text|file>] [--singers=auto|<name>,<name>] [--voice=auto|female|male|mixed] [--song-length=<seconds>] [--language=en] [--engine=comfy|wan2gp] [--delivery=auto|<id>] [--look=<id>] ' +
    CAST_USAGE +
    '   (asks nothing)'

/** The options that make init ask nothing: with one of them given, every answer comes from the command line. */
const OPTIONS = [
    'song',
    'idea',
    'library-song',
    'lyrics',
    'story-idea',
    'style',
    'music-style',
    'singers',
    'voice',
    'song-length',
    'language',
    'engine',
    'delivery',
    'look',
] as const

// librarySong: a song of the library (lib/song-library.ts) - its audio, lyrics, stems and timing are taken over by tools/init.ts (#835)
export type InitOptions = {id: string; seed: ProjectSeed; librarySong?: string}

/** A value that names a file is the file's text, anything else is the text itself. */
async function textOf(value: string | undefined): Promise<string | undefined> {
    if (value === undefined) return undefined
    const text = existsSync(value) && statSync(value).isFile() ? await Bun.file(value).text() : value
    return text.trim() || undefined
}

/**
 * What the command line asks a new project to be, or undefined when it has none of the options - then the wizard asks.
 * Throws with what is missing or wrong, in the words of the usage.
 */
export async function initOptions(argv: string[]): Promise<InitOptions | undefined> {
    const {values, positionals} = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {...Object.fromEntries(OPTIONS.map(name => [name, {type: 'string' as const}])), ...CAST_OPTIONS},
    })
    const given = values as Partial<Record<(typeof OPTIONS)[number], string>>
    // the people and places set before the story (#1252)
    const cast = castOfOptions(values as {character?: string[]; location?: string[]})
    if (!OPTIONS.some(name => given[name] !== undefined) && !cast.characters.length && !cast.locations.length) return undefined

    const [id, ...more] = positionals
    if (!id) throw new Error('the project id comes first: bun run init <project-id> --song=… | --idea=…')
    if (more.length) throw new Error(`one project id, got ${positionals.join(', ')}`)
    if (!validProjectId(id)) throw new Error(`"${id}" is not a project id - lowercase letters, digits and "-" only`)
    if (projectExists(id)) throw new Error(`projects/${id}/ is there already - another id, or change that project`)

    const voice = given.voice as SingerVoice | undefined
    if (voice !== undefined && !['auto', 'female', 'male', 'mixed'].includes(voice)) throw new Error(`--voice: auto, female, male or mixed, got "${voice}"`)
    const songLength = given['song-length'] === undefined ? undefined : Number(given['song-length'])
    if (songLength !== undefined && !(Number.isFinite(songLength) && songLength > 0))
        throw new Error(`--song-length: seconds, a positive number, got "${given['song-length']}"`)
    const engine = given.engine as RenderEngine | undefined
    if (engine !== undefined && engine !== 'comfy' && engine !== 'wan2gp') throw new Error(`--engine: comfy or wan2gp, got "${engine}"`)
    if (given.song !== undefined && (!existsSync(given.song) || !statSync(given.song).isFile())) throw new Error(`--song: no file ${given.song}`)
    // how the video tells its story and how it looks (#1277) - checked before anything is written
    if (given.delivery !== undefined && given.delivery !== 'auto' && !deliveryOf(given.delivery))
        throw new Error(`--delivery: auto or ${DELIVERIES.map(d => d.id).join(', ')}, got "${given.delivery}"`)
    if (given.look !== undefined) await lookOf(given.look)
    const chosen: Partial<ProjectConfig> = {...(given.delivery ? {delivery: given.delivery} : {}), ...(given.look ? {look: given.look} : {})}
    if (given.song !== undefined && !/\.(wav|mp3|flac)$/i.test(given.song)) throw new Error(`--song: a .wav, .mp3 or .flac file, got ${given.song}`)
    const [idea, lyrics, storyIdea, style, musicStyle] = await Promise.all([
        textOf(given.idea),
        textOf(given.lyrics),
        textOf(given['story-idea']),
        textOf(given.style),
        textOf(given['music-style']),
    ])
    if (given.song && idea) throw new Error('--song and --idea: a song you have, or an idea to make one from - not both')
    // a song of the library brings its lyrics and their timing: the story is planned from them
    const librarySong = given['library-song']?.trim()
    if (librarySong !== undefined) {
        if (given.song || idea) throw new Error('--library-song is the song: no --song or --idea with it')
        if (lyrics) throw new Error('--library-song brings its own lyrics - no --lyrics with it')
        if (!/^[a-z0-9][a-z0-9-]*$/.test(librarySong)) throw new Error(`--library-song: a song id of the library, got "${librarySong}"`)
        const singers = given.singers
            ?.split(',')
            .map(name => name.trim())
            .filter(Boolean)
        const config: Partial<ProjectConfig> = {
            ...chosen,
            ...(singers?.length ? {singers} : {}),
            ...(given.language ? {lyricsLanguage: given.language} : {}),
            ...(voice ? {singerVoice: voice} : {}),
            ...(engine ? {renderEngine: engine} : {}),
        }
        return {id, seed: {storyIdea, style, config, ...setCast(cast)}, librarySong}
    }
    // a song needs words to plan a story from; an idea writes its own lyrics
    if (!idea && !lyrics && !storyIdea)
        throw new Error(
            given.song
                ? '--song needs --lyrics and/or --story-idea: the story is planned from them'
                : 'a song (--song with --lyrics and/or --story-idea), or an idea to make one from (--idea)',
        )
    const singers = given.singers
        ?.split(',')
        .map(name => name.trim())
        .filter(Boolean)
    if (singers?.length && !lyrics && !idea) throw new Error('--singers needs sung lines: --lyrics, or --idea to write them')
    if (given.language !== undefined && !languageName(given.language)) throw new Error(`--language: a language code like "en" or "de", got "${given.language}"`)
    const config: Partial<ProjectConfig> = {
        ...chosen,
        ...(singers?.length ? {singers} : {}),
        ...(given.language ? {lyricsLanguage: given.language} : {}),
        ...(voice ? {singerVoice: voice} : {}),
        ...(songLength && !given.song ? {songDuration: songLength} : {}),
        ...(engine ? {renderEngine: engine} : {}),
    }
    return {id, seed: {songFile: given.song, idea, lyrics, storyIdea, style, musicStyle, config, ...setCast(cast)}}
}
