import {existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync} from 'node:fs'
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'

// The model files in a models/ folder this machine can read and write (#1270): a server on this machine, a share, or the folder the
// companion serves. Paths are "<folder>/<file>" with "/" whatever the system, spelled as the workflows spell them. Nothing is ever
// deleted: a file taken out goes to <models>/.trash/.

/** A file under models/: its path with "/", its size - and whether it is a download still unfinished (<file>.part). */
export type ModelFile = {path: string; bytes: number; partial?: boolean}

/** The older names ComfyUI reads some folders under: a file there counts too. */
export const FOLDER_ALIASES: Record<string, string[]> = {diffusion_models: ['unet'], text_encoders: ['clip']}
export const PART = '.part'
export const TRASH = '.trash'

const slashed = (path: string) => path.split(sep).join('/')
const inside = (root: string, file: string) => {
    const rel = relative(root, file)
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

/** The file a "<folder>/<file>" names under `root` - refuses what would leave it. */
export function modelPath(root: string, path: string): string {
    const parts = path.split('/')
    if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || part.includes('\\')) || parts[0] === TRASH)
        throw new Error(`not a model path: ${JSON.stringify(path)} - like "vae/name.safetensors"`)
    const file = resolve(root, ...parts)
    if (!inside(resolve(root), file)) throw new Error(`outside the models folder: ${path}`)
    // a folder that is a link elsewhere is the user's own arrangement; a path through it must still end up where it says
    let existing = dirname(file)
    while (!existsSync(existing)) existing = dirname(existing)
    if (existsSync(file) && lstatSync(file).isSymbolicLink() && !inside(realpathSync(root), realpathSync(file)))
        throw new Error(`${path} is a link that leads outside the models folder`)
    return file
}

/** Every file under models/, links leading outside left out. */
export function listModelFiles(root: string): ModelFile[] {
    if (!existsSync(root)) throw new Error(`no such models folder: ${root}`)
    const real = realpathSync(root)
    const files: ModelFile[] = []
    const walk = (dir: string, depth: number) => {
        for (const entry of readdirSync(dir, {withFileTypes: true})) {
            if (entry.name === TRASH || entry.name.startsWith('.')) continue
            const file = join(dir, entry.name)
            let stats
            try {
                if (entry.isSymbolicLink() && !inside(real, realpathSync(file))) continue
                stats = statSync(file)
            } catch {
                continue // a broken link
            }
            if (stats.isDirectory()) {
                if (depth < 6) walk(file, depth + 1)
                continue
            }
            const path = slashed(relative(root, file))
            if (path.endsWith(PART)) files.push({path: path.slice(0, -PART.length), bytes: stats.size, partial: true})
            else files.push({path, bytes: stats.size})
        }
    }
    walk(root, 0)
    return files.sort((a, b) => a.path.localeCompare(b.path))
}

/** Puts a model file (and its unfinished download) into <models>/.trash/ - returns where it went. */
export function trashModel(root: string, path: string, now = new Date()): string[] {
    const file = modelPath(root, path)
    const stamp = now.toISOString().replace(/[:.]/g, '-')
    const moved: string[] = []
    for (const source of [file, `${file}${PART}`]) {
        if (!existsSync(source)) continue
        const target = join(root, TRASH, stamp, slashed(relative(root, source)))
        mkdirSync(dirname(target), {recursive: true})
        renameSync(source, target)
        moved.push(target)
    }
    if (!moved.length) throw new Error(`${path} is not in ${root}`)
    return moved
}
