import {closeSync, openSync, readSync, statSync} from 'node:fs'

// A LoRA file looked at by its safetensors header only (#1270): is it a LoRA at all, what is its rank, what trigger word does it
// say, and - with the model's own file next to it - does it fit that model. Full weights in a LoRA folder are blocked: ComfyUI would
// load them as a LoRA and change nothing, or fail minutes into a render.

export type Header = {tensors: Record<string, {shape: number[]}>; metadata: Record<string, string>}
export type LoraReport = {
    lora: boolean
    /** the ranks its matrices have, smallest first */
    ranks: number[]
    /** the modules of the model it changes */
    modules: string[]
    trigger?: string
    /** the share of its modules the base model has, 0..1 - only with the model's header */
    fits?: number
    /** why it may not be used */
    problem?: string
}

const MAX_HEADER = 100 * 1024 * 1024

/** The header of a safetensors file: its tensors and metadata, read without the weights. */
export function readHeader(file: string): Header {
    const size = statSync(file).size
    const handle = openSync(file, 'r')
    try {
        const length = Buffer.alloc(8)
        if (readSync(handle, length, 0, 8, 0) !== 8) throw new Error('not a safetensors file: too short')
        const bytes = Number(length.readBigUInt64LE())
        if (!bytes || bytes > MAX_HEADER || bytes > size - 8) throw new Error('not a safetensors file: no header')
        const text = Buffer.alloc(bytes)
        readSync(handle, text, 0, bytes, 8)
        const parsed = JSON.parse(text.toString('utf8')) as Record<string, unknown>
        const {__metadata__, ...tensors} = parsed
        return {tensors: tensors as Header['tensors'], metadata: (__metadata__ ?? {}) as Record<string, string>}
    } finally {
        closeSync(handle)
    }
}

// the two spellings of the down matrix of a LoRA, as the trainers write them - names of tensors, not words of a text
const DOWN = ['.lora_down.weight', '.lora_A.weight', '.lora_A.default.weight']
const PREFIXES = ['diffusion_model.', 'transformer.', 'model.diffusion_model.']

const bare = (name: string) => {
    const prefix = PREFIXES.find(p => name.startsWith(p))
    return prefix ? name.slice(prefix.length) : name
}

export function loraReport(header: Header, base?: Header): LoraReport {
    const ranks = new Set<number>(),
        modules = new Set<string>()
    for (const [name, tensor] of Object.entries(header.tensors)) {
        const suffix = DOWN.find(end => name.endsWith(end))
        if (!suffix) continue
        modules.add(bare(name.slice(0, -suffix.length)))
        if (tensor.shape?.[0] !== undefined) ranks.add(tensor.shape[0])
    }
    const trigger = header.metadata['modelspec.trigger_phrase']?.trim() || header.metadata.trigger_word?.trim() || undefined
    const report: LoraReport = {
        lora: modules.size > 0,
        ranks: [...ranks].sort((a, b) => a - b),
        modules: [...modules].sort(),
        ...(trigger ? {trigger} : {}),
    }
    if (!report.lora) return {...report, problem: 'not a LoRA: no LoRA matrices in it - full model weights belong in diffusion_models/, not in loras/'}
    if (base) {
        const known = new Set(Object.keys(base.tensors).map(name => bare(name.replace(/\.weight$/, ''))))
        report.fits = report.modules.filter(module => known.has(module)).length / report.modules.length
        if (report.fits < 0.5) report.problem = `does not fit the model: only ${Math.round(report.fits * 100)} % of its modules are in it`
    }
    return report
}

export function checkLora(file: string, baseFile?: string): LoraReport {
    return loraReport(readHeader(file), baseFile ? readHeader(baseFile) : undefined)
}
