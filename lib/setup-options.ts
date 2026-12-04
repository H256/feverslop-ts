import type {SetupView} from '../shared/workspace.ts'
import {type ComfyEntry, loadSettings, maskSecret, normalizeUrl, parseComfyEntries, type SettingsFile, settingsPath} from './settings.ts'

// The settings changed by options instead of questions (#827): for a script, and for the workspace's Machine panel, which has no
// terminal to ask in. The wizard of tools/setup.ts stays for a person at a terminal; both write the same settings file.

export type SetupOptions = {
    url?: string
    key?: string // "-" takes it out
    model?: string // "-" takes it out: the server's only model
    parallel?: string
    off?: boolean // vision: the text model describes pictures again
    add?: string // render (comfy): a server's URL
    name?: string
    token?: string
    engine?: string // render: what renders there, "comfy" (the default) or "wan2gp" (#1204)
    remove?: string // render (comfy): a server by its name or URL
    set?: string // render: a server by its name or URL whose model folder or companion is set (#1270)
    'models-dir'?: string // render --set: its models/ folder, writable from here - "-" takes it out
    companion?: string // render --set: the URL of the companion service next to it - "-" takes it out
    'companion-token'?: string
}
export const SETUP_OPTIONS = [
    'url',
    'key',
    'model',
    'parallel',
    'add',
    'name',
    'token',
    'engine',
    'remove',
    'set',
    'models-dir',
    'companion',
    'companion-token',
] as const

/** Whether the command line changes anything - else the wizard asks. */
export const givesSetup = (options: SetupOptions) => SETUP_OPTIONS.some(name => options[name] !== undefined) || !!options.off

const keyOf = (given: string | undefined, current: string | undefined) => (given === '-' ? undefined : (given ?? current))

/**
 * The settings file with the change of `command` (llm, vision, comfy) put in, and what changed in words. Throws with what is wrong,
 * in the words of the options. Nothing is written here.
 */
export function changeSettings(file: SettingsFile, command: string, options: SetupOptions): {file: SettingsFile; said: string[]} {
    const next: SettingsFile = structuredClone(file)
    const said: string[] = []
    if (command === 'llm') {
        const url = options.url !== undefined ? normalizeUrl(options.url, '--url') : next.llm?.url
        if (!url) throw new Error('--url: the LLM server, like http://localhost:8080/v1')
        const parallel = options.parallel !== undefined ? Number(options.parallel) : next.llm?.parallel
        if (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1))
            throw new Error(`--parallel: a whole number from 1, got "${options.parallel}"`)
        const apiKey = keyOf(options.key, next.llm?.apiKey)
        const model = keyOf(options.model, next.llm?.model)
        next.llm = {
            url,
            ...(apiKey ? {apiKey} : {}),
            ...(model ? {model} : {}),
            ...(parallel ? {parallel} : {}),
            ...(next.llm?.vision ? {vision: next.llm.vision} : {}),
        }
        said.push(
            `LLM server ${url}${model ? `, model ${model}` : ''}${apiKey ? ', with a key' : ''}${parallel && parallel > 1 ? `, ${parallel} calls at once` : ''}`,
        )
        return {file: next, said}
    }
    if (command === 'vision') {
        if (options.off) {
            if (next.llm?.vision) delete next.llm.vision
            said.push('Pictures are described by the text model')
            return {file: next, said}
        }
        const current = next.llm?.vision ?? {}
        const url = options.url === '-' ? undefined : options.url !== undefined ? normalizeUrl(options.url, '--url') : current.url
        const apiKey = keyOf(options.key, current.apiKey)
        const model = keyOf(options.model, current.model)
        if (!url && !model) throw new Error('--url and/or --model: a server or a model of the text server for describing pictures - or --off')
        next.llm = {...next.llm, vision: {...(url ? {url} : {}), ...(apiKey ? {apiKey} : {}), ...(model ? {model} : {})}}
        said.push(`Pictures described by ${model ?? "the server's only model"} on ${url ?? 'the text server'}`)
        return {file: next, said}
    }
    // the render servers - ComfyUI and wan2gp (#1204); "comfy" is the name they had before
    if (command === 'render' || command === 'comfy') {
        const entries: ComfyEntry[] = [...(next.comfy ?? [])]
        const urlOf = (entry: ComfyEntry) => (typeof entry === 'string' ? entry : entry.url)
        if (options.remove !== undefined) {
            const servers = entries.length ? parseComfyEntries(entries, 'comfy') : []
            const at = servers.findIndex(s => s.name === options.remove || s.url === normalizeUrl(options.remove!, '--remove'))
            if (at < 0) throw new Error(`--remove: no server "${options.remove}" - ${servers.map(s => s.name).join(', ') || 'none saved'}`)
            entries.splice(at, 1)
            said.push(`Removed ${servers[at]!.name}`)
        }
        if (options.add !== undefined) {
            const url = normalizeUrl(options.add, '--add')
            if (entries.some(entry => normalizeUrl(urlOf(entry), 'comfy') === url)) throw new Error(`--add: ${url} is there already`)
            if (options.engine !== undefined && options.engine !== 'comfy' && options.engine !== 'wan2gp')
                throw new Error(`--engine: "comfy" or "wan2gp", not "${options.engine}"`)
            const wan2gp = options.engine === 'wan2gp'
            entries.push(
                options.name || options.token || wan2gp
                    ? {
                          url,
                          ...(options.name ? {name: options.name} : {}),
                          ...(options.token ? {token: options.token} : {}),
                          ...(wan2gp ? {engine: 'wan2gp' as const} : {}),
                      }
                    : url,
            )
            said.push(`Added ${options.name ?? url}`)
        }
        if (options.set !== undefined) {
            const servers = entries.length ? parseComfyEntries(entries, 'comfy') : []
            const at = servers.findIndex(s => s.name === options.set || s.url === normalizeUrl(options.set!, '--set'))
            if (at < 0) throw new Error(`--set: no server "${options.set}" - ${servers.map(s => s.name).join(', ') || 'none saved'}`)
            const current = entries[at]!
            const entry: Exclude<ComfyEntry, string> = typeof current === 'string' ? {url: current} : {...current}
            const dir = options['models-dir']
            const companion = options.companion
            const token = options['companion-token']
            if (dir === undefined && companion === undefined && token === undefined)
                throw new Error('--set: with --models-dir=<folder> and/or --companion=<url> [--companion-token=] ("-" takes one out)')
            if (dir === '-') delete entry.modelsDir
            else if (dir !== undefined) entry.modelsDir = dir
            if (companion === '-') delete entry.companion
            else if (companion !== undefined || token !== undefined) {
                const url = companion !== undefined ? normalizeUrl(companion, '--companion') : entry.companion?.url
                if (!url) throw new Error('--companion-token: the server has no companion yet - give --companion=<url> too')
                const kept = keyOf(token, entry.companion?.token)
                entry.companion = {url, ...(kept ? {token: kept} : {})}
            }
            entries[at] = entry
            said.push(
                `${servers[at]!.name}: ${[entry.modelsDir && `models in ${entry.modelsDir}`, entry.companion && `companion ${entry.companion.url}`].filter(Boolean).join(', ') || 'no way to put files there'}`,
            )
        }
        if (!said.length)
            throw new Error('--add=<url> [--name=] [--token=] [--engine=wan2gp], --set=<name> --models-dir=|--companion= or --remove=<name or url>')
        if (entries.length) {
            parseComfyEntries(entries, 'comfy')
            next.comfy = entries
        } else delete next.comfy
        return {file: next, said}
    }
    throw new Error(`setup ${command} takes no options - llm, vision and render do`)
}

/** The effective settings as data, every key masked: `bun run setup show --json`, and the workspace's Machine panel. */
export async function settingsView(): Promise<SetupView> {
    const {llm, comfy, sources} = await loadSettings()
    const masked = (secret?: string) => (secret ? maskSecret(secret) : undefined)
    return {
        file: settingsPath(),
        llm: {
            url: llm.url,
            apiKey: masked(llm.apiKey),
            model: llm.model,
            parallel: llm.parallel,
            vision: llm.vision && {url: llm.vision.url, apiKey: masked(llm.vision.apiKey), model: llm.vision.model},
        },
        comfy: comfy.map(server => ({
            name: server.name,
            url: server.url,
            auth: server.credentials?.type,
            ...(server.engine ? {engine: server.engine} : {}),
            ...(server.modelsDir ? {modelsDir: server.modelsDir} : {}),
            ...(server.companion ? {companion: server.companion.url} : {}),
        })),
        sources: sources as Record<string, string>,
    }
}
