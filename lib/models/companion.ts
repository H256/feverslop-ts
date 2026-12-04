import {timingSafeEqual} from 'node:crypto'
import {authHeaders, type CompanionSettings} from '../settings.ts'
import {downloadModel, type DownloadOptions} from './download.ts'
import {listModelFiles, modelPath, trashModel, type ModelFile} from './files.ts'
import {MODEL_SOURCES} from './sources.ts'

// The companion next to a ComfyUI server on another machine (#1270): the only part that touches that machine's disk, ComfyUI stays
// as it is. It lists the model files and fetches the ones asked for - by name, from its own catalog, never from a URL a caller gives.
//   GET    /health            version, what is being fetched
//   GET    /models/files      {files: [{path, bytes, partial?}]}
//   POST   /models/download   {files: ["vae/name.safetensors"], hf_token?}  - in the background, one at a time
//   POST   /models/stop       stops; what was fetched stays and goes on with the next download
//   DELETE /models/<path>     into the trash folder
// Every request carries the token of this server (Authorization: Bearer …).

export const COMPANION_VERSION = 1
export type CompanionState = {
    version: number
    busy: boolean
    current?: {path: string; bytes: number; total: number}
    waiting: string[]
    done: string[]
    failed: {path: string; error: string}[]
    stopped?: boolean
}

const fileName = (path: string) => path.split('/').at(-1)!
const answer = (body: unknown, status = 200) => Response.json(body, {status})

export function companionHandler(
    root: string,
    token: string | undefined,
    options: Pick<DownloadOptions, 'fetch'> & {sources?: typeof MODEL_SOURCES; hfToken?: string} = {},
) {
    const sources = options.sources ?? MODEL_SOURCES
    const state: CompanionState = {version: COMPANION_VERSION, busy: false, waiting: [], done: [], failed: []}
    let abort = new AbortController()

    const work = async (hfToken: string | undefined) => {
        state.busy = true
        abort = new AbortController()
        while (state.waiting.length && !abort.signal.aborted) {
            const path = state.waiting.shift()!
            const source = sources[fileName(path)]!
            state.current = {path, bytes: 0, total: source.bytes}
            try {
                await downloadModel(source, modelPath(root, path), {
                    token: hfToken ?? options.hfToken,
                    fetch: options.fetch,
                    signal: abort.signal,
                    onProgress: ({bytes}) => (state.current!.bytes = bytes),
                })
                state.done.push(path)
            } catch (e) {
                if (!abort.signal.aborted) state.failed.push({path, error: e instanceof Error ? e.message : String(e)})
            }
        }
        state.stopped = abort.signal.aborted
        state.waiting = []
        state.current = undefined
        state.busy = false
    }

    const allowed = (request: Request) => {
        if (!token) return true
        const given = Buffer.from(request.headers.get('authorization') ?? ''),
            wanted = Buffer.from(`Bearer ${token}`)
        return given.length === wanted.length && timingSafeEqual(given, wanted)
    }

    return async (request: Request): Promise<Response> => {
        if (!allowed(request)) return answer({error: 'wrong or missing token'}, 401)
        const {pathname} = new URL(request.url)
        try {
            if (request.method === 'GET' && pathname === '/health') return answer(state)
            if (request.method === 'GET' && pathname === '/models/files') return answer({files: listModelFiles(root)})
            if (request.method === 'POST' && pathname === '/models/stop') {
                abort.abort()
                state.waiting = []
                return answer(state)
            }
            if (request.method === 'POST' && pathname === '/models/download') {
                const body = (await request.json()) as {files?: unknown; hf_token?: unknown}
                if (!Array.isArray(body.files) || !body.files.every(file => typeof file === 'string'))
                    return answer({error: 'files: a list of model paths'}, 400)
                if (state.busy) return answer({error: 'a download is running - wait for it or stop it'}, 409)
                const files = body.files
                for (const path of files) {
                    modelPath(root, path)
                    if (!sources[fileName(path)]) return answer({error: `${path}: no known source - copy it there by hand`}, 400)
                }
                state.waiting = [...files]
                state.done = []
                state.failed = []
                state.stopped = false
                void work(typeof body.hf_token === 'string' ? body.hf_token : undefined)
                return answer(state, 202)
            }
            if (request.method === 'DELETE' && pathname.startsWith('/models/')) {
                if (state.busy) return answer({error: 'a download is running - stop it first'}, 409)
                trashModel(root, decodeURIComponent(pathname.slice('/models/'.length)))
                return answer({ok: true})
            }
            return answer({error: 'not found'}, 404)
        } catch (e) {
            return answer({error: e instanceof Error ? e.message : String(e)}, 400)
        }
    }
}

/** What `bun run models` says to a companion. */
export function companionClient(settings: CompanionSettings) {
    const headers = authHeaders({url: settings.url, name: '', ...(settings.token ? {credentials: {type: 'bearer_token', token: settings.token}} : {})})
    const ask = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
        let response: Response
        try {
            response = await fetch(`${settings.url}${path}`, {
                ...init,
                headers: {...headers, ...(init.body ? {'Content-Type': 'application/json'} : {})},
                signal: AbortSignal.timeout(30_000),
            })
        } catch (e) {
            throw new Error(`the companion ${settings.url} does not answer (${e instanceof Error ? e.message : String(e)})`)
        }
        const body = (await response.json().catch(() => ({}))) as {error?: string}
        if (!response.ok) throw new Error(`companion ${settings.url}: ${body.error ?? `${response.status} ${response.statusText}`}`)
        return body as T
    }
    return {
        files: async () => (await ask<{files: ModelFile[]}>('/models/files')).files,
        health: () => ask<CompanionState>('/health'),
        download: (files: string[], hfToken?: string) =>
            ask<CompanionState>('/models/download', {method: 'POST', body: JSON.stringify({files, ...(hfToken ? {hf_token: hfToken} : {})})}),
        stop: () => ask<CompanionState>('/models/stop', {method: 'POST'}),
        remove: (path: string) => ask<unknown>(`/models/${path.split('/').map(encodeURIComponent).join('/')}`, {method: 'DELETE'}),
    }
}
