import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import type {AssetKind} from '../asset-import.ts'
import {assetPaths} from '../asset-import.ts'
import {CASTING_FILE, type CastingFile, hasCastingCopy, readCastingFile, resolveCasting} from '../casting.ts'
import {libraryDir, libraryFolder, libraryIds, readLibraryAsset} from '../library.ts'
import {withProjectLock} from '../lock.ts'
import {listProjects, projectDir} from '../project-setup.ts'
import type {Project} from '../project.ts'
import {castProps} from '../props.ts'
import {filmDir, filmIds} from '../film/setup.ts'
import type {FilmProject} from '../film/types.ts'
import type {EditorTarget} from './project.ts'
import {describeEntry, removeEntry, renameEntry, songUsers} from '../library-admin.ts'
import {librarySongIds, readLibrarySong} from '../song-library.ts'
import type {LibraryChange, LibrarySongEntry} from '../../shared/workspace.ts'

// The asset library and casting.json as the workspace shows them. Taking something out of the library stays with the pipeline:
// the page only changes the entry in casting.json, and the next run copies the asset, pins it and writes its texts.

const versioned = (dir: string, file: string) => (existsSync(join(dir, file)) ? {file, v: Math.round(statSync(join(dir, file)).mtimeMs)} : undefined)

function castingOf(dir: string): CastingFile {
    try {
        return readCastingFile(dir)
    } catch {
        return {} // written wrongly by hand: the casting page of that project says so
    }
}

export type {LibraryEntry} from '../../shared/workspace.ts'
import type {LibraryEntry} from '../../shared/workspace.ts'
import type {CastingProp, CastingRole, CastingView, LibraryProp} from '../../shared/workspace.ts'
export type {CastingRole} from '../../shared/workspace.ts'

/** Everything in the library, with who uses it: the library does not know that itself, every project's casting.json does. */
export async function readLibrary(): Promise<{dir: string; assets: LibraryEntry[]; songs: LibrarySongEntry[]}> {
    const dir = await libraryDir()
    const projects = [
        ...listProjects().map(id => ({kind: 'music' as const, id, casting: castingOf(projectDir(id))})),
        ...filmIds().map(id => ({kind: 'film' as const, id, casting: castingOf(filmDir(id))})),
    ]
    const usedBy = (section: 'characters' | 'locations', id: string) =>
        projects.flatMap(p =>
            Object.entries(p.casting[section] ?? {})
                .filter(([, value]) => value === `library:${id}`)
                .map(([role]) => ({kind: p.kind, id: p.id, role})),
        )
    const assets: LibraryEntry[] = []
    for (const kind of ['character', 'location'] as const) {
        for (const id of libraryIds(dir, kind)) {
            const asset = await readLibraryAsset(dir, kind, id)
            if (!asset) continue
            const folder = libraryFolder(kind, id)
            const framesDir = join(dir, folder, 'sheet', 'frames')
            assets.push({
                kind,
                id,
                name: asset.name,
                description: asset.description,
                anchors: asset.anchors,
                source: asset.source,
                created: asset.created,
                picture: versioned(dir, `${folder}/picture.png`),
                anchor: versioned(dir, `${folder}/sheet/anchor.png`),
                video: versioned(dir, `${folder}/sheet/sequence.mp4`),
                frames: existsSync(framesDir)
                    ? readdirSync(framesDir)
                          .filter(f => f.endsWith('.png'))
                          .sort()
                          .flatMap(f => versioned(dir, `${folder}/sheet/frames/${f}`) ?? [])
                    : [],
                usedBy: usedBy(kind === 'character' ? 'characters' : 'locations', id),
            })
        }
    }
    // the songs (#835): listened to on the page, taken into a project with bun run import-song
    const songs: LibrarySongEntry[] = []
    for (const id of librarySongIds(dir)) {
        const song = await readLibrarySong(dir, id)
        if (!song) continue
        songs.push({
            id,
            name: song.name,
            seconds: song.music?.durationSec,
            stems: Object.keys(song.stems ?? {}).length,
            lines: song.lyricsTiming?.lines.length ?? 0,
            byHand: song.lyricsTiming?.lines.filter(l => l.byHand).length ?? 0,
            source: song.source,
            audio: versioned(dir, `songs/${id}/${song.songFile}`),
            usedBy: songUsers(song),
        })
    }
    return {dir, assets, songs}
}

/** What `bun run library rename|describe|remove` does, asked by the Library page - the same functions (lib/library-admin.ts). */
export async function changeLibrary(change: LibraryChange) {
    const dir = await libraryDir()
    if (change.action === 'rename') return {renamed: renameEntry(dir, change.kind, change.id, change.name)}
    if (change.action === 'describe') {
        await describeEntry(dir, change.kind, change.id, change.description)
        return {described: true}
    }
    if (change.action === 'remove') return {putAway: removeEntry(dir, change.kind, change.id)}
    throw new Error('no such change of the library')
}

type Cast = {characters: {id: string; name: string; role?: string; isGroup?: boolean; voiceOnly?: boolean}[]; locations: {id: string; name: string}[]}

/** The roles and places of the project, with what casting.json and the library say about each. */
export async function readCasting(target: EditorTarget, clips: {id: string; pictures: {file: string}[]}[]): Promise<CastingView> {
    const data: Project | FilmProject = existsSync(join(target.dir, 'project.json')) ? JSON.parse(readFileSync(join(target.dir, 'project.json'), 'utf8')) : {}
    const raw = data.cast as Cast | undefined
    const cast: Cast = {characters: (raw?.characters ?? []).filter(c => !c.voiceOnly), locations: raw?.locations ?? []}
    const library = await libraryDir()
    const options = {character: libraryIds(library, 'character'), location: libraryIds(library, 'location')}
    let file: CastingFile = {}
    let broken: string | undefined
    try {
        file = readCastingFile(target.dir)
    } catch (e) {
        broken = (e as Error).message
    }
    const copies = data.castingCopies
    const resolved = resolveCasting(file, cast, (kind, libraryId, id) => hasCastingCopy(copies, kind, id, libraryId) || options[kind].includes(libraryId))
    const about = (lines: string[], id: string) => lines.filter(line => line.includes(`"${id}"`))
    const role = (kind: AssetKind, member: {id: string; name: string; role?: string; prop?: string; propPlace?: string}): CastingRole => {
        const stands = cast.locations.find(l => l.id === member.propPlace)?.name
        const entry = (kind === 'character' ? file.characters : file.locations)?.[member.id]
        const libraryId = entry?.startsWith('library:') ? entry.slice('library:'.length) : undefined
        const picture = assetPaths(kind, member.id).picture
        return {
            kind,
            id: member.id,
            name: member.name,
            role: member.role,
            ...(member.prop ? {prop: member.prop} : {}),
            ...(member.prop && stands ? {propPlace: stands} : {}),
            entry,
            libraryId,
            copied: !!libraryId && hasCastingCopy(copies, kind, member.id, libraryId),
            picture: versioned(target.dir, picture),
            clips: clips.filter(c => c.pictures.some(p => p.file === picture || p.file.startsWith(`${assetPaths(kind, member.id).sheet}/`))).map(c => c.id),
            errors: about(resolved.errors, member.id),
            warnings: about(resolved.warnings, member.id),
        }
    }
    return {
        roles: [...cast.characters.map(c => role('character', c)), ...cast.locations.map(l => role('location', l))],
        errors: broken
            ? [broken]
            : resolved.errors.filter(line => !cast.characters.some(c => line.includes(`"${c.id}"`)) && !cast.locations.some(l => line.includes(`"${l.id}"`))),
        warnings: resolved.warnings.filter(
            line => !cast.characters.some(c => line.includes(`"${c.id}"`)) && !cast.locations.some(l => line.includes(`"${l.id}"`)),
        ),
        options,
        ...(await castingProps(target, data, cast, clips, library)),
    }
}

// the props with pictures of their own (#944): a music video with "propPictures": true - the step's, else the ones it will build
async function castingProps(
    target: EditorTarget,
    data: Project | FilmProject,
    cast: Cast,
    clips: {id: string; pictures: {file: string}[]}[],
    library: string,
): Promise<{propPictures: boolean; props: CastingProp[]; libraryProps: LibraryProp[]}> {
    const config = existsSync(join(target.dir, 'config.json'))
        ? (JSON.parse(readFileSync(join(target.dir, 'config.json'), 'utf8')) as {propPictures?: unknown})
        : {}
    const propPictures = target.kind === 'music' && config.propPictures === true
    if (!propPictures) return {propPictures, props: [], libraryProps: []}
    const own = (data as Project).props ?? castProps(cast.characters)
    const props = cast.characters.flatMap(c => {
        const prop = own[c.id]
        if (!prop) return []
        const picture = assetPaths('prop', prop.id).picture
        const note = existsSync(join(target.dir, `${picture}.json`))
            ? (JSON.parse(readFileSync(join(target.dir, `${picture}.json`), 'utf8')) as {note?: string}).note
            : undefined
        const libraryId = /^copied from library\/props\/([^/]+)\/picture\.png$/.exec(note ?? '')?.[1]
        return [
            {
                character: c.id,
                characterName: c.name,
                ...prop,
                picture: versioned(target.dir, picture),
                ...(libraryId ? {libraryId} : {}),
                clips: clips.filter(clip => clip.pictures.some(p => p.file === picture)).map(clip => clip.id),
            },
        ]
    })
    const libraryProps = (await Promise.all(libraryIds(library, 'prop').map(id => readLibraryAsset(library, 'prop', id))))
        .filter(a => !!a)
        .map(a => ({id: a.id, name: a.name, description: a.description}))
    return {propPictures, props, libraryProps}
}

/** Changes one entry of casting.json and leaves all the others as they are. The file stays the user's: this happens only on an explicit choice, never while a run holds the lock. */
export async function writeCastingEntry(target: EditorTarget, kind: AssetKind, id: string, value: string) {
    const library = await libraryDir()
    const expected = value === `project:${id}` || (value.startsWith('library:') && libraryIds(library, kind).includes(value.slice('library:'.length)))
    if (!expected) throw new Error(`${value} is neither "project:${id}" nor a ${kind} of the library`)
    await withProjectLock(target.dir, target.id, () => {
        const file = readCastingFile(target.dir)
        const section = kind === 'character' ? 'characters' : 'locations'
        file[section] = {...file[section], [id]: value}
        writeFileSync(join(target.dir, CASTING_FILE), JSON.stringify(file, null, 2) + '\n')
    })
}
