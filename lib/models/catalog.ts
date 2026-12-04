import {authHeaders, type ComfyServer, isWan2gp} from '../settings.ts'
import {companionClient} from './companion.ts'
import {FOLDER_ALIASES, listModelFiles, type ModelFile} from './files.ts'
import {modelsOfWorkflows, NODE_PACKS, type NeededModel, type WorkflowModels} from './needs.ts'
import {MODEL_SOURCES, type ModelSource} from './sources.ts'
import type {ModelCatalog, ModelEntry, ModelServer} from '../../shared/workspace.ts'

// What each render server has of the files the workflows need (#1270). How a server is looked into, best first: its models folder
// (modelsDir - this machine or a share), its companion (another machine), or only what ComfyUI itself lists - names without sizes,
// and nothing can be put there.

/** What is on one server: the files, with sizes when the way there says them. */
export type ServerFiles = {
    way: 'folder' | 'companion' | 'comfy'
    files: Map<string, {bytes?: number; partial?: boolean}>
    nodes?: Set<string>
}

async function comfyJson<T>(server: ComfyServer, path: string): Promise<T> {
    const response = await fetch(`${server.url}${path}`, {headers: authHeaders(server), signal: AbortSignal.timeout(60_000)})
    if (!response.ok) throw new Error(`${server.url}${path}: ${response.status} ${response.statusText}`)
    return (await response.json()) as T
}

const asMap = (files: ModelFile[]) => {
    const map: ServerFiles['files'] = new Map()
    // a finished file beats an unfinished download of the same name
    for (const file of [...files].sort((a, b) => Number(!a.partial) - Number(!b.partial))) map.set(file.path, {bytes: file.bytes, partial: file.partial})
    return map
}

export type Probe = (server: ComfyServer, folders: string[]) => Promise<ServerFiles>

export const probeServer: Probe = async (server, folders) => {
    // the nodes are ComfyUI's to say, whatever the way to the files; a server that is down still shows its folder
    const nodes = await comfyJson<Record<string, unknown>>(server, '/object_info').then(
        info => new Set(Object.keys(info)),
        () => undefined,
    )
    if (server.modelsDir) return {way: 'folder', files: asMap(listModelFiles(server.modelsDir)), nodes}
    if (server.companion) return {way: 'companion', files: asMap(await companionClient(server.companion).files()), nodes}
    if (!nodes) throw new Error(`${server.url} does not answer`)
    const files: ServerFiles['files'] = new Map()
    await Promise.all(
        folders.map(async folder => {
            const names = await comfyJson<string[]>(server, `/models/${folder}`).catch(() => [])
            for (const name of names) files.set(`${folder}/${name.replaceAll('\\', '/')}`, {})
        }),
    )
    return {way: 'comfy', files, nodes}
}

/** One needed file on one server. */
export function entryOn(model: NeededModel, have: ServerFiles, source: ModelSource | undefined): Pick<ModelEntry, 'state' | 'bytes' | 'path'> {
    const folders = model.folder
        ? [model.folder, ...(FOLDER_ALIASES[model.folder] ?? [])]
        : // a folder that is not known (the workflow could not be built): the file in whatever folder it is
          [...have.files.keys()].filter(path => path.endsWith(`/${model.file}`)).map(path => path.slice(0, -model.file.length - 1))
    const found = folders.map(folder => ({path: `${folder}/${model.file}`, file: have.files.get(`${folder}/${model.file}`)})).find(candidate => candidate.file)
    const path = found?.path ?? (model.folder ? `${model.folder}/${model.file}` : model.file)
    if (!found?.file) return {path, state: 'missing'}
    const {bytes, partial} = found.file
    if (partial) return {path, state: 'partial', bytes}
    if (bytes !== undefined && source && bytes !== source.bytes) return {path, state: 'wrong size', bytes}
    return {path, state: 'present', ...(bytes !== undefined ? {bytes} : {})}
}

export function serverView(server: ComfyServer, have: ServerFiles, workflows: WorkflowModels[], sources = MODEL_SOURCES): ModelServer {
    return {
        name: server.name,
        way: have.way,
        workflows: workflows.map(workflow => {
            const entries: ModelEntry[] = workflow.models.map(model => {
                const source = sources[model.file.split('/').at(-1)!]
                return {
                    file: model.file,
                    folder: model.folder,
                    role: model.role,
                    ...entryOn(model, have, source),
                    ...(source ? {size: source.bytes, source: source.page} : {}),
                }
            })
            const missingNodes = have.nodes ? workflow.nodes.filter(node => !have.nodes!.has(node)) : []
            return {
                name: workflow.workflow,
                ready: !workflow.error && entries.every(entry => entry.state === 'present') && !missingNodes.length && !!have.nodes,
                files: entries,
                nodes: missingNodes.map(node => ({node, pack: NODE_PACKS[node]})),
                nodesKnown: !!have.nodes,
                ...(workflow.error ? {note: workflow.error} : {}),
            }
        }),
    }
}

/** The state of every ComfyUI server for these workflows. A server that cannot be looked into says why. */
export async function modelCatalog(servers: ComfyServer[], names: string[], probe: Probe = probeServer): Promise<ModelCatalog> {
    const workflows = await modelsOfWorkflows(names)
    const folders = [...new Set(workflows.flatMap(w => w.models.flatMap(m => [m.folder, ...(FOLDER_ALIASES[m.folder] ?? [])])))].filter(Boolean)
    return {
        workflows: names,
        servers: await Promise.all(
            servers
                .filter(server => !isWan2gp(server))
                .map(async server => {
                    try {
                        return serverView(server, await probe(server, folders), workflows)
                    } catch (e) {
                        return {name: server.name, way: 'comfy' as const, error: e instanceof Error ? e.message : String(e), workflows: []}
                    }
                }),
        ),
    }
}

/** The files of a server's view that a pull fetches, each once: missing or unfinished - with `replace`, of the wrong size too. */
export function wanted(server: ModelServer, replace = false): ModelEntry[] {
    const found = new Map<string, ModelEntry>()
    for (const workflow of server.workflows)
        for (const entry of workflow.files)
            if (entry.folder && (entry.state === 'missing' || entry.state === 'partial' || (replace && entry.state === 'wrong size')))
                found.set(entry.path, entry)
    return [...found.values()]
}
