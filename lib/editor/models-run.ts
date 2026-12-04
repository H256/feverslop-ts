import {join} from 'node:path'
import {modelCatalog} from '../models/catalog.ts'
import {companionClient} from '../models/companion.ts'
import {defaultWorkflows, workflowNames} from '../models/needs.ts'
import {loadSettings} from '../settings.ts'
import type {ModelAction, ModelRun, ModelCatalog} from '../../shared/workspace.ts'
import {saidWrong} from './new-project.ts'

// The model files in the workspace (#1270): the state is what `bun run models --json` says, a download is `bun run models pull`,
// started here and stopped here. One download at a time; one that was stopped goes on where it was with the next one.

const ROOT = join(import.meta.dir, '..', '..')
const LINES_KEPT = 200
const WORKFLOW = /^[a-z0-9][a-z0-9-]*$/
const PATH = /^[a-z_]+\/[^\r\n]+$/

export async function readModels(all: boolean): Promise<ModelCatalog> {
    const {comfy} = await loadSettings()
    return modelCatalog(comfy, all ? workflowNames() : defaultWorkflows())
}

/** The arguments of `bun run models` an action of the page comes to. Throws on what is no usable value. */
export function modelsArgs(action: ModelAction, servers: string[], workflows = workflowNames()): string[] {
    if (!action.server || !servers.includes(action.server)) throw new Error(`no server "${action.server}" in the settings`)
    if (action.type === 'remove') {
        if (typeof action.path !== 'string' || !PATH.test(action.path)) throw new Error('remove: which model file')
        return ['remove', action.path, `--comfy=${action.server}`]
    }
    if (action.type !== 'pull') throw new Error('models: pull, stop or remove')
    const asked = action.workflows ?? []
    const unknown = asked.filter(name => !WORKFLOW.test(name) || !workflows.includes(name))
    if (unknown.length) throw new Error(`no workflow "${unknown[0]}"`)
    return ['pull', ...(asked.length ? asked : ['--defaults']), `--comfy=${action.server}`]
}

const command = (args: string[], root: string) =>
    Bun.spawn(['bun', join(root, 'tools', 'models.ts'), ...args], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0', FEVERSLOP_QUIET: ''},
    })

export class ModelDownloads {
    #proc: ReturnType<typeof command> | undefined
    #state: ModelRun = {running: false, lines: []}
    constructor(private readonly root = ROOT) {}

    state(): ModelRun {
        return {...this.#state, lines: [...this.#state.lines]}
    }

    async #read(stream: ReadableStream<Uint8Array>) {
        let rest = ''
        const decoder = new TextDecoder()
        for await (const chunk of stream) {
            const lines = (rest + decoder.decode(chunk, {stream: true})).split(/\r?\n/)
            rest = lines.pop() ?? ''
            this.#state.lines = [...this.#state.lines, ...lines.filter(line => line.trim())].slice(-LINES_KEPT)
        }
        if (rest.trim()) this.#state.lines.push(rest)
    }

    async act(action: ModelAction): Promise<ModelRun> {
        const {comfy} = await loadSettings()
        if (action.type === 'stop') {
            this.#proc?.kill('SIGINT')
            // a companion goes on without its caller: it is told too
            for (const server of comfy)
                if (server.companion && (!action.server || server.name === action.server)) await companionClient(server.companion).stop()
            await this.#proc?.exited
            return this.state()
        }
        const args = modelsArgs(
            action,
            comfy.map(server => server.name),
        )
        if (this.#state.running) throw new Error('a download is running - wait for it or stop it')
        if (action.type === 'remove') {
            const proc = command(args, this.root)
            const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
            if (code !== 0) throw new Error(saidWrong(`${out}\n${err}`))
            return this.state()
        }
        this.#state = {running: true, server: action.server, lines: []}
        const proc = (this.#proc = command(args, this.root))
        void Promise.all([this.#read(proc.stdout), this.#read(proc.stderr), proc.exited]).then(([, , code]) => {
            this.#state = {...this.#state, running: false, exit: code}
            this.#proc = undefined
        })
        return this.state()
    }
}
