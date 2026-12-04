import {rmSync} from 'node:fs'
import {join} from 'node:path'
import {uploadedCastFolder, uploadedSongFolder} from './upload.ts'
import {validProjectId} from '../project-setup.ts'
import type {NewCastRef, NewFilm, NewProject} from '../../shared/workspace.ts'

// A new music video from the workspace (#831): the page's form becomes the options of `bun run init`, which asks nothing when it is
// given them (lib/init-options.ts) - the same command as in the terminal, CLI first. It only writes the project's folder, in an
// instant, so it is waited for and answered, not followed as a run.

const ROOT = join(import.meta.dir, '..', '..')
// what the page may say: text fields, each an option of the command
const FIELDS = {
    song: 'song',
    idea: 'idea',
    librarySong: 'library-song',
    lyrics: 'lyrics',
    storyIdea: 'story-idea',
    style: 'style',
    musicStyle: 'music-style',
    singers: 'singers',
    voice: 'voice',
    songLength: 'song-length',
    language: 'language',
    delivery: 'delivery',
    look: 'look',
} as const

/** The people and places set in the form (#1252): `--character=<name>=<source>[=<description>]`, `--location=…`. Throws on what is no usable value. */
export function castArgs(cast: NewCastRef[] | undefined): string[] {
    if (cast === undefined) return []
    if (!Array.isArray(cast) || cast.length > 50) throw new Error('cast: a list of people and places')
    return cast.map(ref => {
        if (ref?.kind !== 'character' && ref?.kind !== 'location') throw new Error('cast: a character or a location')
        const text = (value: unknown, what: string, required: boolean) => {
            if (value === undefined && !required) return ''
            if (typeof value !== 'string' || value.includes('\0') || value.length > 10_000 || (required && !value.trim())) throw new Error(`cast: ${what}`)
            return value.trim()
        }
        const name = text(ref.name, 'the name of each', true)
        const source = text(ref.source, `a library ${ref.kind} or a picture for ${name}`, true)
        // "=" divides the parts of the option: a name or a path with one would be read wrong
        if (name.includes('=') || source.includes('=')) throw new Error(`cast: no "=" in the name or the picture of ${name}`)
        const description = text(ref.description, `the description of ${name}`, false)
        return `--${ref.kind}=${name}=${source}${description ? `=${description}` : ''}`
    })
}

/** The folders of the pictures the form sent for the cast: they go once the project has its copies. */
const dropCastUploads = (cast: NewCastRef[] | undefined) => {
    for (const ref of cast ?? []) {
        const folder = typeof ref.source === 'string' ? uploadedCastFolder(ref.source) : undefined
        if (folder) rmSync(folder, {recursive: true, force: true})
    }
}

/** The arguments of `bun run init` a request of the page comes to. Throws on what is no usable value. */
export function initArgs(request: NewProject): string[] {
    if (typeof request.id !== 'string' || !validProjectId(request.id)) throw new Error('the id of a project: lowercase letters, digits and "-"')
    const args = [request.id]
    for (const [field, option] of Object.entries(FIELDS) as [keyof typeof FIELDS, string][]) {
        const value = request[field]
        if (value === undefined || value === '') continue
        if (typeof value !== 'string' || value.includes('\0') || value.length > 100_000) throw new Error(`${option}: a text`)
        // the song is a file on this machine (the page and the server are the same machine); everything else is the text itself
        if (!value.trim()) continue
        args.push(`--${option}=${field === 'song' ? value.trim() : value}`)
    }
    if (args.length === 1) throw new Error('a song with its lyrics or a story idea, or an idea to make a song from')
    return [...args, ...castArgs(request.cast)]
}

/** What the command said was wrong, from its output: the line after its heading. */
export function saidWrong(output: string): string {
    const lines = output
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
    const at = lines.findIndex(line => /BAD USAGE|FAILED|Failed/.test(line))
    const said = at < 0 ? lines.at(-1) : lines[at]!.replace(/^.*?(BAD USAGE|FAILED|✗ Failed)\s*/, '') || lines[at + 1]
    return said || 'the project could not be created'
}

/** Runs `bun run init <id> …` and answers with the id, or throws with what the command said. */
export async function createProject(request: NewProject, root = ROOT): Promise<{id: string}> {
    const proc = Bun.spawn(['bun', join(root, 'tools', 'init.ts'), ...initArgs(request)], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0', FEVERSLOP_QUIET: ''},
    })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    if (code !== 0) throw new Error(saidWrong(`${out}\n${err}`))
    // a song sent from the page (#939) is in the project now: its folder goes
    const uploaded = typeof request.song === 'string' ? uploadedSongFolder(request.song.trim()) : undefined
    if (uploaded) rmSync(uploaded, {recursive: true, force: true})
    dropCastUploads(request.cast)
    return {id: request.id}
}

/** The arguments of `bun run film:init` a request of the page comes to (#831). Throws on what is no usable value. */
export function filmInitArgs(request: NewFilm): string[] {
    if (typeof request.id !== 'string' || !validProjectId(request.id)) throw new Error('the id of a film: lowercase letters, digits and "-"')
    const args = [request.id]
    for (const field of ['idea', 'screenplay', 'style', 'length', 'language'] as const) {
        const value = request[field]
        if (value === undefined || value === '') continue
        if (typeof value !== 'string' || value.includes(String.fromCharCode(0)) || value.length > 200_000) throw new Error(`${field}: a text`)
        if (value.trim()) args.push(`--${field}=${value}`)
    }
    if (!args.some(arg => arg.startsWith('--idea=') || arg.startsWith('--screenplay='))) throw new Error('a story idea or a screenplay')
    return [...args, ...castArgs(request.cast)]
}

/** Runs `bun run film:init <id> …` and answers with the id, or throws with what the command said. */
export async function createFilm(request: NewFilm, root = ROOT): Promise<{id: string}> {
    const proc = Bun.spawn(['bun', join(root, 'tools', 'film-init.ts'), ...filmInitArgs(request)], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0', FEVERSLOP_QUIET: ''},
    })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    if (code !== 0) throw new Error(saidWrong(`${out}${err}`))
    dropCastUploads(request.cast)
    return {id: request.id}
}
