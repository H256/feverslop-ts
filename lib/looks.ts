import {existsSync, mkdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {LOOKS, type Look} from '../shared/looks.ts'
import {styleLine} from '../shared/style-tags.ts'
import {writeJsonFile} from './json-file.ts'
import {libraryDir} from './library.ts'

// The looks there are (#1277): those shipped (shared/looks.ts) and the user's own, kept in the library (looks.json) - with the
// workflows the user saw a look hold on, and one preview picture per look, made on the user's servers (looks/<id>.png).

export type LooksFile = {looks: Look[]; tested: Record<string, string[]>}

const fileIn = (library: string) => join(library, 'looks.json')

export function readLooksFile(library: string): LooksFile {
    const file = fileIn(library)
    if (!existsSync(file)) return {looks: [], tested: {}}
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<LooksFile>
    return {looks: raw.looks ?? [], tested: raw.tested ?? {}}
}

export function writeLooksFile(library: string, content: LooksFile) {
    mkdirSync(library, {recursive: true})
    writeJsonFile(fileIn(library), content)
}

export function allLooks(library: string): Look[] {
    const {looks, tested} = readLooksFile(library)
    return [...LOOKS, ...looks.filter(own => !LOOKS.some(l => l.id === own.id))].map(look => ({
        ...look,
        testedOn: [...new Set([...look.testedOn, ...(tested[look.id] ?? [])])],
    }))
}

export const previewFile = (library: string, id: string) => join(library, 'looks', `${id}.png`)

/** The look of a project's config - undefined for none. Throws when it names one that is not there. */
export async function lookOf(id: string): Promise<Look | undefined> {
    if (!id) return undefined
    const looks = allLooks(await libraryDir())
    const found = looks.find(look => look.id === id)
    if (!found) throw new Error(`no look "${id}" - the looks are ${looks.map(l => l.id).join(', ')} (bun run looks)`)
    return found
}

/** The style the look of the whole is written from: the look's line, with the free text of input/style.txt on top. */
export const lookStyle = (look: Look | undefined, freeText: string) => (look ? styleLine([], [look.style, freeText].filter(Boolean).join(', ')) : freeText)

export const peopleRules = (look: Look | undefined) => (look ? `${look.people} The picture is framed so: ${look.framing}` : undefined)

export const OWN_LOOK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/

/** "Save as my look": the style of a project under the user's name, with the rules of the look it started from. */
export async function saveOwnLook(name: string, style: string, base: Look | undefined): Promise<Look> {
    const id = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40)
    if (!OWN_LOOK_ID.test(id)) throw new Error(`a name with letters or digits, got "${name}"`)
    if (!style.trim()) throw new Error('there is no style to save: choose a look or give the project a style first')
    if (LOOKS.some(l => l.id === id)) throw new Error(`"${name}" is the name of a shipped look - choose another`)
    const natural = LOOKS[0]!
    const look: Look = {
        id,
        name: name.trim(),
        group: 'mine',
        style: style.trim(),
        people: base?.people ?? natural.people,
        framing: base?.framing ?? natural.framing,
        testedOn: [],
    }
    const library = await libraryDir()
    const file = readLooksFile(library)
    writeLooksFile(library, {...file, looks: [...file.looks.filter(l => l.id !== id), look]})
    return look
}

export async function markTested(id: string, workflow: string) {
    const look = await lookOf(id)
    const library = await libraryDir()
    const file = readLooksFile(library)
    writeLooksFile(library, {...file, tested: {...file.tested, [look!.id]: [...new Set([...(file.tested[look!.id] ?? []), workflow])]}})
}
