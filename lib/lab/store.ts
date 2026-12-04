import {existsSync, mkdirSync, readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {writeJsonFile} from '../json-file.ts'
import type {LabEntry} from '../../shared/lab.ts'

// The Lab's own folder (#1276): labs/<name>/ with lab.json, the prompt, the pictures, the clips and compare.html. Nothing of a
// project is read or written.

export const LABS_DIR = 'labs'
export const LAB_NAME = /^[a-z0-9][a-z0-9-]{0,60}$/
export const labDir = (name: string) => {
    if (!LAB_NAME.test(name)) throw new Error(`a lab's name: lowercase letters, digits and "-", got "${name}"`)
    return join(LABS_DIR, name)
}

export function readLab(name: string): LabEntry | undefined {
    const file = join(labDir(name), 'lab.json')
    if (!existsSync(file)) return undefined
    return JSON.parse(readFileSync(file, 'utf8')) as LabEntry
}

export function writeLab(entry: LabEntry) {
    const dir = labDir(entry.name)
    mkdirSync(dir, {recursive: true})
    writeJsonFile(join(dir, 'lab.json'), entry)
}

/** The labs there are, the newest first. A folder that cannot be read is left out. */
export function listLabs(): LabEntry[] {
    if (!existsSync(LABS_DIR)) return []
    return readdirSync(LABS_DIR)
        .flatMap(name => {
            try {
                const entry = LAB_NAME.test(name) ? readLab(name) : undefined
                return entry ? [entry] : []
            } catch {
                return []
            }
        })
        .sort((a, b) => b.made.localeCompare(a.made))
}
