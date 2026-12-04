import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {versionStamp} from '../archive.ts'
import {emptyInput, labInput, PRESETS} from '../lab/input.ts'
import {LAB_NAME, listLabs} from '../lab/store.ts'
import {labWorkflows} from '../lab/workflows.ts'
import {listProjects} from '../project-setup.ts'
import {loadSettings} from '../settings.ts'
import type {LabAsk, LabRun, LabView} from '../../shared/lab.ts'

// The Lab page (#1276): every render is `bun run lab`, started here one after the other - what is asked while one runs waits in
// the queue, as the runs of a project do.

const ROOT = join(import.meta.dir, '..', '..')
const LINES_KEPT = 300

type Job = {name: string; args: string[]; folder: string}

/** The command of what the page asks: checked here as the command checks it, the input in a file of its own. Throws on what is wrong. */
export function labJob(asked: LabAsk, servers: string[], now = versionStamp()): Job {
    const input = labInput(asked.input)
    const known = labWorkflows()
    if (!Array.isArray(asked.workflows) || !asked.workflows.length || asked.workflows.some(w => !known.includes(w)))
        throw new Error('choose one workflow or more')
    const chosen = asked.servers ?? []
    if (!Array.isArray(chosen) || chosen.some(s => !servers.includes(s))) throw new Error('no such server in the settings')
    const name = `lab-${now}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
    if (!LAB_NAME.test(name)) throw new Error('the name of the lab')
    const folder = mkdtempSync(join(tmpdir(), 'lab-input-'))
    const file = join(folder, 'input.json')
    writeFileSync(file, JSON.stringify(input))
    return {
        name,
        folder,
        args: [
            `--input=${file}`,
            `--name=${name}`,
            `--workflows=${asked.workflows.join(',')}`,
            ...(chosen.length ? [`--comfy=${chosen.join(',')}`] : []),
            ...(chosen.length > 1 ? ['--per-server'] : []),
        ],
    }
}

export class LabRunner {
    #proc: ReturnType<typeof Bun.spawn> | undefined
    #queue: Job[] = []
    #state: Omit<LabRun, 'waiting'> = {running: false, lines: []}
    constructor(private readonly root = ROOT) {}

    state(): LabRun {
        return {...this.#state, lines: [...this.#state.lines], waiting: this.#queue.map(job => job.name)}
    }

    async view(): Promise<LabView> {
        const {comfy} = await loadSettings()
        return {
            presets: Object.entries(PRESETS).map(([id, p]) => ({id, title: p.title, input: p.input})),
            defaults: emptyInput,
            workflows: labWorkflows(),
            servers: comfy.filter(s => s.engine !== 'wan2gp').map(s => s.name),
            labs: listLabs().slice(0, 30),
            run: this.state(),
            projects: listProjects(),
        }
    }

    async start(asked: LabAsk): Promise<LabRun> {
        const {comfy} = await loadSettings()
        // two asked within one second have names of their own
        let stamp = versionStamp()
        while (this.#queue.some(job => job.name.endsWith(stamp)) || this.#state.name?.endsWith(stamp)) stamp = `${stamp}-b`
        this.#queue.push(
            labJob(
                asked,
                comfy.map(s => s.name),
                stamp,
            ),
        )
        this.#next()
        return this.state()
    }

    stop(): LabRun {
        for (const job of this.#queue) rmSync(job.folder, {recursive: true, force: true})
        this.#queue = []
        this.#proc?.kill('SIGINT')
        return this.state()
    }

    #next() {
        if (this.#proc) return
        const job = this.#queue.shift()
        if (!job) return
        this.#state = {running: true, name: job.name, lines: []}
        const proc = Bun.spawn(['bun', join(this.root, 'tools', 'lab.ts'), ...job.args], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0', FEVERSLOP_QUIET: ''},
        })
        this.#proc = proc
        const read = async (stream: ReadableStream<Uint8Array>) => {
            let rest = ''
            const decoder = new TextDecoder()
            for await (const chunk of stream) {
                const lines = (rest + decoder.decode(chunk, {stream: true})).split(/\r?\n/)
                rest = lines.pop() ?? ''
                this.#state.lines = [...this.#state.lines, ...lines.filter(l => l.trim())].slice(-LINES_KEPT)
            }
            if (rest.trim()) this.#state.lines.push(rest)
        }
        void Promise.all([read(proc.stdout), read(proc.stderr), proc.exited]).then(([, , code]) => {
            this.#state = {...this.#state, running: false, exit: code}
            this.#proc = undefined
            rmSync(job.folder, {recursive: true, force: true})
            this.#next()
        })
    }
}

/** "Use in project": the settings of a lab as an instruction for one shot - `bun run lab --use`. Waits for it and answers with what it said. */
export async function useLab(asked: {lab: string; project: string; shot: string}, root = ROOT): Promise<{said: string[]}> {
    if (!LAB_NAME.test(asked.lab) || !listProjects().includes(asked.project) || !/^[a-z0-9-]+:[a-z0-9]+$/.test(asked.shot))
        throw new Error('which lab, which project, and which shot (like beat-03:shot2)')
    const proc = Bun.spawn(['bun', join(root, 'tools', 'lab.ts'), `--use=${asked.lab}`, `--project=${asked.project}`, `--shot=${asked.shot}`], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {...process.env, NO_COLOR: '1', FORCE_COLOR: '0'},
    })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    const said = `${out}${err}`
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
    if (code !== 0) throw new Error(said.at(-1) ?? 'the instruction could not be added')
    return {said: said.slice(-6)}
}
