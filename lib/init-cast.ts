// People and places set before the story (#1252): given at init (bun run init / film:init --character / --location, or the
// workspace's new-project forms), kept in input/cast.json. The story is written around them, the cast step must have them, a
// library asset becomes their casting.json entry, a picture of the user's becomes their anchor - drawn again in the look when
// the style check finds it off (lib/pipeline/pictures.ts).
//   {"characters": [{"name": "Mara", "source": "library:mara-red"}], "locations": [{"name": "Harbour", "source": "input/cast/harbour.jpg", "description": "…"}]}

import {copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {extname, join} from 'node:path'
import type {AssetKind} from './asset-import.ts'
import {describeOrFail, visionFailed} from './describe-picture.ts'
import {libraryIds, libraryRef, readLibraryAsset} from './library.ts'
import {log, styles} from './log.ts'
import {hasOwnAnchor, installOwnPicture} from './own-picture.ts'
import {putAwayPicture} from './render.ts'
import {sequenceSheetDir} from './sequenceSheet.ts'
import {toSlug} from './slug.ts'

export const INIT_CAST_FILE = join('input', 'cast.json')
/** One set person or place: "library:<id>", or a picture in input/cast/; the description given, or written from the picture. */
export type InitCastEntry = {name: string; source: string; description?: string}
export type InitCast = {characters?: InitCastEntry[]; locations?: InitCastEntry[]}
const SECTIONS = [
    ['characters', 'character'],
    ['locations', 'location'],
] as const

/** "<name>=<library:id | picture file>[=<description>]" of --character / --location. Throws on what is no usable value. */
export function parseCastOption(value: string, option: string): InitCastEntry {
    const [name, source, ...rest] = value.split('=')
    const description = rest.join('=').trim()
    if (!name?.trim() || !source?.trim() || !toSlug(name)) throw new Error(`--${option}: <name>=<library:id or picture file>[=<description>], got "${value}"`)
    return {name: name.trim(), source: source.trim(), ...(description ? {description} : {})}
}

/** The options of init and film:init that set people and places (parseArgs), each one given as often as needed. */
export const CAST_OPTIONS = {character: {type: 'string', multiple: true}, location: {type: 'string', multiple: true}} as const
export const CAST_USAGE = '[--character=<name>=<library:id|picture>[=<description>]]… [--location=…]…'

/** The people and places of the options. */
export const castOfOptions = (values: {character?: string[]; location?: string[]}): Required<InitCast> => ({
    characters: (values.character ?? []).map(v => parseCastOption(v, 'character')),
    locations: (values.location ?? []).map(v => parseCastOption(v, 'location')),
})
/** The cast of a seed - only when somebody is set. */
export const setCast = (cast: Required<InitCast>) => (cast.characters.length || cast.locations.length ? {cast} : {})

/**
 * Checks the entries against the library and the files, copies each picture into input/cast/ and writes input/cast.json.
 * Throws before anything is written on a library id the library does not have, a missing picture, or two entries of one name.
 */
export function writeInitCast(dir: string, cast: Required<InitCast>, library: string) {
    if (!cast.characters.length && !cast.locations.length) return
    const plans: {from: string; to: string}[] = []
    const out: Required<InitCast> = {characters: [], locations: []}
    for (const [section, kind] of SECTIONS) {
        const seen = new Set<string>()
        for (const entry of cast[section]) {
            const id = toSlug(entry.name)
            if (seen.has(id)) throw new Error(`--${kind}: "${entry.name}" twice`)
            seen.add(id)
            const libraryId = libraryRef(entry.source)
            if (libraryId !== undefined) {
                if (!libraryIds(library, kind).includes(libraryId))
                    throw new Error(
                        `--${kind}: the library has no ${kind} "${libraryId}" - the ${kind}s there: ${libraryIds(library, kind).join(', ') || 'none'}`,
                    )
                out[section].push(entry)
                continue
            }
            if (!existsSync(entry.source) || !statSync(entry.source).isFile()) throw new Error(`--${kind}: no picture ${entry.source}`)
            const to = join('input', 'cast', `${kind}-${id}${extname(entry.source).toLowerCase() || '.png'}`)
            plans.push({from: entry.source, to})
            out[section].push({...entry, source: to.replaceAll('\\', '/')})
        }
    }
    mkdirSync(join(dir, 'input', 'cast'), {recursive: true})
    for (const {from, to} of plans) copyFileSync(from, join(dir, to))
    writeFileSync(join(dir, INIT_CAST_FILE), JSON.stringify(out, null, 2) + '\n')
}

export function readInitCast(dir: string): Required<InitCast> {
    const file = join(dir, INIT_CAST_FILE)
    if (!existsSync(file)) return {characters: [], locations: []}
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as InitCast
        return {characters: parsed.characters ?? [], locations: parsed.locations ?? []}
    } catch (e) {
        throw new Error(`${file} is not valid JSON (${(e as Error).message})`)
    }
}

/**
 * input/cast.json for the step fingerprints (lib/inputs.ts): who is set and from what - an edit of it writes the story again. The
 * descriptions are left out: the one the vision model writes into the file on the first run must not redo the story on the next.
 */
export function initCastInput(dir: string): string {
    const cast = readInitCast(dir)
    if (!cast.characters.length && !cast.locations.length) return ''
    const who = (list: InitCastEntry[]) => list.map(e => `${e.name}=${e.source}`)
    return JSON.stringify({characters: who(cast.characters), locations: who(cast.locations)})
}

/**
 * Every picture of the user's without a description gets one from the vision model, written into input/cast.json - before the
 * story, which is told around it. Throws when the model cannot read the picture: the run stops with what to do.
 */
export async function describeInitCast(dir: string) {
    const cast = readInitCast(dir)
    let changed = false
    for (const [section, kind] of SECTIONS)
        for (const entry of cast[section]) {
            if (entry.description || libraryRef(entry.source) !== undefined) continue
            log.step('Describe', `${entry.name} ${styles.muted('- from your picture, by the vision model')}`)
            const {description, failed} = await describeOrFail(
                join(dir, entry.source),
                kind === 'character' ? {kind, name: entry.name, role: ''} : {kind, name: entry.name},
            )
            if (failed || !description)
                throw new Error(`${visionFailed(failed ?? 'no answer')} - write a description for ${entry.name} into ${join(dir, INIT_CAST_FILE)}`)
            entry.description = description
            changed = true
        }
    if (changed) writeFileSync(join(dir, INIT_CAST_FILE), JSON.stringify(cast, null, 2) + '\n')
}

/** What the story is told around: the set people and places with what they look like ('' when none is set). */
export async function initCastNote(dir: string, library: string): Promise<string> {
    const cast = readInitCast(dir)
    const line = async (entry: InitCastEntry, kind: AssetKind) => {
        const libraryId = libraryRef(entry.source)
        const description = libraryId !== undefined ? (await readLibraryAsset(library, kind, libraryId))?.description : entry.description
        return `- ${entry.name}${description ? `: ${description}` : ''}`
    }
    const people = await Promise.all(cast.characters.map(e => line(e, 'character')))
    const places = await Promise.all(cast.locations.map(e => line(e, 'location')))
    if (!people.length && !places.length) return ''
    return [
        '',
        'Set by the user - tell the story with these, by exactly these names (they may be joined by others):',
        ...(people.length ? ['People:', ...people] : []),
        ...(places.length ? ['Places:', ...places] : []),
    ].join('\n')
}

/** The set people and places the cast has no member of - by id, the slug of the name. */
export function missingFromCast(cast: Required<InitCast>, planned: {characters: {id: string}[]; locations: {id: string}[]}): string[] {
    return SECTIONS.flatMap(([section]) => cast[section].filter(e => !planned[section].some(m => m.id === toSlug(e.name))).map(e => e.name))
}

/** The error of a story that left out a set person or place. */
export const missingError = (missing: string[], fix: string) =>
    new Error(`the story left out ${missing.join(', ')}, set in ${INIT_CAST_FILE} - ${fix}, or take them out of the file`)

/** The casting.json entries of the set library assets, by the id the cast gives them. */
export function initCasting(cast: Required<InitCast>): {characters: Record<string, string>; locations: Record<string, string>} {
    const entries = (list: InitCastEntry[]) =>
        Object.fromEntries(list.flatMap(e => (libraryRef(e.source) !== undefined ? [[toSlug(e.name), `library:${libraryRef(e.source)}`]] : [])))
    return {characters: entries(cast.characters), locations: entries(cast.locations)}
}

/** The ids of every set person and place - the pictures the style check looks at by itself. */
export const initCastIds = (cast: Required<InitCast>) => new Set(SECTIONS.flatMap(([section]) => cast[section].map(e => toSlug(e.name))))

/** The set people and places given as pictures of the user's: their descriptions stand in for the look's, as a library asset's do (lib/casting.ts). */
export function initCastAssets(cast: Required<InitCast>): {kind: AssetKind; id: string; name: string; description: string; source: string}[] {
    return SECTIONS.flatMap(([section, kind]) =>
        cast[section].flatMap(e =>
            libraryRef(e.source) === undefined && e.description ? [{kind, id: toSlug(e.name), name: e.name, description: e.description, source: e.source}] : [],
        ),
    )
}

/**
 * The user's own pictures of the set people and places become their anchors - once: an anchor of the user's is never replaced, a
 * restyled one neither. A picture or sheet drawn before from the look's prompt is put away first.
 */
export async function takeInitPictures(dir: string, sequenceSheets: boolean, pictureFile: (kind: AssetKind, id: string) => string) {
    for (const asset of initCastAssets(readInitCast(dir))) {
        const picture = {kind: asset.kind, id: asset.id, file: pictureFile(asset.kind, asset.id), name: asset.name, prompt: '', description: asset.description}
        if (hasOwnAnchor(picture, dir, sequenceSheets)) continue
        if (existsSync(join(dir, picture.file)) || (sequenceSheets && existsSync(join(dir, sequenceSheetDir(asset.kind, asset.id)))))
            putAwayPicture(picture, dir, {sequenceSheets}, true)
        log.step('Own', `${asset.id} ${styles.muted(`- your picture is ${await installOwnPicture(picture, dir, sequenceSheets, join(dir, asset.source))}`)}`)
    }
}
