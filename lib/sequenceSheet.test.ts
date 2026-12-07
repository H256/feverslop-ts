import {describe, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
    characterLookSequencePrompt,
    characterSequencePrompt,
    cutFrameIndices,
    EXPRESSIONS,
    expressionFor,
    expressionOf,
    guidedLocationSequencePrompt,
    locationSequencePrompt,
    readSheetGuide,
    selectFrameIndices,
} from './sequenceSheet.ts'

describe('the expression of a character sheet (#378)', () => {
    test('comes from the words: the same in every run, so the fingerprint stays put', () => {
        const karl = 'A tall man in a grey coat.'
        expect(characterSequencePrompt(karl).prompt).toBe(characterSequencePrompt(karl).prompt)
        expect(characterLookSequencePrompt('his arm is bandaged.').prompt).toBe(characterLookSequencePrompt('his arm is bandaged.').prompt)
        expect(Object.keys(EXPRESSIONS)).toContain(expressionFor(karl))
        expect(Array.from({length: 40}, (_, n) => expressionFor(`character ${n}`))).not.toContain('neutral')
        // different characters still get different ones
        const drawn = new Set(Array.from({length: 40}, (_, n) => expressionFor(`character ${n}`)))
        expect(drawn.size).toBeGreaterThan(5)
    })
    test('a creature sheet shows the body it has, no arms or a person pose (#1292)', () => {
        const {prompt} = characterSequencePrompt('A unicorn', undefined, 'sad', 'hooves')
        expect(prompt).toContain('all its hooves on the ground')
        expect(prompt).not.toContain('arms relaxed')
    })
    test('a sheet made before keeps the one it was drawn with', () => {
        const {prompt} = characterSequencePrompt('Karl', undefined, 'sad')
        expect(prompt).toContain(`the expression now sad: ${EXPRESSIONS.sad}`)
        expect(expressionOf(prompt)).toBe('sad')
        expect(characterSequencePrompt('Karl', undefined, expressionOf(prompt)).prompt).toBe(prompt)
        expect(expressionOf(characterLookSequencePrompt('soaked.', undefined, 'angry').prompt)).toBe('angry')
        // no sheet yet, or a prompt without one: the words decide
        expect(expressionOf(undefined)).toBeUndefined()
        expect(expressionOf('the expression now sleepy: eyes closed')).toBeUndefined()
        expect(characterSequencePrompt('Karl', undefined, undefined).prompt).toBe(characterSequencePrompt('Karl').prompt)
    })
})

describe('a location sheet keeps its fixtures', () => {
    test('every view, generic or designed, keeps the number and place of what the first frame has', () => {
        const keep =
            'Every fixture of the first frame - each light source, door, window, piece of furniture and prop - keeps its number, its place and its look in every view that shows it'
        expect(locationSequencePrompt('A stage').prompt).toContain(keep)
        expect(locationSequencePrompt('A stage', undefined, ['a', 'b', 'c', 'd']).prompt).toContain(keep)
    })
})

describe('the frames of a location sheet come from its real cuts (#1400)', () => {
    const planned = [0, 1.71, 3.46]
    // a 124-frame clip with these scene scores at these frames, everything else still
    const clip = (jumps: Record<number, number>) => Array.from({length: 124}, (_, f) => jumps[f] ?? 0.01)

    test('cuts later than planned: one frame from every view, not the first view twice', () => {
        // hall control take: asked 41 / 83, cut 76 / 106, a small jolt inside view 1 at 42
        const r = cutFrameIndices(clip({42: 0.125, 76: 0.565, 106: 0.691}), planned, 124)
        expect(r).toEqual({frames: [49, 96, 118], cuts: [76, 106]})
        expect(selectFrameIndices(planned, 124)[1]).toBeLessThan(76)
    })
    test('a cut smeared over two frames counts once', () => {
        expect(cutFrameIndices(clip({63: 0.55, 64: 0.3, 101: 0.62}), planned, 124).cuts).toEqual([63, 101])
    })
    test('a missing view is reported and the planned beats are kept', () => {
        const r = cutFrameIndices(clip({63: 0.55, 2: 0.9, 122: 0.9}), planned, 124)
        expect(r.problem).toBe('2 of 3 views found - frames taken at the planned beats')
        expect(r.frames).toEqual(selectFrameIndices(planned, 124))
    })
    test('more cuts than views: the strongest are kept and it is reported', () => {
        const r = cutFrameIndices(clip({30: 0.3, 63: 0.55, 101: 0.62}), planned, 124)
        expect(r.cuts).toEqual([63, 101])
        expect(r.problem).toBe('4 views for 3 planned - the 2 strongest cuts kept')
    })
})

describe('a location sheet guided by a previs clip (#1400)', () => {
    const hall = {
        beatTimes: [0, 1.71, 3.46],
        views: ['From the south looking north to the throne', 'From the throne end looking south.', 'High oblique from the west.'],
    }
    test('the prompt binds the anchor and the clip and gives every view its own timed shot', () => {
        const {prompt, beatTimes} = guidedLocationSequencePrompt('A marble hall.', 124, hall)
        expect(beatTimes).toEqual(hall.beatTimes)
        expect(prompt).toStartWith('subject_definitions:\n<Subject 1> is the place of <Picture 1>: A marble hall.')
        expect(prompt).toContain('<Video 1> is a 3-shot graybox previs of the same location.')
        expect(prompt).toContain('3 still camera setups, 2 clean hard cuts')
        expect(prompt).toContain(
            '[Shot 1] 00:00.000–00:01.710. From the south looking north to the throne.\n[Shot 2] 00:01.710–00:03.460. Hard cut. From the throne end looking south.\n',
        )
        expect(prompt).toContain('[Shot 3] 00:03.460–00:05.167. Hard cut. High oblique from the west.')
    })
    test('read from guide.mp4 and guide.json in the sheet folder; none there, none used', () => {
        const project = mkdtempSync(join(tmpdir(), 'guide-'))
        const sheet = 'assets/sequence/locations/hall'
        mkdirSync(join(project, sheet), {recursive: true})
        expect(readSheetGuide(project, sheet)).toBeUndefined()
        writeFileSync(join(project, sheet, 'guide.mp4'), '')
        expect(() => readSheetGuide(project, sheet)).toThrow('needs assets/sequence/locations/hall/guide.json')
        writeFileSync(join(project, sheet, 'guide.json'), JSON.stringify({beatTimes: [0, 2], views: ['one']}))
        expect(() => readSheetGuide(project, sheet)).toThrow('as many views as beatTimes')
        writeFileSync(join(project, sheet, 'guide.json'), JSON.stringify(hall))
        expect(readSheetGuide(project, sheet)).toEqual({file: `${sheet}/guide.mp4`, ...hall})
    })
})
