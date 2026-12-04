import {readdirSync} from 'node:fs'
import {defaults, workflowDir} from '../config.ts'
import {filmDefaults} from '../film/config.ts'
import {loadWorkflow} from '../render.ts'
import {DEFAULTS as REFINISH} from '../refinish.ts'
import {workflowNeeds} from '../workflow-needs.ts'

// What each workflow needs, read from the graph its builder makes (#1270): every loader node names its file, so the list cannot
// drift from what a render asks the server for. The builder is run once with made-up inputs - nothing is sent anywhere.

export type ModelRole = 'main model' | 'text encoder' | 'video VAE' | 'audio VAE' | 'VAE' | 'upscaler' | 'LoRA' | 'frame interpolation'

/** A model file as a loader names it: the folder under ComfyUI's models/ and the path inside it, spelled as the workflow spells it. */
export type NeededModel = {folder: string; file: string; role: ModelRole}
export type WorkflowModels = {workflow: string; models: NeededModel[]; nodes: string[]; error?: string}

/** The loader nodes of the shipped workflows: the input naming the file, the folder it is read from, what it is for. */
const LOADERS: Record<string, {input: string; folder: string; role: ModelRole}> = {
    UNETLoader: {input: 'unet_name', folder: 'diffusion_models', role: 'main model'},
    CheckpointLoaderSimple: {input: 'ckpt_name', folder: 'checkpoints', role: 'main model'},
    CLIPLoader: {input: 'clip_name', folder: 'text_encoders', role: 'text encoder'},
    VAELoader: {input: 'vae_name', folder: 'vae', role: 'VAE'},
    LoraLoaderModelOnly: {input: 'lora_name', folder: 'loras', role: 'LoRA'},
    LoraLoader: {input: 'lora_name', folder: 'loras', role: 'LoRA'},
    UpscaleModelLoader: {input: 'model_name', folder: 'upscale_models', role: 'upscaler'},
    MinimaxH3LatentUpscaler3D: {input: 'model_name', folder: 'latent_upscale_models', role: 'upscaler'},
    FrameInterpolationModelLoader: {input: 'model_name', folder: 'frame_interpolation', role: 'frame interpolation'},
}

/** The custom node packs the nodes of the shipped workflows come with, as ComfyUI names their folders - every other node is ComfyUI's own. */
export const NODE_PACKS: Record<string, string> = {
    VHS_LoadVideo: 'ComfyUI-VideoHelperSuite',
    VHS_VideoCombine: 'ComfyUI-VideoHelperSuite',
    VRAMCleanup: 'comfyui_memory_cleanup',
    MinimaxH3LatentUpscaler3D: 'Comfyui_Minimax_h3_latent_Upscaler',
}

/** Inputs every builder finds what it takes in - the values only have to make a graph. */
const sample = (workflow: string) => ({
    prompt: 'x',
    style: 'x',
    lyrics: 'x',
    seed: 1,
    resolution: -1,
    orientation: 'portrait',
    aspect: '16:9',
    filenamePrefix: 'x',
    image: 'x.png',
    pictures: ['x.png'],
    audios: ['x.flac'],
    song: 'x.flac',
    songStart: 0,
    duration: 1,
    frames: 22,
    denoise: 0.2,
    startFrame: 'x.png',
    video: 'x.mp4',
    pieces: [{start: 0, frames: 2}],
    multiplier: 2,
    size: {width: 640, height: 384},
    model: workflow === 'frame-interpolate' ? defaults.interpolationModel : REFINISH.model,
})

type Node = {class_type: string; inputs: Record<string, unknown>}

/** The graph's loaders: which files, and for a VAE whether sound or pictures go through it - by the inputs it feeds. */
export function modelsOfGraph(graph: Record<string, Node>): NeededModel[] {
    const audio = new Set<string>(),
        video = new Set<string>()
    for (const node of Object.values(graph))
        for (const [input, value] of Object.entries(node.inputs)) {
            if (!Array.isArray(value) || typeof value[0] !== 'string') continue
            if (input === 'audio_vae' || node.class_type === 'VAEDecodeAudio') audio.add(value[0])
            else if (input === 'vae') video.add(value[0])
        }
    const found = new Map<string, NeededModel>()
    for (const [id, node] of Object.entries(graph)) {
        const loader = LOADERS[node.class_type]
        if (!loader) continue
        const file = node.inputs[loader.input]
        if (typeof file !== 'string') continue
        const role: ModelRole = loader.role !== 'VAE' ? loader.role : audio.has(id) ? 'audio VAE' : video.has(id) ? 'video VAE' : 'VAE'
        found.set(`${loader.folder}/${file}`, {folder: loader.folder, file, role})
    }
    return [...found.values()]
}

export const workflowNames = () =>
    readdirSync(workflowDir)
        .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('-builder.ts'))
        .map(file => file.slice(0, -3))
        .sort()

/** The workflows a new project renders with - what `bun run models pull --defaults` fetches for. */
export const defaultWorkflows = () => [...new Set([defaults.imageWorkflow, defaults.sequenceWorkflow, defaults.videoWorkflow, filmDefaults.videoWorkflow])]

/** Of several workflows, one after the other: Bun hands out a module imported twice at once before it is evaluated (#1303). */
export async function modelsOfWorkflows(names: string[]): Promise<WorkflowModels[]> {
    const found: WorkflowModels[] = []
    for (const name of names) found.push(await modelsOfWorkflow(name))
    return found
}

/** The files and nodes of a workflow, from the graph it builds. A workflow that cannot be built from made-up inputs is read from its source instead. */
export async function modelsOfWorkflow(name: string): Promise<WorkflowModels> {
    try {
        const module = await loadWorkflow<{default: (opts: unknown) => {workflow: unknown; output: string}}>(name)
        const result = module.default(sample(name))
        const built = result.workflow as {build: (o: {outputs: Record<string, string>}) => {workflow: Record<string, Node>}}
        const graph = built.build({outputs: {result: result.output}}).workflow
        return {workflow: name, models: modelsOfGraph(graph), nodes: [...new Set(Object.values(graph).map(node => node.class_type))].sort()}
    } catch (e) {
        const read = workflowNeeds(name)
        if (!read.models.length && !read.nodes.length) throw e
        return {
            workflow: name,
            nodes: read.nodes,
            models: read.models.map(file => ({folder: '', file, role: 'main model' as const})),
            // most often comfy/nodes.ts is older than the workflow: the files are named, their folders are not known
            error: `its graph could not be built (bun run comfy:types): ${e instanceof Error ? e.message : String(e)}`,
        }
    }
}
