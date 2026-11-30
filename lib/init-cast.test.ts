import {expect, test} from 'bun:test'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {CASTING_FILE, writeCastingOnce} from './casting.ts'
import {
    castOfOptions,
    initCastAssets,
    initCasting,
    initCastInput,
    initCastNote,
    missingFromCast,
    parseCastOption,
    readInitCast,
    writeInitCast,
} from './init-cast.ts'

/** A library with one character "mara-red", and a picture on disk. */
function setup() {
    const root = mkdtempSync(join(tmpdir(), 'init-cast-'))
    const library = join(root, 'library')
    mkdirSync(join(library, 'characters', 'mara-red'), {recursive: true})
    writeFileSync(
        join(library, 'characters', 'mara-red', 'asset.json'),
        JSON.stringify({kind: 'character', id: 'mara-red', name: 'Mara', description: 'a woman in a red coat'}),
    )
    const photo = join(root, 'harbour.JPG')
    writeFileSync(photo, 'a photo')
    return {dir: join(root, 'project'), library, photo}
}

test('an option is <name>=<source>[=<description>], the description may have "=" in it', () => {
    expect(parseCastOption('Mara=library:mara-red', 'character')).toEqual({name: 'Mara', source: 'library:mara-red'})
    expect(parseCastOption('Harbour=D:\\pics\\h.jpg=grey stones, a=b', 'location')).toEqual({
        name: 'Harbour',
        source: 'D:\\pics\\h.jpg',
        description: 'grey stones, a=b',
    })
    expect(() => parseCastOption('Mara', 'character')).toThrow('--character: <name>=')
    expect(castOfOptions({character: ['Mara=library:mara-red']})).toEqual({characters: [{name: 'Mara', source: 'library:mara-red'}], locations: []})
})

test('init writes input/cast.json with the picture copied in, and refuses what the library does not have before writing', async () => {
    const {dir, library, photo} = setup()
    expect(() => writeInitCast(dir, {characters: [{name: 'Ben', source: 'library:nobody'}], locations: []}, library)).toThrow(
        'the library has no character "nobody"',
    )
    expect(existsSync(dir)).toBe(false)
    writeInitCast(dir, {characters: [{name: 'Mara', source: 'library:mara-red'}], locations: [{name: 'The Harbour', source: photo}]}, library)
    const cast = readInitCast(dir)
    expect(cast.locations[0]!.source).toBe('input/cast/location-the-harbour.jpg')
    expect(readFileSync(join(dir, cast.locations[0]!.source), 'utf8')).toBe('a photo')
    // the story is told around them: the library's description with its name
    const note = await initCastNote(dir, library)
    expect(note).toContain('- Mara: a woman in a red coat')
    expect(note).toContain('Places:\n- The Harbour')
})

test('the fingerprint leaves the descriptions out: the one the vision model writes does not redo the story', () => {
    const {dir, library, photo} = setup()
    writeInitCast(dir, {characters: [], locations: [{name: 'Harbour', source: photo}]}, library)
    const before = initCastInput(dir)
    const cast = readInitCast(dir)
    cast.locations[0]!.description = 'grey stones'
    writeFileSync(join(dir, 'input', 'cast.json'), JSON.stringify(cast))
    expect(initCastInput(dir)).toBe(before)
    expect(initCastInput(join(dir, 'none'))).toBe('')
})

test('who the cast left out, the library entries of casting.json, the pictures that stand in for the look', () => {
    const {dir, library, photo} = setup()
    writeInitCast(
        dir,
        {characters: [{name: 'Mara', source: 'library:mara-red'}], locations: [{name: 'Harbour', source: photo, description: 'grey stones'}]},
        library,
    )
    const cast = readInitCast(dir)
    expect(missingFromCast(cast, {characters: [{id: 'mara'}], locations: [{id: 'market'}]})).toEqual(['Harbour'])
    expect(initCasting(cast)).toEqual({characters: {mara: 'library:mara-red'}, locations: {}})
    expect(initCastAssets(cast)).toEqual([
        {kind: 'location', id: 'harbour', name: 'Harbour', description: 'grey stones', source: 'input/cast/location-harbour.jpg'},
    ])
    // casting.json, written once after the cast step, takes the library asset for the role the story kept
    writeCastingOnce(dir, {
        characters: [
            {id: 'mara', name: 'Mara'},
            {id: 'ben', name: 'Ben'},
        ],
        locations: [{id: 'harbour', name: 'Harbour'}],
    })
    expect(JSON.parse(readFileSync(join(dir, CASTING_FILE), 'utf8'))).toEqual({
        characters: {mara: 'library:mara-red', ben: 'project:ben'},
        locations: {harbour: 'project:harbour'},
    })
})
