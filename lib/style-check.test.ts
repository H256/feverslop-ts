import {pictureStyleLine} from './prompts.ts'
import {afterAll, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {removeHeld} from './previous-output.ts'
import {checkStyles, offStyle, readStyleChecks} from './style-check.ts'

const root = mkdtempSync(join(tmpdir(), 'style-check-'))
afterAll(() => removeHeld(root))

const picture = (id: string) => ({kind: 'character' as const, id, file: `assets/characters/${id}.png`})

function project(name: string) {
    const dir = join(root, name)
    mkdirSync(join(dir, 'assets', 'characters'), {recursive: true})
    // own: the user's picture; made: rendered from its prompt (a fingerprint in its sidecar)
    writeFileSync(join(dir, 'assets', 'characters', 'own.png'), 'a photo')
    writeFileSync(join(dir, 'assets', 'characters', 'own.png.json'), JSON.stringify({source: 'user', pinned: true}))
    writeFileSync(join(dir, 'assets', 'characters', 'made.png'), 'drawn')
    writeFileSync(join(dir, 'assets', 'characters', 'made.png.json'), JSON.stringify({fingerprint: 'abc', prompt: 'p'}))
    return dir
}

// #1228: only what is not made from its prompt is judged; the answer is kept until the picture or the look changes
test('a picture not made from its prompt is judged once per picture and look; one made from its prompt never', async () => {
    const dir = project('once')
    const judged: string[] = []
    const judge = async (file: string) => (judged.push(file), {matches: false, why: 'a photo, not a cartoon'})
    const pictures = [picture('own'), picture('made')]

    const first = await checkStyles(dir, pictures, 'a 90s cartoon', false, judge)
    expect(first.map(r => [r.id, r.check.matches, r.kept])).toEqual([['own', false, false]])
    expect(judged).toHaveLength(1)
    expect(offStyle(dir, pictures, 'a 90s cartoon', false)).toEqual(new Set(['own']))

    // the same picture and look: the kept answer
    expect((await checkStyles(dir, pictures, 'a 90s cartoon', false, judge))[0]!.kept).toBe(true)
    expect(judged).toHaveLength(1)

    // another look: the kept answer no longer counts, and is asked again
    expect(offStyle(dir, pictures, 'noir live action', false)).toEqual(new Set())
    await checkStyles(dir, pictures, 'noir live action', false, async () => ({matches: true, why: 'a photo'}))
    expect(readStyleChecks(dir).own?.matches).toBe(true)
    expect(offStyle(dir, pictures, 'noir live action', false)).toEqual(new Set())
})

test('a picture changed since its answer is not off-style any more until it is judged again', async () => {
    const dir = project('changed')
    const pictures = [picture('own')]
    await checkStyles(dir, pictures, 'a 90s cartoon', false, async () => ({matches: false, why: 'a photo'}))
    writeFileSync(join(dir, 'assets', 'characters', 'own.png'), 'drawn again in the look')
    expect(offStyle(dir, pictures, 'a 90s cartoon', false)).toEqual(new Set())
})

test('the redraw keeps the style words intact when joining the medium, light and colours', () => {
    expect(pictureStyleLine({medium: 'coloured inks. ', light: 'deep shadows', palette: 'warm reds.'})).toBe('coloured inks; deep shadows; colours: warm reds.')
})
