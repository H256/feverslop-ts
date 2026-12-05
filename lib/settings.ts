import {chmodSync, existsSync, mkdirSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join} from 'node:path'
import type {BasicCredentials, BearerTokenCredentials, SystemStatsResponse} from '@saintno/comfyui-sdk'
import {warnUnknownKeys} from './log.ts'
import {postworkProblem} from './postwork/config.ts'

// The machine-specific connections: the LLM server and the ComfyUI servers. Stored outside the repo in a global
// settings file (written by `bun run setup`), overridable per project (llm.model), by env vars and by CLI flags.
// Documented in the README, section "Setup".

// engine: what renders there - ComfyUI (the default), or wan2gp with the FeverSlop bridge plugin (#1204, docs/wan2gp.md)
// modelsDir: the server's models/ folder when this machine can write it (itself, or a share); companion: the small service next to a
// remote ComfyUI that does it there (`bun run models companion`, #1270)
export type ComfyEntry =
    | string
    | {
          url: string
          name?: string
          token?: string
          username?: string
          password?: string
          engine?: RenderEngine
          modelsDir?: string
          companion?: CompanionSettings
      }
export type CompanionSettings = {url: string; token?: string}
export type RenderEngine = 'comfy' | 'wan2gp'

// the settings file as written by `bun run setup`
export type SettingsFile = {
    // parallel: how many LLM calls may run at once - as many as the server has slots (llama-server --parallel N, vLLM); default 1
    // vision: the model that describes pictures (replace-character, import-asset, create-asset) - its own server and/or
    // model, for a text server without a vision projector; without it the text model is asked
    llm?: {url?: string; apiKey?: string; model?: string; parallel?: number; vision?: VisionSettings}
    comfy?: ComfyEntry[]
    /** Turns the tokens of `bun run stats` into money: per model id, price per million tokens (the currency is only a label). */
    prices?: Record<string, {inputPerMillion: number; outputPerMillion: number; currency?: string}>
    /** The asset library (lib/library.ts) - default: library/ in the working directory. */
    library?: string
    /** The post-work steps the same for every project (lib/postwork/config.ts): a marker, a name. A project's config.json beats them. */
    postwork?: Record<string, Record<string, unknown>>
    /** The transcription of the vocals stem (tools/vocals.py) - unset: large-v3 on a GPU, large-v3-turbo with fewer beams on a CPU. */
    whisper?: WhisperSettings
    /** The token for gated model files of Hugging Face (`bun run models token`) - never printed. */
    huggingface?: {token?: string}
}

// beamSize: faster-whisper's beam_size; temperatures: its fallback ladder, a failed window is decoded again at each one
export type WhisperSettings = {model?: string; beamSize?: number; temperatures?: number[]}

// a missing url is the text server (with its key), a missing model the server's only model
export type VisionSettings = {url?: string; apiKey?: string; model?: string}

export type ComfyServer = {
    url: string
    name: string
    credentials?: BasicCredentials | BearerTokenCredentials
    engine?: 'wan2gp'
    modelsDir?: string
    companion?: CompanionSettings
}
/** A server that renders with wan2gp through the bridge plugin, not with ComfyUI. */
export const isWan2gp = (server: Pick<ComfyServer, 'engine'>) => server.engine === 'wan2gp'

export type Source = 'default' | 'file' | 'project' | 'env' | 'flag'

export type Settings = {
    llm: {url?: string; apiKey?: string; model?: string; parallel: number; vision?: VisionSettings}
    comfy: ComfyServer[]
    sources: {
        llmUrl: Source
        llmApiKey: Source
        llmModel: Source
        llmParallel: Source
        visionUrl: Source
        visionApiKey: Source
        visionModel: Source
        comfy: Source
    }
}

// everything that beats the settings file - all optional, strings as typed on the command line
export type SettingsOverrides = {
    projectModel?: string // "llm": {"model": …} in the project's config.json
    llmUrl?: string
    llmApiKey?: string
    llmModel?: string
    llmParallel?: string
    comfy?: string // comma-separated URLs
}

export const defaultComfy = 'http://localhost:8188'

export function settingsPath() {
    if (process.env.FEVERSLOP_SETTINGS) return process.env.FEVERSLOP_SETTINGS
    const base =
        process.platform === 'win32'
            ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
            : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
    return join(base, 'feverslop-ts', 'settings.json')
}

/** The settings file, validated - {} when there is none. */
export async function readSettingsFile(): Promise<SettingsFile> {
    const file = settingsPath()
    if (!existsSync(file)) return {}
    let raw: SettingsFile
    try {
        raw = await Bun.file(file).json()
    } catch (e) {
        throw new Error(`${file}: not valid JSON - ${(e as Error).message}`)
    }
    const fail = (message: string) => {
        throw new Error(`${file}: ${message} - fix it or run: bun run setup`)
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object')

    warnUnknownKeys(raw, ['llm', 'comfy', 'prices', 'library', 'postwork', 'whisper', 'huggingface'], file)
    if (raw.huggingface !== undefined && (!raw.huggingface || typeof raw.huggingface !== 'object' || typeof (raw.huggingface.token ?? '') !== 'string'))
        fail('huggingface must be an object like {"token": …}')
    if (raw.postwork !== undefined) {
        const wrong = postworkProblem(raw.postwork)
        if (wrong) fail(wrong)
    }
    if (raw.library !== undefined && (typeof raw.library !== 'string' || !raw.library.trim()))
        fail(`library must be a folder path, got ${JSON.stringify(raw.library)}`)

    if (raw.llm !== undefined) {
        if (!raw.llm || typeof raw.llm !== 'object' || Array.isArray(raw.llm)) fail('llm must be an object like {"url": …, "apiKey": …, "model": …}')
        warnUnknownKeys(raw.llm, ['url', 'apiKey', 'model', 'parallel', 'vision'], file, 'llm.')
        for (const key of ['url', 'apiKey', 'model'] as const) {
            if (raw.llm[key] !== undefined && typeof raw.llm[key] !== 'string') fail(`llm.${key} must be a string, got ${JSON.stringify(raw.llm[key])}`)
        }
        if (raw.llm.parallel !== undefined && !(Number.isInteger(raw.llm.parallel) && raw.llm.parallel >= 1))
            fail(`llm.parallel must be a whole number of 1 or more, got ${JSON.stringify(raw.llm.parallel)}`)
        if (raw.llm.url) checkUrl(raw.llm.url, `${file}: llm.url`)
        const vision = raw.llm.vision
        if (vision !== undefined) {
            if (!vision || typeof vision !== 'object' || Array.isArray(vision)) fail('llm.vision must be an object like {"url": …, "model": …}')
            warnUnknownKeys(vision, ['url', 'apiKey', 'model'], file, 'llm.vision.')
            for (const key of ['url', 'apiKey', 'model'] as const) {
                if (vision[key] !== undefined && typeof vision[key] !== 'string') fail(`llm.vision.${key} must be a string, got ${JSON.stringify(vision[key])}`)
            }
            if (vision.url) checkUrl(vision.url, `${file}: llm.vision.url`)
        }
    }
    if (raw.comfy !== undefined) {
        if (!Array.isArray(raw.comfy)) fail(`comfy must be a list of URLs or {"url": …} objects, got ${JSON.stringify(raw.comfy)}`)
        parseComfyEntries(raw.comfy, `${file}: comfy`)
    }
    if (raw.whisper !== undefined) {
        if (!raw.whisper || typeof raw.whisper !== 'object' || Array.isArray(raw.whisper))
            fail('whisper must be an object like {"model": …, "beamSize": …, "temperatures": […]}')
        warnUnknownKeys(raw.whisper, ['model', 'beamSize', 'temperatures'], file, 'whisper.')
        const wrong = whisperProblem(raw.whisper)
        if (wrong) fail(`whisper.${wrong}`)
    }
    for (const [model, price] of Object.entries(raw.prices ?? {})) {
        if (typeof price?.inputPerMillion !== 'number' || typeof price?.outputPerMillion !== 'number')
            fail(`prices.${model} must be like {"inputPerMillion": 0.5, "outputPerMillion": 1.5}`)
    }
    return raw
}

/** Writes the settings file - only readable by the user, it can hold API keys. */
export async function saveSettings(settings: SettingsFile) {
    const file = settingsPath()
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', {mode: 0o600})
    chmodSync(file, 0o600) // the mode above only applies to a new file
}

/** The effective settings: defaults → settings file → project config → env vars → flags, with the source of each. */
export async function loadSettings(overrides: SettingsOverrides = {}): Promise<Settings> {
    const file = await readSettingsFile()
    const env = process.env
    const sources: Settings['sources'] = {
        llmUrl: 'default',
        llmApiKey: 'default',
        llmModel: 'default',
        llmParallel: 'default',
        visionUrl: 'default',
        visionApiKey: 'default',
        visionModel: 'default',
        comfy: 'default',
    }

    // the value of the highest layer that sets it
    const pick = (key: keyof Settings['sources'], layers: [Source, string | undefined][]) => {
        let value: string | undefined
        for (const [source, v] of layers) {
            if (v === undefined || v === '') continue
            value = v
            sources[key] = source
        }
        return value
    }
    const url = pick('llmUrl', [
        ['file', file.llm?.url],
        ['env', env.FEVERSLOP_LLM_URL],
        ['flag', overrides.llmUrl],
    ])
    const apiKey = pick('llmApiKey', [
        ['file', file.llm?.apiKey],
        ['env', env.FEVERSLOP_LLM_API_KEY],
        ['flag', overrides.llmApiKey],
    ])
    const model = pick('llmModel', [
        ['file', file.llm?.model],
        ['project', overrides.projectModel],
        ['env', env.FEVERSLOP_LLM_MODEL],
        ['flag', overrides.llmModel],
    ])
    if (url && sources.llmUrl !== 'file') checkUrl(url, sources.llmUrl === 'env' ? 'FEVERSLOP_LLM_URL' : '--llm-url')
    const parallelText = pick('llmParallel', [
        ['file', file.llm?.parallel === undefined ? undefined : String(file.llm.parallel)],
        ['env', env.FEVERSLOP_LLM_PARALLEL],
        ['flag', overrides.llmParallel],
    ])
    const parallel = parallelText === undefined ? 1 : Number(parallelText)
    if (!Number.isInteger(parallel) || parallel < 1)
        throw new Error(`${sources.llmParallel === 'env' ? 'FEVERSLOP_LLM_PARALLEL' : '--llm-parallel'}: "${parallelText}" must be a whole number of 1 or more`)
    // the project's llm.model is the text model only - the vision model stays the machine's
    const visionUrl = pick('visionUrl', [
        ['file', file.llm?.vision?.url],
        ['env', env.FEVERSLOP_VISION_URL],
    ])
    const visionApiKey = pick('visionApiKey', [
        ['file', file.llm?.vision?.apiKey],
        ['env', env.FEVERSLOP_VISION_API_KEY],
    ])
    const visionModel = pick('visionModel', [
        ['file', file.llm?.vision?.model],
        ['env', env.FEVERSLOP_VISION_MODEL],
    ])
    if (visionUrl && sources.visionUrl === 'env') checkUrl(visionUrl, 'FEVERSLOP_VISION_URL')
    const vision =
        visionUrl || visionApiKey || visionModel
            ? {...(visionUrl ? {url: trimSlash(visionUrl)} : {}), ...(visionApiKey ? {apiKey: visionApiKey} : {}), ...(visionModel ? {model: visionModel} : {})}
            : undefined

    let comfy = parseComfyEntries([defaultComfy], 'default')
    if (file.comfy?.length) {
        comfy = parseComfyEntries(file.comfy, `${settingsPath()}: comfy`)
        sources.comfy = 'file'
    }
    const envComfy = env.FEVERSLOP_COMFY || env.COMFY
    if (envComfy) {
        comfy = parseComfyEntries(splitList(envComfy), env.FEVERSLOP_COMFY ? 'FEVERSLOP_COMFY' : 'COMFY')
        sources.comfy = 'env'
    }
    if (overrides.comfy) {
        comfy = parseComfyEntries(splitList(overrides.comfy), '--comfy')
        sources.comfy = 'flag'
    }
    // a server of the settings file named by its URL stays that server: its name, and the credentials a URL does not carry
    if (file.comfy?.length && sources.comfy !== 'file') {
        const known = parseComfyEntries(file.comfy, `${settingsPath()}: comfy`)
        comfy = comfy.map(server => known.find(entry => entry.url === server.url) ?? server)
    }
    return {llm: {url: url && trimSlash(url), apiKey, model, parallel, ...(vision ? {vision} : {})}, comfy, sources}
}

/** What is wrong with whisper settings ("beamSize must be …"), undefined when nothing is. */
export function whisperProblem(whisper: WhisperSettings): string | undefined {
    if (whisper.model !== undefined && (typeof whisper.model !== 'string' || !whisper.model.trim()))
        return `model must be a model name like "large-v3", got ${JSON.stringify(whisper.model)}`
    if (whisper.beamSize !== undefined && !(Number.isInteger(whisper.beamSize) && whisper.beamSize >= 1))
        return `beamSize must be a whole number of 1 or more, got ${JSON.stringify(whisper.beamSize)}`
    if (
        whisper.temperatures !== undefined &&
        !(Array.isArray(whisper.temperatures) && whisper.temperatures.length && whisper.temperatures.every(t => typeof t === 'number' && t >= 0 && t <= 1))
    )
        return `temperatures must be a list of numbers from 0 to 1 like [0, 0.4, 0.8], got ${JSON.stringify(whisper.temperatures)}`
}

/** The effective whisper settings: settings file → env vars, with the source of each - unset values are tools/vocals.py's defaults for the device. */
export async function loadWhisperSettings(): Promise<{whisper: WhisperSettings; sources: Record<keyof WhisperSettings, Source>}> {
    const file = (await readSettingsFile()).whisper ?? {}
    const env = process.env
    const sources: Record<keyof WhisperSettings, Source> = {model: 'default', beamSize: 'default', temperatures: 'default'}
    const whisper: WhisperSettings = {}
    const set = <K extends keyof WhisperSettings>(key: K, fromFile: WhisperSettings[K], envName: string, parse: (text: string) => WhisperSettings[K]) => {
        if (fromFile !== undefined) [whisper[key], sources[key]] = [fromFile, 'file']
        const text = env[envName]
        if (!text) return
        const value = parse(text)
        const wrong = whisperProblem({[key]: value})
        if (wrong) throw new Error(`${envName}: "${text}" - ${wrong.replace(/, got .*/, '')}`)
        ;[whisper[key], sources[key]] = [value, 'env']
    }
    set('model', file.model, 'FEVERSLOP_WHISPER_MODEL', text => text.trim())
    set('beamSize', file.beamSize, 'FEVERSLOP_WHISPER_BEAM_SIZE', Number)
    set('temperatures', file.temperatures, 'FEVERSLOP_WHISPER_TEMPERATURES', text => splitList(text).map(Number))
    return {whisper, sources}
}

/** The whisper settings as tools/vocals.py options. */
export function whisperOptions(whisper: WhisperSettings): string[] {
    return [
        ...(whisper.model ? [`--model=${whisper.model}`] : []),
        ...(whisper.beamSize ? [`--beam-size=${whisper.beamSize}`] : []),
        ...(whisper.temperatures ? [`--temperatures=${whisper.temperatures.join(',')}`] : []),
    ]
}

/** Settings file entries → servers with a unique name each and SDK credentials. */
export function parseComfyEntries(entries: unknown[], where: string): ComfyServer[] {
    const fail = (message: string): never => {
        throw new Error(`${where}: ${message}`)
    }
    if (!entries.length) fail('the list is empty - remove it to use the default, or add a server')
    const servers = entries.map((entry, i): ComfyServer => {
        const at = `entry ${i + 1}`
        if (typeof entry === 'string') {
            const url = normalizeUrl(entry, `${where}, ${at}`)
            return {url, name: new URL(url).host}
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            return fail(`${at} must be a URL or an object like {"url": …}, got ${JSON.stringify(entry)}`)
        const e = entry as Exclude<ComfyEntry, string>
        warnUnknownKeys(e, ['url', 'name', 'token', 'username', 'password', 'engine', 'modelsDir', 'companion'], `${where}, ${at}`)
        for (const key of ['url', 'name', 'token', 'username', 'password', 'modelsDir'] as const) {
            if (e[key] !== undefined && typeof e[key] !== 'string') fail(`${at}: ${key} must be a string, got ${JSON.stringify(e[key])}`)
        }
        if (e.engine !== undefined && e.engine !== 'comfy' && e.engine !== 'wan2gp')
            fail(`${at}: engine is "comfy" or "wan2gp", got ${JSON.stringify(e.engine)}`)
        if (!e.url) fail(`${at} has no url`)
        const url = normalizeUrl(e.url, `${where}, ${at}`)
        if (e.token && (e.username || e.password)) fail(`${at}: use either token or username/password, not both`)
        if (!e.username !== !e.password) fail(`${at}: username and password go together`)
        const credentials = e.token
            ? {type: 'bearer_token' as const, token: e.token}
            : e.username
              ? {type: 'basic' as const, username: e.username, password: e.password!}
              : undefined
        const name = e.name?.trim() || new URL(url).host
        if (!/^[\w.:-]+$/.test(name)) fail(`${at}: name "${name}" may only contain letters, digits, ".", ":", "_" and "-"`)
        const companion = e.companion
        if (companion !== undefined) {
            if (!companion || typeof companion.url !== 'string' || (companion.token !== undefined && typeof companion.token !== 'string'))
                fail(`${at}: companion must be an object like {"url": …, "token": …}`)
        }
        return {
            url,
            name,
            ...(credentials ? {credentials} : {}),
            ...(e.engine === 'wan2gp' ? {engine: 'wan2gp' as const} : {}),
            ...(e.modelsDir?.trim() ? {modelsDir: e.modelsDir.trim()} : {}),
            ...(companion
                ? {companion: {url: normalizeUrl(companion.url, `${where}, ${at}, companion`), ...(companion.token ? {token: companion.token} : {})}}
                : {}),
        }
    })
    // the name ends up in the client id - the same server listed twice gets gpu, gpu-2, …
    const seen = new Map<string, number>()
    for (const server of servers) {
        const count = (seen.get(server.name) ?? 0) + 1
        seen.set(server.name, count)
        if (count > 1) server.name = `${server.name}-${count}`
    }
    return servers
}

/** "gpu-box:8188" → "http://gpu-box:8188" (the old COMFY env var had no scheme), without a trailing slash. */
export function normalizeUrl(value: string, where: string) {
    const url = trimSlash(/^[a-z][a-z\d+.-]*:\/\//i.test(value.trim()) ? value.trim() : `http://${value.trim()}`)
    checkUrl(url, where)
    return url
}

function checkUrl(value: string, where: string) {
    let url: URL
    try {
        url = new URL(value)
    } catch {
        throw new Error(`${where}: "${value}" is not a URL`)
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${where}: "${value}" must start with http:// or https://`)
}

const trimSlash = (url: string) => url.replace(/\/+$/, '')
const splitList = (value: string) =>
    value
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)

export function authHeaders(server: Pick<ComfyServer, 'credentials'>): Record<string, string> {
    const c = server.credentials
    if (c?.type === 'bearer_token') return {Authorization: `Bearer ${c.token}`}
    if (c?.type === 'basic') return {Authorization: `Basic ${Buffer.from(`${c.username}:${c.password}`).toString('base64')}`}
    return {}
}

/** GET /system_stats - throws when the server doesn't answer in time or rejects the credentials. */
export async function probeComfy(server: ComfyServer, timeoutMs = 5000): Promise<SystemStatsResponse> {
    let response: Response
    // a wan2gp server answers through its bridge plugin: its versions stand in for the device ComfyUI would name
    const path = isWan2gp(server) ? '/feverslop/api/health' : '/system_stats'
    try {
        response = await fetch(`${server.url}${path}`, {headers: authHeaders(server), signal: AbortSignal.timeout(timeoutMs)})
    } catch (e) {
        const error = e as Error
        throw new Error(error.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000} s` : error.message)
    }
    if (response.status === 401 || response.status === 403) throw new Error(`${response.status} ${response.statusText} - wrong or missing token/password`)
    if (!response.ok)
        throw new Error(
            isWan2gp(server) && response.status === 404
                ? 'no FeverSlop bridge at /feverslop - bun run wan2gp install <wan2gp folder>, then restart wan2gp'
                : `${response.status} ${response.statusText}`,
        )
    if (isWan2gp(server)) {
        const said = (await response.json()) as {bridge: number; wangp: string}
        return {system: {}, devices: [{name: `wan2gp ${said.wangp} (bridge ${said.bridge})`}]} as unknown as SystemStatsResponse
    }
    return (await response.json()) as SystemStatsResponse
}

/** "NVIDIA GeForce RTX 4090, 18.3 of 24.0 GB free" - ComfyUI names it "cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync" */
export function describeDevices(stats: SystemStatsResponse) {
    const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
    const name = (device: string) => device.replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*\w+$/, '')
    return (
        stats.devices.map(d => (d.vram_total ? `${name(d.name)}, ${gb(d.vram_free)} of ${gb(d.vram_total)} GB free` : name(d.name))).join(' + ') ||
        'no devices reported'
    )
}

/** "sk-…xY (48 chars)" - enough to recognize a key, not enough to use it */
export function maskSecret(secret: string) {
    return secret.length > 8 ? `${secret.slice(0, 3)}…${secret.slice(-2)} (${secret.length} chars)` : '•'.repeat(secret.length)
}

/** The planning steps with a thinking setting of their own (#1258) - the steps that spend most of the tokens; `other` is the rest. */
export const THINKING_STEPS = ['shotMoments', 'blocking', 'beats', 'shotViews', 'other'] as const
export const THINKING_LEVELS = ['default', 'off', 'low', 'medium', 'high', 'xhigh'] as const
export type Thinking = Partial<Record<(typeof THINKING_STEPS)[number], (typeof THINKING_LEVELS)[number]>>
