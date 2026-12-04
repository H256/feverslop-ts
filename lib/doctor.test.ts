import {removeHeld} from './previous-output.ts'
import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {doctor, firstFix, type Probes} from './doctor.ts'
import {modelsOfWorkflows} from './models/needs.ts'

// #828: what the machine has and what to do about what it lacks. The servers and the PATH are stood in for: no server is asked.
const dir = mkdtempSync(join(tmpdir(), 'doctor-'))
const before = {...process.env}
const settings = (content: object | undefined) => {
    const file = join(dir, `settings-${Math.random().toString(36).slice(2)}.json`)
    if (content) writeFileSync(file, JSON.stringify(content))
    process.env.FEVERSLOP_SETTINGS = file
}
beforeAll(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith('FEVERSLOP_') || name === 'COMFY') delete process.env[name]
    process.env.FEVERSLOP_LIBRARY = join(dir, 'library')
})
afterAll(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith('FEVERSLOP_')) delete process.env[name]
    Object.assign(process.env, before)
    removeHeld(dir)
})

// a server that has every node and model the default workflows name: its /object_info, as ComfyUI gives it
const everything = await (async () => {
    const names = await modelsOfWorkflows(['krea2-image', 'h3-sequence-to-sheet-prism', 'h3-ref2video-prism-2pass', 'h3-ref2video-film-prism-2pass'])
    const info: Record<string, unknown> = Object.fromEntries(names.flatMap(n => n.nodes).map(node => [node, {input: {required: {}}}]))
    info.Loader = {input: {required: {file: [names.flatMap(n => n.models.map(m => `some/folder/${m.file}`))]}}}
    return info
})()
const there: Probes = {
    models: async () => ['a-model'],
    pictures: async () => true,
    comfy: async () => ({device: 'cuda:0 Some GPU', freeGb: 24}),
    onPath: () => true,
    freeGb: () => 500,
    objectInfo: async () => everything,
}
const state = (checks: Awaited<ReturnType<typeof doctor>>) => Object.fromEntries(checks.map(check => [check.what, check.state]))

describe('doctor', () => {
    test('a machine with nothing set up: what a run needs is missing, each with its fix', async () => {
        settings(undefined)
        const gone = async () => {
            throw new Error('ECONNREFUSED')
        }
        const checks = await doctor({...there, models: gone, comfy: gone, onPath: program => program !== 'uv'})
        expect(state(checks)).toMatchObject({
            'Settings file': 'note',
            'LLM server': 'missing',
            'ComfyUI localhost:8188': 'missing',
            ffmpeg: 'ready',
            uv: 'missing',
        })
        expect(checks.find(c => c.what === 'LLM server')?.fix).toBe('bun run setup llm')
        // no server was ever set: the address is the default, and the fix says so
        expect(checks.find(c => c.what === 'ComfyUI localhost:8188')?.fix).toContain('no server is set')
        expect(firstFix(checks)).toBe('LLM server: bun run setup llm')
        // everything that is not ready says what to do
        for (const check of checks.filter(c => c.state === 'missing')) expect(check.fix).toBeTruthy()
    })

    test('everything there: nothing missing, nothing to fix', async () => {
        settings({llm: {url: 'http://llm/v1'}, comfy: [{url: 'http://gpu:8188', name: 'gpu'}]})
        const checks = await doctor(there)
        expect(checks.filter(c => c.state === 'missing')).toEqual([])
        expect(firstFix(checks)).toBeUndefined()
        expect(checks.find(c => c.what === 'ComfyUI gpu')?.found).toBe('http://gpu:8188 · cuda:0 Some GPU · 24 GB free')
        expect(checks.find(c => c.what === 'LLM model')?.found).toBe('a-model')
    })

    test('one of two render servers down is a note: the other one renders', async () => {
        settings({
            llm: {url: 'http://llm/v1'},
            comfy: [
                {url: 'http://a:8188', name: 'a'},
                {url: 'http://b:8188', name: 'b'},
            ],
        })
        const checks = await doctor({
            ...there,
            comfy: async server => {
                if (server.name === 'a') throw new Error('down')
                return {}
            },
        })
        expect(state(checks)).toMatchObject({'ComfyUI a': 'note', 'ComfyUI b': 'ready'})
        expect(firstFix(checks)).toBeUndefined()
    })

    test('the model: a configured one that the server does not have, several and none chosen', async () => {
        settings({llm: {url: 'http://llm/v1', model: 'wanted'}})
        const absent = await doctor({...there, models: async () => ['other']})
        expect(absent.find(c => c.what === 'LLM model')).toMatchObject({state: 'missing', fix: 'bun run setup llm-model'})
        settings({llm: {url: 'http://llm/v1'}})
        const several = await doctor({...there, models: async () => ['a', 'b']})
        expect(several.find(c => c.what === 'LLM model')?.found).toContain('several models and none chosen')
    })

    // #828: what a workflow needs on the server is found before a run, not minutes into it
    test('a node or a model file a default workflow names and the server lacks: missing, with what to do', async () => {
        settings({llm: {url: 'http://llm/v1'}, comfy: [{url: 'http://gpu:8188', name: 'gpu'}]})
        const lacking = {...everything}
        delete lacking.MiniMaxH3AddGuide
        const files = (lacking.Loader as {input: {required: {file: [string[]]}}}).input.required.file[0]
        lacking.Loader = {input: {required: {file: [files.filter(f => !f.endsWith('qwen_image_vae.safetensors'))]}}}
        const checks = await doctor({...there, objectInfo: async () => lacking})
        const image = checks.find(c => c.what === 'Workflow krea2-image')!
        expect(image).toMatchObject({state: 'missing', found: 'models not there: qwen_image_vae.safetensors'})
        expect(image.fix).toBe('bun run models pull krea2-image')
        expect(checks.filter(c => c.what.startsWith('Workflow') && c.found.includes('MiniMaxH3AddGuide')).length).toBeGreaterThan(0)
        // the node list not readable: a note, not a fault
        const unread = await doctor({...there, objectInfo: async () => Promise.reject(new Error('timeout'))})
        expect(unread.find(c => c.what === 'Workflows')?.state).toBe('note')
    })

    test('a model that takes no pictures is a note with what it is needed for', async () => {
        settings({llm: {url: 'http://llm/v1'}})
        const checks = await doctor({...there, pictures: async () => false})
        expect(checks.find(c => c.what === 'Reading pictures')).toMatchObject({state: 'note', fix: 'bun run setup vision'})
    })
})
