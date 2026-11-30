// Non-interactive helpers shared by tools/init.ts (the wizard) and tools/example.ts (random example projects):
// where a new project's files go and how they're written - projects/<id>/{input/*, config.json}.
import {existsSync, readdirSync, statSync} from 'node:fs'
import {join} from 'node:path'
import type {ProjectConfig} from './config.ts'
import {readSettingsFile, type RenderEngine} from './settings.ts'
import {type InitCast, writeInitCast} from './init-cast.ts'
import {libraryDir} from './library.ts'

export type ProjectSeed = {
    songFile?: string // path to an existing audio file, copied in as input/song.wav, input/song.mp3 or input/song.flac
    idea?: string // input/idea.txt - a song idea for --render=song to write lyrics + generate audio from
    lyrics?: string // input/lyrics.txt
    storyIdea?: string // input/story-idea.txt
    style?: string // input/style.txt - visual style
    musicStyle?: string // input/music-style.txt
    config?: Partial<ProjectConfig>
    cast?: Required<InitCast> // input/cast.json - people and places set before the story (#1252)
}

export function projectDir(id: string) {
    return join('projects', id)
}

export function projectExists(id: string) {
    return existsSync(projectDir(id))
}

/** The project ids in projects/, the most recently changed first (project.json, else the folder itself). */
export function listProjects(): string[] {
    if (!existsSync('projects')) return []
    const changed = (id: string) => {
        const file = join(projectDir(id), 'project.json')
        return statSync(existsSync(file) ? file : projectDir(id)).mtimeMs
    }
    return (
        readdirSync('projects', {withFileTypes: true})
            // a project has its input/ folder or a project.json - other folders (collected logs, …) are not one
            .filter(
                d =>
                    d.isDirectory() &&
                    validProjectId(d.name) &&
                    (existsSync(join(projectDir(d.name), 'input')) || existsSync(join(projectDir(d.name), 'project.json'))),
            )
            .map(d => ({id: d.name, changed: changed(d.name)}))
            .sort((a, b) => b.changed - a.changed)
            .map(d => d.id)
    )
}

// a project id is a directory name and part of the ComfyUI client id - keep it filesystem- and URL-safe
export function validProjectId(id: string) {
    return /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(id)
}

/** Writes a new project's input files and config.json (the keys given and clipPrompt: compact - everything else stays default). */
export async function writeProject(id: string, seed: ProjectSeed) {
    const dir = projectDir(id)
    // first: it checks the library and the pictures before anything is written
    if (seed.cast) writeInitCast(dir, seed.cast, await libraryDir())
    const input = (name: string) => join(dir, 'input', name)
    if (seed.songFile) {
        const ext = seed.songFile.toLowerCase().match(/\.(mp3|flac)$/)?.[1] ?? 'wav'
        await Bun.write(input(`song.${ext}`), Bun.file(seed.songFile))
    }
    if (seed.idea) await Bun.write(input('idea.txt'), seed.idea)
    if (seed.lyrics) await Bun.write(input('lyrics.txt'), seed.lyrics)
    if (seed.storyIdea) await Bun.write(input('story-idea.txt'), seed.storyIdea)
    if (seed.style) await Bun.write(input('style.txt'), seed.style)
    if (seed.musicStyle) await Bun.write(input('music-style.txt'), seed.musicStyle)
    // a new project's clip prompts tell a movement once and name a person once (#824): written into its config, so that projects
    // made before keep "full", the default, and none of their clips turns stale
    // the render engine (#1213): asked or given on the command line, else the one kind of server that is set up - only wan2gp servers
    // make a wan2gp project; with ComfyUI or both kinds the default (comfy) stands
    const engine = seed.config?.renderEngine ?? (await onlyEngine())
    await Bun.write(
        join(dir, 'config.json'),
        JSON.stringify({clipPrompt: 'compact', ...(engine === 'wan2gp' ? {renderEngine: engine} : {}), ...seed.config}, null, 2),
    )
    return dir
}

/** The engine of the render servers in the settings when they are all of one kind, else undefined (none set up, or both kinds). */
export async function onlyEngine(): Promise<RenderEngine | undefined> {
    const entries = (await readSettingsFile()).comfy ?? []
    const kinds = new Set(entries.map(entry => (typeof entry === 'object' && entry.engine === 'wan2gp' ? 'wan2gp' : 'comfy')))
    return kinds.size === 1 ? [...kinds][0] : undefined
}
