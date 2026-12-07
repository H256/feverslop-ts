import {describe, expect, test} from 'bun:test'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {bandShare, BEAT_CHOICES_FILE, readBeatChoices, withBeatChoices, writeBeatChoice} from './beat-choices.ts'
import type {StoryBeat} from './project.ts'

const beat = (id: string, performance?: boolean, characterIds = ['gtr']) =>
    ({id, characterIds, ...(performance === undefined ? {} : {performance})}) as StoryBeat

describe('beat choices (#1414)', () => {
    test('are written, read back, cleared, and override the planner', () => {
        const dir = mkdtempSync(join(tmpdir(), 'beat-choices-'))
        expect(readBeatChoices(dir)).toEqual({})
        writeBeatChoice(dir, 'beat-02', false)
        writeBeatChoice(dir, 'beat-03', true)
        expect(readBeatChoices(dir)).toEqual({'beat-02': {performance: false}, 'beat-03': {performance: true}})
        const beats = withBeatChoices([beat('beat-01', true), beat('beat-02', true), beat('beat-03', false)], readBeatChoices(dir))
        expect(beats.map(b => b.performance)).toEqual([undefined, false, true])
        writeBeatChoice(dir, 'beat-02', undefined)
        expect(readBeatChoices(dir)).toEqual({'beat-03': {performance: true}})
        expect(() => writeBeatChoice(dir, 'beat-02:shot1', true)).toThrow()
    })
    test('a hand-edited file keeps only beat ids with a boolean', () => {
        const dir = mkdtempSync(join(tmpdir(), 'beat-choices-'))
        writeFileSync(join(dir, BEAT_CHOICES_FILE), JSON.stringify({'beat-01': {performance: 'no'}, x: {performance: true}, 'beat-02': {performance: false}}))
        expect(readBeatChoices(dir)).toEqual({'beat-02': {performance: false}})
    })
    test('the band share counts the shots in which somebody plays', () => {
        const props = {
            'beat-01': [
                {characterId: 'gtr', prop: 'guitar', activePerShot: [true, false]},
                {characterId: 'bass', prop: 'bass', activePerShot: [false, true]},
            ],
            'beat-02': [{characterId: 'gtr', prop: 'guitar', activePerShot: [false, false]}],
        }
        expect(bandShare(props, {'beat-01': 2, 'beat-02': 2, 'beat-03': 4})).toBe(0.25)
        expect(bandShare(undefined, {'beat-01': 2})).toBeUndefined()
    })
})
