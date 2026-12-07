import {describe, expect, test} from 'bun:test'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readShotChoices, SHOT_CHOICES_FILE, writeShotChoice} from './shot-choices.ts'

describe('shot choices (#1411)', () => {
    test('a choice is set, read and cleared by shot id; a wrong id or value is not taken', () => {
        const dir = mkdtempSync(join(tmpdir(), 'shot-choices-'))
        expect(readShotChoices(dir)).toEqual({})
        writeShotChoice(dir, 'beat-09:shot2', 'shown')
        writeShotChoice(dir, 'beat-10:shot1', 'hidden')
        expect(readShotChoices(dir)).toEqual({'beat-09:shot2': {strikingHand: 'shown'}, 'beat-10:shot1': {strikingHand: 'hidden'}})
        writeShotChoice(dir, 'beat-09:shot2', undefined)
        expect(readShotChoices(dir)).toEqual({'beat-10:shot1': {strikingHand: 'hidden'}})
        expect(() => writeShotChoice(dir, 'slot-019', 'shown')).toThrow('not a shot id')
        // written by hand: an unknown value is skipped, not taken as a choice
        writeFileSync(join(dir, SHOT_CHOICES_FILE), JSON.stringify({'beat-01:shot1': {strikingHand: 'maybe'}}))
        expect(readShotChoices(dir)).toEqual({})
        expect(JSON.parse(readFileSync(join(dir, SHOT_CHOICES_FILE), 'utf8'))).toBeTruthy()
    })
})
