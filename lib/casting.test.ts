import {removeHeld} from './previous-output.ts'
import {afterEach, describe, expect, test} from 'bun:test'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {
    applyLibraryText,
    CASTING_FILE,
    castFromLibrary,
    castingAfterCastChange,
    copyCasting,
    droppedCopies,
    finishCastingTexts,
    readCastingFile,
    resolveCasting,
    writeCastingOnce,
} from './casting.ts'

const dirs: string[] = []
const folder = (files: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'casting-'))
    dirs.push(dir)
    for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, file)), {recursive: true})
        writeFileSync(join(dir, file), content)
    }
    return dir
}
afterEach(() => {
    for (const dir of dirs.splice(0)) removeHeld(dir)
})

const cast = {
    characters: [
        {id: 'kael', name: 'Kael'},
        {id: 'lyra', name: 'Lyra'},
        {id: 'orcs', name: 'Orcs', isGroup: true},
    ],
    locations: [{id: 'stage', name: 'Stage'}],
}
const has = (kind: string, id: string) => (kind === 'character' && id === 'kael-red') || (kind === 'location' && id === 'temple')

describe('casting.json', () => {
    test('written once with every role and place "project:" - never again, whatever is in it', () => {
        const dir = folder()
        expect(writeCastingOnce(dir, cast)).toBe(true)
        expect(readCastingFile(dir)).toEqual({
            characters: {kael: 'project:kael', lyra: 'project:lyra', orcs: 'project:orcs'},
            locations: {stage: 'project:stage'},
        })
        writeFileSync(join(dir, CASTING_FILE), '{"characters": {"kael": "library:kael-red"}}')
        expect(writeCastingOnce(dir, {...cast, characters: [...cast.characters, {id: 'new', name: 'New'}]})).toBe(false)
        expect(readFileSync(join(dir, CASTING_FILE), 'utf8')).toBe('{"characters": {"kael": "library:kael-red"}}')
    })
    test('library entries are found; project entries and missing ones run as before, the missing ones named', () => {
        const r = resolveCasting({characters: {kael: 'library:kael-red', lyra: 'project:lyra'}, locations: {stage: 'library:temple'}}, cast, has)
        expect(r.entries).toEqual([
            {kind: 'character', id: 'kael', libraryId: 'kael-red'},
            {kind: 'location', id: 'stage', libraryId: 'temple'},
        ])
        expect(r.errors).toEqual([])
        expect(r.warnings).toEqual(['characters without an entry in casting.json run as "project:": orcs'])
    })
    test('a typo or a library asset that does not exist stops the run - it never generates a picture', () => {
        const r = resolveCasting({characters: {kael: 'libary:kael-red', lyra: 'library:nobody'}}, cast, has)
        expect(r.entries).toEqual([])
        expect(r.errors).toEqual([
            'casting.json: character "kael" is "libary:kael-red" - write "project:kael" or "library:<id>"',
            'casting.json: character "lyra" is "library:nobody", but the library has no character "nobody" (characters/nobody)',
        ])
    })
    test('an entry for nobody of the cast and a group as a library asset are warned about, not used', () => {
        const r = resolveCasting(
            {
                characters: {ghost: 'library:kael-red', orcs: 'library:kael-red', kael: 'project:kael', lyra: 'project:lyra'},
                locations: {stage: 'project:stage'},
            },
            cast,
            has,
        )
        expect(r.entries).toEqual([])
        expect(r.warnings).toEqual([
            'casting.json: "ghost" is no character of the cast (kael, lyra, orcs) - check the entry',
            'casting.json: "orcs" is a group - a group is made by the project, "library:kael-red" is not used',
        ])
    })
})

test('the shared library text rule compares before assigning', () => {
    const values = {kael: {description: 'old'}}
    expect(applyLibraryText(values, 'kael', {description: 'old'})).toBe(false)
    expect(applyLibraryText(values, 'kael', {description: 'new'})).toBe(true)
    expect(values.kael).toEqual({description: 'new'})
    expect(applyLibraryText(values, 'kael', undefined)).toBe(false)
})

describe('copyCasting', () => {
    const library = () =>
        folder({
            'characters/kael-red/asset.json': '{"name":"Kael","description":"A man."}',
            'characters/kael-red/picture.png': 'sheet',
            'characters/kael-red/sheet/anchor.png': 'anchor',
        })
    const entries = [{kind: 'character' as const, id: 'lyra', libraryId: 'kael-red'}]
    test('copied once; the next run copies nothing while entry and library stay the same', () => {
        const lib = library()
        const project = folder({'assets/characters/lyra.png': 'own'})
        const first = copyCasting(project, lib, entries)
        expect(first.copied).toEqual(entries)
        expect(readFileSync(join(project, 'assets/characters/lyra.png'), 'utf8')).toBe('sheet')
        expect(readdirSync(join(project, 'old/attempts'))).toHaveLength(1)
        const again = copyCasting(project, lib, entries, first.copies)
        expect(again.copied).toEqual([])
        expect(again.copies).toEqual(first.copies)
        expect(readdirSync(join(project, 'old/attempts'))).toHaveLength(1)
    })
    test('changes to the library copy do not overwrite project edits', () => {
        const lib = library()
        const project = folder()
        const first = copyCasting(project, lib, entries)
        writeFileSync(join(lib, 'characters/kael-red/picture.png'), 'new sheet')
        writeFileSync(join(project, 'assets/characters/lyra.png'), 'edited project sheet')
        expect(copyCasting(project, lib, entries, first.copies).copied).toEqual([])
        expect(readFileSync(join(project, 'assets/characters/lyra.png'), 'utf8')).toBe('edited project sheet')
        rmSync(join(project, 'assets/characters/lyra.png'))
        const third = copyCasting(project, lib, entries, copyCasting(project, lib, [], {}).copies)
        expect(third.copied).toEqual(entries)
        expect(existsSync(join(project, 'assets/characters/lyra.png'))).toBe(true)
    })
    test('a sheet-only library asset is complete without a picture and is not re-archived on each run', () => {
        const lib = folder({
            'characters/kael-red/asset.json': '{"name":"Kael","description":"A man."}',
            'characters/kael-red/sheet/anchor.png': 'anchor',
            'characters/kael-red/sheet/frames/frame_00.png': 'frame',
        })
        const project = folder()
        const first = copyCasting(project, lib, entries)
        expect(first.copied).toEqual(entries)
        expect(existsSync(join(project, 'assets/characters/lyra.png'))).toBe(false)
        expect(readFileSync(join(project, 'assets/sequence/characters/lyra/anchor.png'), 'utf8')).toBe('anchor')
        const second = copyCasting(project, lib, entries, first.copies)
        expect(second.copied).toEqual([])
        expect(existsSync(join(project, 'old/attempts'))).toBe(false)
    })
    test('droppedCopies: what the record has and casting.json no longer asks for', () => {
        expect(
            droppedCopies({'character:lyra': {library: 'kael-red', fingerprint: 'x'}, 'location:stage': {library: 'temple', fingerprint: 'y'}}, [
                {kind: 'location', id: 'stage', libraryId: 'temple'},
            ]),
        ).toEqual(['character:lyra'])
    })
})

describe('castFromLibrary - the casting step of the music video and of a film', () => {
    const library = () =>
        folder({
            'characters/kael-red/asset.json': JSON.stringify({kind: 'character', id: 'kael-red', name: 'Kael', description: 'a man in red'}),
            'characters/kael-red/picture.png': 'red',
        })
    // a film's cast: no groups, the characters that are seen
    const filmCast = {
        characters: [
            {id: 'leo', name: 'Leo'},
            {id: 'mira', name: 'Mira'},
        ],
        locations: [{id: 'hut', name: 'Hut'}],
    }

    test('writes casting.json on the first run, copies nothing', async () => {
        const dir = folder()
        const run = await castFromLibrary({dir, cast: filmCast, library: library(), copies: undefined, again: () => ''})
        expect(readCastingFile(dir)).toEqual({characters: {leo: 'project:leo', mira: 'project:mira'}, locations: {hut: 'project:hut'}})
        expect(run).toMatchObject({entries: [], copies: {}, changed: false})
    })
    test('a library entry is copied once, its asset returned; a role back to "project:" has the copy put away', async () => {
        const lib = library()
        const dir = folder({[CASTING_FILE]: JSON.stringify({characters: {leo: 'library:kael-red'}})})
        const first = await castFromLibrary({dir, cast: filmCast, library: lib, copies: undefined, again: () => ''})
        expect(first.changed).toBe(true)
        expect(first.assets.get('character:leo')?.description).toBe('a man in red')
        expect(readFileSync(join(dir, 'assets/characters/leo.png'), 'utf8')).toBe('red')
        // A run stopped after casting can finish from the copied description even if the source is gone.
        rmSync(join(lib, 'characters/kael-red/asset.json'))
        const second = await castFromLibrary({dir, cast: filmCast, library: lib, copies: structuredClone(first.copies), again: () => ''})
        expect(second.changed).toBe(false)
        expect(second.assets.get('character:leo')?.description).toBe('a man in red')
        expect(finishCastingTexts(second.copies)).toBe(true)
        const later = await castFromLibrary({dir, cast: filmCast, library: lib, copies: second.copies, again: () => ''})
        expect(later.changed).toBe(false)
        expect(later.assets.has('character:leo')).toBe(false)

        writeFileSync(join(dir, CASTING_FILE), JSON.stringify({characters: {leo: 'project:leo'}}))
        const said: string[] = []
        const back = await castFromLibrary({dir, cast: filmCast, library: lib, copies: second.copies, again: kind => (said.push(kind), 'made anew')})
        expect(back).toMatchObject({entries: [], copies: {}, changed: true})
        expect(said).toEqual(['character'])
        expect(existsSync(join(dir, 'assets/characters/leo.png'))).toBe(false)
        expect(readdirSync(join(dir, 'old', 'attempts')).some(d => d.startsWith('leo-library-'))).toBe(true)
    })
    test('an entry the library does not have stops it before anything is copied', async () => {
        const dir = folder({[CASTING_FILE]: JSON.stringify({characters: {leo: 'library:kael-red', mira: 'library:nobody'}})})
        await expect(castFromLibrary({dir, cast: filmCast, library: library(), copies: undefined, again: () => ''})).rejects.toThrow(
            'the library has no character "nobody"',
        )
        expect(existsSync(join(dir, 'assets'))).toBe(false)
    })
})

test('a changed cast: who left loses the entry, also a library one, who came runs as project:, the rest stays as written', () => {
    const before = {
        characters: [
            {id: 'kai', name: 'Kai'},
            {id: 'marcus', name: 'Marcus'},
            {id: 'doc', name: 'Doc'},
        ],
        locations: [
            {id: 'hall', name: 'Hall'},
            {id: 'street', name: 'Street'},
        ],
    }
    const after = {
        characters: [
            {id: 'kai', name: 'Kai'},
            {id: 'ann', name: 'Ann'},
        ],
        locations: [{id: 'hall', name: 'Hall'}],
    }
    const file = {
        characters: {kai: 'library:klemont', marcus: 'project:marcus', doc: 'library:doc-v2'},
        locations: {hall: 'project:hall', street: 'project:street'},
    }
    expect(castingAfterCastChange(file, before, after)).toEqual({characters: {kai: 'library:klemont', ann: 'project:ann'}, locations: {hall: 'project:hall'}})
    // a cast only renamed changes nothing in the file
    expect(castingAfterCastChange(file, before, {...before, characters: before.characters.map(c => ({...c, name: `${c.name}!`}))})).toBeUndefined()
})

test('unknown casting wrappers name the misplaced key', () => {
    const dir = folder({'casting.json': '{"character":{"kael":"library:kael-red"}}'})
    const result = resolveCasting(readCastingFile(dir), cast, has)
    expect(result.warnings.some(w => w.includes('"character"') && w.includes('characters/locations'))).toBe(true)
})
