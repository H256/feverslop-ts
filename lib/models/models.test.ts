import {afterAll, describe, expect, test} from 'bun:test'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {entryOn, serverView, wanted, type ServerFiles} from './catalog.ts'
import {companionHandler} from './companion.ts'
import {downloadModel} from './download.ts'
import {listModelFiles, modelPath, trashModel} from './files.ts'
import {loraReport, readHeader} from './lora.ts'
import {modelsArgs} from '../editor/models-run.ts'
import {defaultWorkflows, modelsOfWorkflow, workflowNames} from './needs.ts'
import {MODEL_SOURCES, type ModelSource} from './sources.ts'

// #1270: the files a workflow needs, what a server has of them, and the way they get there. No server and no host is asked.
const dir = mkdtempSync(join(tmpdir(), 'models-'))
afterAll(() => rmSync(dir, {recursive: true, force: true}))
const folder = (name: string) => {
    const path = join(dir, name)
    mkdirSync(path, {recursive: true})
    return path
}

const content = new TextEncoder().encode('weights '.repeat(1000))
const source: ModelSource = {
    url: 'https://huggingface.co/some/repo/resolve/main/a.safetensors',
    bytes: content.length,
    sha256: new Bun.CryptoHasher('sha256').update(content).digest('hex'),
    page: 'https://huggingface.co/some/repo',
}
/** A host that serves the content, ranges included - and notes what it was asked. */
function host(options: {redirect?: boolean; cut?: number; status?: number} = {}) {
    const asked: {url: string; range?: string; auth?: string}[] = []
    const fetch = async (url: string, init: RequestInit) => {
        const headers = init.headers as Record<string, string>
        asked.push({url, range: headers.Range, auth: headers.Authorization})
        if (options.status) return new Response('no', {status: options.status})
        if (options.redirect && new URL(url).hostname === 'huggingface.co')
            return new Response(null, {status: 302, headers: {location: 'https://cdn.example/a'}})
        const from = Number(/bytes=(\d+)-/.exec(headers.Range ?? '')?.[1] ?? 0)
        const body = content.slice(from, options.cut)
        return new Response(body, {
            status: from ? 206 : 200,
            headers: from ? {'content-range': `bytes ${from}-${content.length - 1}/${content.length}`} : {'content-length': String(content.length)},
        })
    }
    return {fetch, asked}
}

describe('what a workflow needs', () => {
    test('every shipped workflow builds, and each of its files has a role and a folder', async () => {
        for (const name of workflowNames()) {
            const found = await modelsOfWorkflow(name)
            expect({name, error: found.error}).toEqual({name, error: undefined})
            for (const model of found.models) expect(model.folder).toBeTruthy()
        }
    })
    test('the default clip workflow: only its own model, with the upscaler and both VAEs told apart', async () => {
        const {models} = await modelsOfWorkflow('h3-ref2video-prism-2pass')
        expect(Object.fromEntries(models.map(m => [m.file, m.role]))).toEqual({
            'minimax_h3_video_vae_fp16.safetensors': 'video VAE',
            'minimax_h3_audio_vae_fp32.safetensors': 'audio VAE',
            'PRISM_DMAD_PDMD_int8.safetensors': 'main model',
            'qwen3vl_32b_minimax_h3_int8_convrot.safetensors': 'text encoder',
            'minimax_h3_latent_upscaler_3d_bf16.safetensors': 'upscaler',
        })
    })
    test('every file of the default workflows has a known source', async () => {
        for (const name of defaultWorkflows())
            for (const model of (await modelsOfWorkflow(name)).models)
                expect({file: model.file, known: !!MODEL_SOURCES[model.file]}).toEqual({file: model.file, known: true})
    })
})

describe('a server', () => {
    const have = (files: [string, {bytes?: number; partial?: boolean}][]): ServerFiles => ({
        way: 'folder',
        files: new Map(files),
        nodes: new Set(['VAELoader']),
    })
    const model = {folder: 'vae', file: 'a.safetensors', role: 'VAE' as const}
    test('present, missing, unfinished and of the wrong size', () => {
        expect(entryOn(model, have([]), source).state).toBe('missing')
        expect(entryOn(model, have([['vae/a.safetensors', {bytes: source.bytes}]]), source).state).toBe('present')
        expect(entryOn(model, have([['vae/a.safetensors', {bytes: 3}]]), source).state).toBe('wrong size')
        expect(entryOn(model, have([['vae/a.safetensors', {bytes: 3, partial: true}]]), source).state).toBe('partial')
        // only ComfyUI's list: there, size unknown
        expect(entryOn(model, have([['vae/a.safetensors', {}]]), source).state).toBe('present')
        // the older folder name counts
        expect(entryOn({...model, folder: 'text_encoders'}, have([['clip/a.safetensors', {}]]), undefined)).toMatchObject({
            path: 'clip/a.safetensors',
            state: 'present',
        })
    })
    test('a pull fetches what is missing once - a wrong size only when asked to replace it', () => {
        const view = serverView(
            {url: 'http://x', name: 'x'},
            have([['vae/b.safetensors', {bytes: 1}]]),
            ['one', 'two'].map(workflow => ({workflow, nodes: ['VAELoader'], models: [model, {...model, file: 'b.safetensors'}]})),
            {'a.safetensors': source, 'b.safetensors': source},
        )
        expect(wanted(view).map(e => e.path)).toEqual(['vae/a.safetensors'])
        expect(wanted(view, true).map(e => e.path)).toEqual(['vae/a.safetensors', 'vae/b.safetensors'])
        expect(view.workflows[0]!.ready).toBe(false)
    })
})

describe('a download', () => {
    test('goes on where it stopped, and is only used once size and checksum match', async () => {
        const target = join(folder('resume'), 'vae', 'a.safetensors')
        const cut = host({cut: 100})
        await expect(downloadModel(source, target, {fetch: cut.fetch})).rejects.toThrow('goes on from there')
        expect(existsSync(target)).toBe(false)
        const rest = host()
        await downloadModel(source, target, {fetch: rest.fetch})
        expect(rest.asked[0]!.range).toBe('bytes=100-')
        expect(readFileSync(target)).toEqual(Buffer.from(content))
    })
    test('wrong content is removed and said', async () => {
        const target = join(folder('wrong'), 'a.safetensors')
        await expect(downloadModel({...source, sha256: '0'.repeat(64)}, target, {fetch: host().fetch})).rejects.toThrow('SHA-256')
        expect(existsSync(target) || existsSync(`${target}.part`)).toBe(false)
    })
    test('a source with another size than the catalog is not fetched', async () => {
        await expect(downloadModel({...source, bytes: source.bytes + 1}, join(folder('size'), 'a'), {fetch: host().fetch})).rejects.toThrow('the catalog')
    })
    test('the token goes to Hugging Face only, and a gated file says what to do without naming it', async () => {
        const there = host({redirect: true})
        await downloadModel(source, join(folder('token'), 'a'), {fetch: there.fetch, token: 'hf_secret'})
        expect(there.asked.map(a => a.auth)).toEqual(['Bearer hf_secret', undefined])
        const gated = downloadModel(source, join(folder('gated'), 'a'), {fetch: host({status: 403}).fetch, token: 'hf_secret'})
        await expect(gated).rejects.toThrow('gated')
        await gated.catch((e: Error) => expect(e.message).not.toContain('hf_secret'))
    })
})

describe('a models folder', () => {
    test('nothing leaves it: no "..", no link out, and what is removed goes to the trash', () => {
        const root = folder('root')
        for (const path of ['../x', 'vae/../../x', 'vae', '/etc/passwd', '.trash/a', 'vae\\a/b']) expect(() => modelPath(root, path)).toThrow()
        mkdirSync(join(dir, 'outside'), {recursive: true})
        mkdirSync(join(root, 'vae'), {recursive: true})
        symlinkSync(join(dir, 'outside'), join(root, 'vae', 'link'), 'junction') // a junction needs no right on Windows, elsewhere the type is ignored
        writeFileSync(join(root, 'vae', 'a.safetensors'), 'abc')
        writeFileSync(join(root, 'vae', 'b.safetensors.part'), 'ab')
        expect(listModelFiles(root)).toEqual([
            {path: 'vae/a.safetensors', bytes: 3},
            {path: 'vae/b.safetensors', bytes: 2, partial: true},
        ])
        expect(() => modelPath(root, 'vae/link')).toThrow('outside')
        const [moved] = trashModel(root, 'vae/a.safetensors')
        expect(readFileSync(moved!, 'utf8')).toBe('abc')
        expect(listModelFiles(root).map(f => f.path)).toEqual(['vae/b.safetensors'])
    })
})

describe('the companion', () => {
    test('asks for its token, fetches only files of its catalog, and lists them', async () => {
        const root = folder('companion')
        const there = host()
        const handle = companionHandler(root, 'tok', {sources: {'a.safetensors': source}, fetch: there.fetch})
        const ask = (path: string, init: RequestInit = {}, token = 'tok') =>
            handle(new Request(`http://c${path}`, {...init, headers: {authorization: `Bearer ${token}`}}))
        expect((await ask('/health', {}, 'no')).status).toBe(401)
        const post = (files: string[]) => ask('/models/download', {method: 'POST', body: JSON.stringify({files})})
        expect((await post(['vae/other.safetensors'])).status).toBe(400)
        expect((await post(['../a.safetensors'])).status).toBe(400)
        expect((await post(['vae/a.safetensors'])).status).toBe(202)
        for (let i = 0; i < 200 && ((await (await ask('/health')).json()) as {busy: boolean}).busy; i++) await Bun.sleep(10)
        expect(await (await ask('/models/files')).json()).toEqual({files: [{path: 'vae/a.safetensors', bytes: source.bytes}]})
        expect((await ask('/models/vae/a.safetensors', {method: 'DELETE'})).status).toBe(200)
        expect(listModelFiles(root)).toEqual([])
    })
})

describe('a LoRA file', () => {
    const file = (name: string, header: object) => {
        const json = Buffer.from(JSON.stringify(header))
        const length = Buffer.alloc(8)
        length.writeBigUInt64LE(BigInt(json.length))
        const path = join(folder('lora'), name)
        writeFileSync(path, Buffer.concat([length, json]))
        return path
    }
    const lora = {
        __metadata__: {'modelspec.trigger_phrase': 'glowfish'},
        'diffusion_model.blocks.0.attn.lora_A.weight': {shape: [16, 100]},
        'diffusion_model.blocks.0.attn.lora_B.weight': {shape: [100, 16]},
    }
    test('its rank, trigger word and whether it fits the model', () => {
        const header = readHeader(file('l', lora))
        const base = readHeader(file('b', {'blocks.0.attn.weight': {shape: [100, 100]}}))
        expect(loraReport(header, base)).toEqual({lora: true, ranks: [16], modules: ['blocks.0.attn'], trigger: 'glowfish', fits: 1})
        const other = readHeader(file('o', {'layers.0.weight': {shape: [1, 1]}}))
        expect(loraReport(header, other).problem).toContain('does not fit')
    })
    test('full weights are blocked', () => {
        expect(loraReport(readHeader(file('f', {'blocks.0.attn.weight': {shape: [100, 100]}}))).problem).toContain('not a LoRA')
    })
    test('a file that is no safetensors file says so', () => {
        const path = join(folder('lora'), 'junk')
        writeFileSync(path, 'junk')
        expect(() => readHeader(path)).toThrow('safetensors')
    })
})

describe('what the workspace may ask', () => {
    test('only known servers, workflows and model paths become a command', () => {
        const servers = ['gpu']
        const workflows = ['krea2-image']
        expect(modelsArgs({type: 'pull', server: 'gpu'}, servers, workflows)).toEqual(['pull', '--defaults', '--comfy=gpu'])
        expect(modelsArgs({type: 'pull', server: 'gpu', workflows: ['krea2-image']}, servers, workflows)).toEqual(['pull', 'krea2-image', '--comfy=gpu'])
        expect(modelsArgs({type: 'remove', server: 'gpu', path: 'vae/a.safetensors'}, servers, workflows)).toEqual([
            'remove',
            'vae/a.safetensors',
            '--comfy=gpu',
        ])
        expect(() => modelsArgs({type: 'pull', server: 'other'}, servers, workflows)).toThrow('no server')
        expect(() => modelsArgs({type: 'pull', server: 'gpu', workflows: ['--dir=/']}, servers, workflows)).toThrow('no workflow')
        expect(() => modelsArgs({type: 'remove', server: 'gpu', path: '--all'}, servers, workflows)).toThrow('which model')
    })
})
