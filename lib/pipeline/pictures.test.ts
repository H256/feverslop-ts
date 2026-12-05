import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {restorePictureVersion} from '../archive.ts'
import {sheetPlan, type PictureJob, type Renderer} from '../render.ts'
import {sheetAnchor, sequenceSheetDir} from '../sequenceSheet.ts'
import {renderPictures, type PictureRun} from './pictures.ts'

const job = (id: string, more: Partial<PictureJob & {baseId: string}> = {}) => ({
    kind: 'character' as const,
    id,
    name: id,
    file: `assets/characters/${id}.png`,
    prompt: `a picture of ${id}`,
    description: id,
    ...more,
})

const fakeRenderer = () => {
    const rendered: {id: string; seed?: number}[] = []
    const record = async (p: PictureJob) => void rendered.push({id: p.id, ...(p.seed === undefined ? {} : {seed: p.seed})})
    return {rendered, renderer: {renderPicture: record, renderSequenceSheet: record} as unknown as Renderer}
}

const run = (dir: string, more: Partial<PictureRun> = {}): PictureRun => ({
    dir,
    config: {sequenceSheets: false, sequenceWorkflow: 'seq.json', imageWorkflow: 'image.json', imageResolution: '1024x1024', seed: -1},
    servers: [],
    render: new Set(['images']),
    only: new Set(),
    args: {again: false, 'new-anchor': false},
    ...more,
})

// #1149: the music video and the film render their pictures the same way - a character's other look after it, with its seed
test('another look of a character is drawn after the character, with its seed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    mkdirSync(join(dir, 'assets', 'characters'), {recursive: true})
    writeFileSync(join(dir, 'assets', 'characters', 'mira.png.json'), JSON.stringify({seed: 4242}))
    const {rendered, renderer} = fakeRenderer()
    await renderPictures(renderer, [job('mira-winter', {baseId: 'mira'}), job('mira'), job('ben')], run(dir))
    expect(rendered).toEqual([{id: 'mira'}, {id: 'ben'}, {id: 'mira-winter', seed: 4242}])
})

test('--only picks the pictures, --picture-prompt goes with one of them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    const {rendered, renderer} = fakeRenderer()
    await renderPictures(renderer, [job('mira'), job('ben')], run(dir, {only: new Set(['ben'])}))
    expect(rendered).toEqual([{id: 'ben'}])
    writeFileSync(join(dir, 'prompt.txt'), 'another prompt')
    await expect(
        renderPictures(renderer, [job('mira'), job('ben')], run(dir, {args: {again: false, 'new-anchor': false, 'picture-prompt': join(dir, 'prompt.txt')}})),
    ).rejects.toThrow('--picture-prompt goes with one picture in --only')
})

// #1228: --restyle draws the anchor there is again in the look, puts the old one away, and keeps the new one as it is
test('--restyle draws the picture again in the look and keeps it, the old one put away', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    mkdirSync(join(dir, 'assets', 'characters'), {recursive: true})
    const file = join(dir, 'assets', 'characters', 'mira.png')
    writeFileSync(file, 'the old picture')
    writeFileSync(`${file}.json`, JSON.stringify({source: 'user', pinned: true}))
    const asked: {id: string; source: string; prompt: string}[] = []
    const {rendered, renderer} = fakeRenderer()
    Object.assign(renderer, {
        restylePicture: async (p: PictureJob, source: string, prompt: string, target: string) => {
            asked.push({id: p.id, source, prompt})
            writeFileSync(target, 'drawn again')
        },
    })
    await renderPictures(
        renderer,
        [job('mira'), job('ben')],
        run(dir, {
            only: new Set(['mira']),
            args: {again: true, 'new-anchor': false, restyle: true},
            look: 'a 90s cartoon',
            pictureStyle: async () => 'flat 90s cel animation, bright palette',
        }),
    )
    expect(asked).toEqual([{id: 'mira', source: file, prompt: expect.stringContaining('flat 90s cel animation, bright palette')}])
    expect(readFileSync(file, 'utf8')).toBe('drawn again')
    expect(JSON.parse(readFileSync(`${file}.json`, 'utf8'))).toMatchObject({source: 'user', pinned: true, restyledIn: 'a 90s cartoon'})
    const attempts = join(dir, 'old', 'attempts')
    const [version] = readdirSync(attempts)
    restorePictureVersion(dir, job('mira'), `old/attempts/${version}`)
    expect(readFileSync(file, 'utf8')).toBe('the old picture')
    expect(JSON.parse(readFileSync(`${file}.json`, 'utf8'))).toEqual({source: 'user', pinned: true})
    expect(rendered).toEqual([{id: 'mira'}])
})

test('a restyled anchor carries the project style into its saved sheet recipe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    const picture = job('mira', {description: 'An older woman in a black wool coat'})
    const sheet = sequenceSheetDir('character', picture.id)
    mkdirSync(join(dir, sheet), {recursive: true})
    writeFileSync(join(dir, sheetAnchor(sheet)), 'old anchor')
    const config = {...run(dir).config, sequenceSheets: true}
    const style = 'flat 90s cel animation with inked outlines'
    const {renderer} = fakeRenderer()
    Object.assign(renderer, {restylePicture: async (_picture: PictureJob, _source: string, _prompt: string, target: string) => writeFileSync(target, 'comic')})
    await renderPictures(
        renderer,
        [picture],
        run(dir, {
            config,
            only: new Set([picture.id]),
            args: {again: true, 'new-anchor': false, restyle: true},
            look: 'project look',
            pictureStyle: async () => style,
        }),
    )
    const prompt = sheetPlan(picture, dir, config).sequencePrompt
    expect(prompt).toStartWith(`Visual style throughout: ${style}`)
    expect(prompt).toContain(picture.description)
})

test('a restyled anchor from an older project keeps its medium when redrawing the sheet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    const picture = job('mira')
    const sheet = sequenceSheetDir('character', picture.id)
    mkdirSync(join(dir, sheet), {recursive: true})
    writeFileSync(join(dir, `${sheetAnchor(sheet)}.json`), JSON.stringify({source: 'user', restyledIn: 'Flat 2D cel animation. Shot in a crowded city.'}))
    const {sequencePrompt} = sheetPlan(picture, dir, run(dir).config)
    expect(sequencePrompt).toStartWith('Visual style throughout: Flat 2D cel animation.')
    expect(sequencePrompt).not.toContain('crowded city')
})

test('--restyle needs the look', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    const {renderer} = fakeRenderer()
    await expect(
        renderPictures(renderer, [job('mira')], run(dir, {only: new Set(['mira']), args: {again: true, 'new-anchor': false, restyle: true}})),
    ).rejects.toThrow('--restyle needs the look')
})

// #1252: a person set at init is judged by the style check by itself, drawn again in the look when off - once
test('a picture set at init that is not in the look is drawn again in it, without --restyle, and judged once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pictures-'))
    mkdirSync(join(dir, 'assets', 'characters'), {recursive: true})
    mkdirSync(join(dir, 'input'), {recursive: true})
    writeFileSync(
        join(dir, 'input', 'cast.json'),
        JSON.stringify({characters: [{name: 'Mira', source: 'input/cast/character-mira.png', description: 'a woman'}]}),
    )
    const file = join(dir, 'assets', 'characters', 'mira.png')
    writeFileSync(file, 'a photo')
    writeFileSync(`${file}.json`, JSON.stringify({source: 'user', pinned: true}))
    // ben is the user's too, but not set at init: not judged
    const ben = join(dir, 'assets', 'characters', 'ben.png')
    writeFileSync(ben, 'a photo of ben')
    writeFileSync(`${ben}.json`, JSON.stringify({source: 'user', pinned: true}))
    const judged: string[] = []
    const {rendered, renderer} = fakeRenderer()
    Object.assign(renderer, {
        restylePicture: async (_p: PictureJob, _source: string, _prompt: string, target: string) => writeFileSync(target, 'drawn again'),
    })
    const once = () =>
        renderPictures(
            renderer,
            [job('mira'), job('ben')],
            run(dir, {
                look: 'a 90s cartoon',
                pictureStyle: async () => 'flat cel animation',
                styleJudge: async (picture: string) => {
                    judged.push(picture)
                    return {matches: false, why: 'a photograph'}
                },
            }),
        )
    await once()
    expect(judged).toEqual([file])
    expect(readFileSync(file, 'utf8')).toBe('drawn again')
    expect(JSON.parse(readFileSync(`${file}.json`, 'utf8'))).toMatchObject({restyledIn: 'a 90s cartoon'})
    expect(readdirSync(join(dir, 'old', 'attempts'))).toHaveLength(1)
    // its sheet is drawn anew from the restyled anchor (the fake renderer draws every picture asked)
    expect(rendered.map(r => r.id)).toContain('mira')
    // the next run: drawn in this look already, not judged again
    await once()
    expect(judged).toEqual([file])
})
