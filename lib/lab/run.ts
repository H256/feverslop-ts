import {copyFileSync, existsSync, mkdirSync, writeFileSync} from 'node:fs'
import {dirname, extname, join} from 'node:path'
import {type PreviewOptions, resolveSeed} from '../../comfy/helpers.ts'
import type {FilmVideoWorkflowOptions} from '../../comfy/workflows/h3-ref2video-film.ts'
import {probeVideo} from '../assemble.ts'
import {defaults, type RenderConfig} from '../config.ts'
import {filmDefaults} from '../film/config.ts'
import {log, styles} from '../log.ts'
import {loadWorkflow, Renderer, type RenderWhat} from '../render.ts'
import type {RenderSpec} from '../render-spec.ts'
import type {ComfyServer} from '../settings.ts'
import type {LabEntry, LabInput, LabResult} from '../../shared/lab.ts'
import {labClip} from './clip.ts'
import {compareSheet} from './sheet.ts'
import {labDir, writeLab} from './store.ts'

// A Lab run (#1276): the input drawn into reference pictures once, then rendered on every workflow (and server) asked, with one
// seed, and the sheet that sets them side by side. Each render goes through the project renderer: the same servers, queue and jobs.

export type LabTarget = {workflow: string; server?: string}
export const targetName = (t: LabTarget) =>
    [t.workflow, t.server]
        .filter(Boolean)
        .join('@')
        .replace(/[^a-z0-9@.-]+/gi, '_')

/** The entry of a run before anything is rendered: the prompt as a film would have it, the seed every target gets. */
export function newLab(name: string, input: LabInput, targets: LabTarget[], now = new Date()): LabEntry {
    const {clip} = labClip(input)
    return {
        name,
        made: now.toISOString(),
        input,
        seed: input.seed === -1 ? resolveSeed(-1) : input.seed,
        prompt: clip.prompt,
        results: targets.map(t => ({...t})),
    }
}

export function saveSheet(entry: LabEntry) {
    const dir = labDir(entry.name)
    mkdirSync(dir, {recursive: true})
    writeFileSync(join(dir, 'prompt.txt'), `${entry.prompt}\n`)
    writeFileSync(join(dir, 'compare.html'), compareSheet(entry))
    entry.sheet = 'compare.html'
    writeLab(entry)
}

const own = (file: string, what: string) => {
    if (!existsSync(file)) throw new Error(`${what}: no file ${file}`)
    return file
}

/** What a Lab renders with: the defaults of a project, the workflow of the target, a draft as a preview renders. */
const configOf = (workflow: string): RenderConfig => ({
    ...defaults,
    videoWorkflow: workflow,
    imageWorkflow: filmDefaults.imageWorkflow,
    leakRetries: 0,
    qaRetries: 0,
})

export async function runLab(entry: LabEntry, servers: ComfyServer[]) {
    const dir = labDir(entry.name)
    const {input} = entry
    const {clip, pictures} = labClip(input)
    mkdirSync(dir, {recursive: true})
    // the user's own pictures are taken as they are
    const given: Record<string, string> = {character: input.personPicture.trim(), location: input.placePicture.trim()}
    for (const picture of pictures) {
        const file = given[picture.kind]
        if (!file) continue
        mkdirSync(dirname(join(dir, picture.file)), {recursive: true})
        copyFileSync(own(file, `the picture of the ${picture.kind}`), join(dir, picture.file))
    }
    let start: string | undefined
    if (input.start.trim()) {
        start = `input/start${extname(input.start) || '.png'}`
        mkdirSync(join(dir, 'input'), {recursive: true})
        copyFileSync(own(input.start.trim(), 'the start picture'), join(dir, start))
    }
    saveSheet(entry)

    const rendererFor = (target: LabTarget) => {
        const used = target.server ? servers.filter(s => s.name === target.server) : servers
        return new Renderer(`lab-${entry.name}`, dir, configOf(target.workflow), used)
    }
    const missing = pictures.filter(p => !existsSync(join(dir, p.file)))
    if (missing.length) {
        using renderer = rendererFor({workflow: filmDefaults.videoWorkflow})
        for (const picture of missing) await renderer.renderPicture({...picture, seed: entry.seed})
        await renderer.freeMemory()
    }

    for (const [index, result] of entry.results.entries()) {
        const target: LabTarget = {workflow: result.workflow, ...(result.server ? {server: result.server} : {})}
        const file = `videos/${targetName(target)}.mp4`
        const started = Date.now()
        try {
            using renderer = rendererFor(target)
            const video = join(dir, file)
            mkdirSync(dirname(video), {recursive: true})
            const preview: PreviewOptions | undefined = input.quality === 'draft' ? defaults.preview : undefined
            const spec: RenderSpec = {kind: 'clip', id: `lab-${targetName(target)}`, parts: [clip.prompt, entry.seed, input.quality, clip.frames]}
            const what: RenderWhat = {
                label: `lab ${targetName(target)}`,
                spec,
                kind: 'clip',
                workflow: target.workflow,
                resolution: input.quality === 'draft' ? `preview ${defaults.preview.scale}` : -1,
            }
            try {
                await renderer.render(what, video, '.mp4', async () => {
                    const module = await loadWorkflow<{
                        default: (o: FilmVideoWorkflowOptions) => ReturnType<typeof import('../../comfy/workflows/h3-ref2video-film.ts').default>
                        renderFrames?: (n: number) => number
                    }>(target.workflow)
                    const remote = `feverslop-ts/lab-${entry.name}`
                    const referenced = clip.assets.pictures.filter(p => p.kind !== 'frame')
                    const uploads = [...referenced.map(p => p.file), ...(start ? [start] : [])].map(path => ({from: join(dir, path), to: `${remote}/${path}`}))
                    const made = module.default({
                        prompt: clip.prompt,
                        pictures: referenced.map(p => `${remote}/${p.file}`),
                        ...(start ? {startFrame: `${remote}/${start}`} : {}),
                        ...(preview ? {preview} : {}),
                        frames: module.renderFrames?.(clip.frames) ?? clip.frames,
                        seed: entry.seed,
                        resolution: -1,
                        aspect: defaults.videoAspect,
                        filenamePrefix: `${remote}/videos/${targetName(target)}`,
                    })
                    return {result: made, uploads, meta: {seed: entry.seed}}
                })
            } finally {
                renderer.settle(video)
            }
            const info = await probeVideo(video)
            entry.results[index] = {...target, file, took: (Date.now() - started) / 1000, size: `${info.width}x${info.height}`} satisfies LabResult
            log.step('Saved', `${join(dir, file)} ${styles.muted(`${info.width}x${info.height}`)}`)
        } catch (e) {
            // one workflow that fails leaves the others to be compared
            entry.results[index] = {...target, error: e instanceof Error ? e.message : String(e)}
            log.warn(`${targetName(target)}: ${entry.results[index]!.error}`)
        }
        saveSheet(entry)
    }
}
