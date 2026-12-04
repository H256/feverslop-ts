import {cli} from '../lib/cli.ts'
// The model files the workflows need, per render server: there, missing or of the wrong size - and fetched (#1270).
// usage: bun run models [list] [<workflow>…] [--defaults|--all] [--comfy=] [--json]
//        bun run models pull [<workflow>…|--defaults|--all] [--replace] [--dry-run] [--dir=<models folder>] [--comfy=]
//        bun run models remove <folder/file> --comfy=<name>     (into the trash folder, nothing is deleted)
//        bun run models stop [--comfy=]                         (the downloads of the companions)
//        bun run models token --file=<file> | --env=<NAME> | --remove
//        bun run models lora <file.safetensors> [--base=<model.safetensors>]
//        bun run models companion --dir=<ComfyUI/models> [--port=8189] [--host=127.0.0.1] [--token-file=|--token-env=]
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {jsonOutput, log, styles} from '../lib/log.ts'
import {type ComfyServer, loadSettings, readSettingsFile, saveSettings} from '../lib/settings.ts'
import {modelCatalog, wanted} from '../lib/models/catalog.ts'
import {companionClient, companionHandler} from '../lib/models/companion.ts'
import {downloadModel} from '../lib/models/download.ts'
import {listModelFiles, modelPath, trashModel} from '../lib/models/files.ts'
import {checkLora, type LoraReport} from '../lib/models/lora.ts'
import {defaultWorkflows, modelsOfWorkflows, workflowNames} from '../lib/models/needs.ts'
import {MODEL_SOURCES} from '../lib/models/sources.ts'
import type {ModelEntry, ModelServer} from '../shared/workspace.ts'
cli('models')

const usage = 'usage: bun run models [list|pull|remove|stop|token|lora|companion] [<workflow>…] [--defaults|--all]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                defaults: {type: 'boolean'},
                all: {type: 'boolean'},
                replace: {type: 'boolean'},
                'dry-run': {type: 'boolean'},
                comfy: {type: 'string'},
                dir: {type: 'string'},
                file: {type: 'string'},
                env: {type: 'string'},
                remove: {type: 'boolean'},
                base: {type: 'string'},
                port: {type: 'string', default: '8189'},
                host: {type: 'string', default: '127.0.0.1'},
                'token-file': {type: 'string'},
                'token-env': {type: 'string'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()

const COMMANDS = ['list', 'pull', 'remove', 'stop', 'token', 'lora', 'companion'] as const
type Command = (typeof COMMANDS)[number]
const command: Command = (COMMANDS as readonly string[]).includes(positionals[0] ?? '') ? (positionals.shift() as Command) : 'list'

const gb = (bytes: number | undefined) =>
    bytes === undefined ? '' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const fail = (text: string): never => log.usageError(text, usage)

/** A secret given as a file or an environment variable - never on the command line, where the shell history keeps it. */
function secret(file: string | undefined, env: string | undefined): string | undefined {
    if (file !== undefined) {
        if (!existsSync(file)) fail(`no file ${file}`)
        return readFileSync(file, 'utf8').trim()
    }
    if (env === undefined) return undefined
    const value = process.env[env]
    if (!value) fail(`the environment variable ${env} is not set`)
    return value!.trim()
}

const hfToken = async () => process.env.HF_TOKEN?.trim() || (await readSettingsFile()).huggingface?.token

async function chosenWorkflows(): Promise<string[]> {
    const names = workflowNames()
    if (args.all) return names
    const unknown = positionals.filter(name => !names.includes(name))
    if (unknown.length) fail(`no workflow "${unknown[0]}" - there are: ${names.join(', ')}`)
    return [...new Set([...positionals, ...(args.defaults || !positionals.length ? defaultWorkflows() : [])])]
}

async function chosenServers(): Promise<ComfyServer[]> {
    const {comfy} = await loadSettings()
    if (!args.comfy) return comfy
    const asked = args.comfy.split(',')
    const found = comfy.filter(server => asked.includes(server.name) || asked.includes(server.url))
    return found.length ? found : (await loadSettings({comfy: args.comfy})).comfy
}

/** The header check of every LoRA a models folder has of these: full weights in a LoRA folder are not to be used. */
function loraProblems(server: ComfyServer, view: ModelServer): void {
    if (!server.modelsDir) return
    for (const workflow of view.workflows)
        for (const entry of workflow.files) {
            if (entry.role !== 'LoRA' || entry.state !== 'present') continue
            try {
                const report = checkLora(join(server.modelsDir, ...entry.path.split('/')))
                if (report.problem) Object.assign(entry, {problem: report.problem})
            } catch (e) {
                Object.assign(entry, {problem: message(e)})
            }
            if (entry.problem) workflow.ready = false
        }
}

async function catalog(names: string[], servers: ComfyServer[]) {
    const found = await modelCatalog(servers, names)
    for (const view of found.servers)
        loraProblems(
            servers.find(s => s.name === view.name)!,
            view,
        )
    return found
}

const MARK: Record<ModelEntry['state'], string> = {present: '✔', missing: '✗', partial: '…', 'wrong size': '!'}

function print(view: ModelServer) {
    const way = {folder: 'its models folder', companion: 'its companion', comfy: "ComfyUI's list (sizes unknown, nothing can be put there)"}[view.way]
    log.section(`${view.name} ${styles.muted(`- ${way}`)}`)
    if (view.error) return log.warn(view.error)
    for (const workflow of view.workflows) {
        log.info(
            `${workflow.ready ? styles.answer('●') : styles.warning('○')} ${styles.name(workflow.name)}${workflow.note ? styles.muted(` (${workflow.note})`) : ''}`,
        )
        for (const entry of workflow.files) {
            const state = entry.state === 'present' && !entry.problem ? styles.answer(MARK.present) : styles.warning(entry.problem ? '!' : MARK[entry.state])
            const size = entry.state === 'wrong size' ? `${gb(entry.bytes)}, the source has ${gb(entry.size)}` : gb(entry.size ?? entry.bytes)
            const said = entry.problem ?? (entry.state === 'present' ? '' : entry.state)
            log.info(`    ${state} ${entry.role.padEnd(19)} ${entry.path}  ${styles.muted([size, said].filter(Boolean).join(' · '))}`)
        }
        if (!workflow.nodesKnown) log.info(`    ${styles.muted('· custom nodes: the server does not answer')}`)
        for (const {node, pack} of workflow.nodes)
            log.info(`    ${styles.warning('✗')} ${'custom node'.padEnd(19)} ${node}${pack ? styles.muted(`  from ${pack}`) : ''}`)
    }
}

async function list() {
    const names = await chosenWorkflows()
    const found = await catalog(names, await chosenServers())
    if (jsonOutput()) return log.json(found)
    found.servers.forEach(print)
    if (!found.servers.length) log.warn('No ComfyUI server in the settings - bun run setup render')
    if (found.servers.some(view => view.workflows.some(w => w.files.some(f => f.state !== 'present'))))
        log.next(`bun run models pull ${args.all ? '--all' : positionals.join(' ') || '--defaults'}`)
}

/** What to copy by hand, for a server nothing can be written to - or a file without a source. */
function copyList(where: string, entries: ModelEntry[]) {
    log.warn(`Copy these files to ${where}:`)
    for (const entry of entries) {
        const source = MODEL_SOURCES[entry.file.split('/').at(-1)!]
        log.info(`  models/${entry.path}  ${styles.muted(source ? `${gb(source.bytes)}  ${source.url}` : 'no known source')}`)
    }
}

/** One file after the other into a folder this machine can write. */
async function pullInto(dir: string, entries: ModelEntry[], token: string | undefined): Promise<ModelEntry[]> {
    const failed: ModelEntry[] = []
    for (const [index, entry] of entries.entries()) {
        const source = MODEL_SOURCES[entry.file.split('/').at(-1)!]!
        const label = `${index + 1}/${entries.length} ${entry.path}`
        log.step('Fetch', `${styles.name(label)} ${styles.muted(gb(source.bytes))}`)
        let said = Date.now()
        try {
            if (entry.state === 'wrong size') for (const moved of trashModel(dir, entry.path)) log.step('Aside', moved)
            await downloadModel(source, modelPath(dir, entry.path), {
                token,
                onProgress: ({bytes, total}) => {
                    if (Date.now() - said < 5000) return
                    said = Date.now()
                    log.info(styles.muted(`  ${Math.floor((bytes / total) * 100)} % · ${gb(bytes)} of ${gb(total)}`))
                },
            })
            log.step('There', styles.muted('size and checksum match'))
            if (entry.role === 'LoRA') {
                const report = checkLora(modelPath(dir, entry.path))
                if (report.problem) log.warn(`${entry.path}: ${report.problem}`)
            }
        } catch (e) {
            log.warn(`${entry.path}: ${message(e)}`)
            failed.push(entry)
        }
    }
    return failed
}

/** The companion fetches; this follows it. Stopping this command leaves it running - bun run models stop ends it. */
async function pullThrough(server: ComfyServer, entries: ModelEntry[], token: string | undefined): Promise<ModelEntry[]> {
    const companion = companionClient(server.companion!)
    for (const entry of entries) if (entry.state === 'wrong size') await companion.remove(entry.path)
    let state = await companion.download(
        entries.map(e => e.path),
        token,
    )
    let last = ''
    while (state.busy) {
        await Bun.sleep(3000)
        state = await companion.health()
        const now = state.current ? `${state.current.path} · ${Math.floor((state.current.bytes / state.current.total) * 100)} %` : ''
        if (now && now !== last) log.info(styles.muted(`  ${(last = now)}`))
    }
    for (const {path, error} of state.failed) log.warn(`${path}: ${error}`)
    if (state.stopped) log.warn('Stopped - run the pull again, it goes on from there')
    return entries.filter(entry => !state.done.includes(entry.path))
}

async function pull() {
    const names = await chosenWorkflows()
    const token = await hfToken()
    // --dir: a folder of the user's own - what is fetched there is copied on by hand
    if (args.dir) {
        const have = listModelFiles(args.dir)
        const needed = (await modelsOfWorkflows(names)).flatMap(w => w.models)
        const entries = [...new Map(needed.map(m => [`${m.folder}/${m.file}`, m])).values()].flatMap((model): ModelEntry[] => {
            const path = `${model.folder}/${model.file}`
            const file = have.find(f => f.path === path)
            const source = MODEL_SOURCES[model.file.split('/').at(-1)!]
            if (file && !file.partial && (!source || file.bytes === source.bytes)) return []
            const state = !file ? 'missing' : file.partial ? 'partial' : 'wrong size'
            if (state === 'wrong size' && !args.replace) {
                log.warn(`${path}: wrong size - --replace moves it aside and fetches it again`)
                return []
            }
            return [{...model, path, state}]
        })
        return finish([{name: args.dir, entries, run: list => pullInto(args.dir!, list, token)}])
    }
    const servers = await chosenServers()
    const found = await catalog(names, servers)
    return finish(
        found.servers.map(view => {
            const server = servers.find(s => s.name === view.name)!
            if (view.error) log.warn(`${view.name}: ${view.error}`)
            for (const entry of view.workflows.flatMap(w => w.files))
                if (entry.state === 'wrong size' && !args.replace)
                    log.warn(`${view.name}: ${entry.path} has the wrong size and is not used - --replace fetches it again`)
            for (const {node, pack} of view.workflows.flatMap(w => w.nodes))
                log.warn(`${view.name}: custom node ${node} is missing${pack ? ` - install ${pack} (ComfyUI Manager)` : ''}, then restart ComfyUI`)
            return {
                name: view.name,
                unreadable: !!view.error,
                entries: wanted(view, args.replace),
                run:
                    view.way === 'folder'
                        ? (list: ModelEntry[]) => pullInto(server.modelsDir!, list, token)
                        : view.way === 'companion'
                          ? (list: ModelEntry[]) => pullThrough(server, list, token)
                          : undefined,
            }
        }),
    )
}

type Job = {name: string; entries: ModelEntry[]; unreadable?: boolean; run?: (entries: ModelEntry[]) => Promise<ModelEntry[]>}

async function finish(jobs: Job[]) {
    let left = jobs.filter(job => job.unreadable).length
    for (const job of jobs) {
        if (job.unreadable) continue
        if (!job.entries.length) {
            log.step(job.name, 'nothing to fetch')
            continue
        }
        const known = job.entries.filter(entry => MODEL_SOURCES[entry.file.split('/').at(-1)!])
        const unknown = job.entries.filter(entry => !known.includes(entry))
        const total = known.reduce((sum, e) => sum + MODEL_SOURCES[e.file.split('/').at(-1)!]!.bytes, 0)
        log.section(`${job.name}: ${job.entries.length} file(s), ${gb(total) || '0 MB'} to fetch`)
        if (!job.run) {
            copyList(
                `${job.name} (nothing can be put there from here - bun run setup render --set=${job.name} --models-dir=<folder> or --companion=<url>)`,
                job.entries,
            )
            left += job.entries.length
            continue
        }
        if (unknown.length) copyList(job.name, unknown)
        left += unknown.length
        if (args['dry-run']) {
            for (const entry of known) log.info(`  would fetch models/${entry.path}`)
            continue
        }
        if (known.length) left += (await job.run(known)).length
    }
    if (left) {
        log.error(`${left} file(s) or server(s) still open`)
        process.exit(1)
    }
    log.success(args['dry-run'] ? 'Nothing fetched (--dry-run)' : 'Every file that is needed is there')
}

async function remove() {
    const path = positionals[0]
    if (!path) fail('remove: which file, like "loras/name.safetensors"')
    const servers = await chosenServers()
    if (servers.length !== 1) fail(`remove: from which server? --comfy=${servers.map(s => s.name).join(' | ')}`)
    const server = servers[0]!
    if (server.modelsDir) for (const moved of trashModel(server.modelsDir, path!)) log.step('Moved to', moved)
    else if (server.companion) {
        await companionClient(server.companion).remove(path!)
        log.step('Moved to', `the trash folder of ${server.name}`)
    } else fail(`${server.name}: nothing can be removed from here - it has no models folder and no companion in the settings`)
}

async function stop() {
    for (const server of await chosenServers()) {
        if (!server.companion) continue
        await companionClient(server.companion).stop()
        log.step('Stopped', server.name)
    }
}

async function token() {
    const file = await readSettingsFile()
    if (args.remove) delete file.huggingface
    else {
        const value = secret(args.file, args.env)
        if (!value) fail('token: --file=<file> or --env=<NAME> give it, --remove takes it out')
        file.huggingface = {token: value}
    }
    await saveSettings(file)
    log.step('Saved', args.remove ? 'no Hugging Face token' : 'the Hugging Face token (only readable by you, never printed)')
}

function lora() {
    const file = positionals[0]
    if (!file) fail('lora: which file')
    let report: LoraReport
    try {
        report = checkLora(file!, args.base)
    } catch (e) {
        log.error(message(e))
        process.exit(1)
    }
    if (jsonOutput()) log.json({...report, modules: report.modules.length})
    else {
        log.step('Kind', report.lora ? `a LoRA, rank ${report.ranks.join('/')}, ${report.modules.length} modules` : 'not a LoRA')
        log.step('Trigger', report.trigger ?? styles.muted('none said in the file'))
        if (report.fits !== undefined) log.step('Fits', `${Math.round(report.fits * 100)} % of its modules are in the model`)
        if (report.problem) log.error(report.problem)
    }
    if (report.problem) process.exit(1)
}

function companion() {
    const dir = args.dir
    if (!dir || !existsSync(dir)) fail('companion: --dir=<ComfyUI/models>')
    const secretToken = secret(args['token-file'], args['token-env'])
    const local = ['127.0.0.1', 'localhost', '::1'].includes(args.host!)
    if (!secretToken && !local) fail('companion: a host others reach needs a token - --token-file= or --token-env=')
    const server = Bun.serve({
        hostname: args.host,
        port: Number(args.port),
        idleTimeout: 0,
        fetch: companionHandler(dir!, secretToken),
    })
    log.step('Companion', `${styles.name(`http://${args.host}:${server.port}`)} for ${dir}${secretToken ? ', with a token' : ''}`)
    log.step('Stop', styles.muted('Ctrl+C'))
}

const run: Record<Command, () => unknown> = {list, pull, remove, stop, token, lora, companion}
try {
    await run[command]()
} catch (e) {
    log.error(message(e))
    process.exit(1)
}
