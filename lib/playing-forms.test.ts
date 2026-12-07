import {expect, test} from 'bun:test'
import {formsById, playersOf, playingFormsPrompt} from './playing-forms.ts'
import type {Character} from './project.ts'

const cast: Character[] = [
    {id: 'lyra', name: 'Lyra', role: 'singer'},
    {id: 'kol', name: 'Kol', role: 'drummer', prop: 'a black drum kit', propStem: 'drums'},
    {id: 'sword', name: 'Ash', role: 'knight', prop: 'a sword'},
]

test('only who plays an instrument of the song is asked (#1409)', () => {
    expect(playersOf(cast)).toEqual([{id: 'kol', name: 'Kol', role: 'drummer', prop: 'a black drum kit', layer: 'drums'}])
})

test('the answer by id, trimmed, a missing or empty one left out', () => {
    const players = [...playersOf(cast), {id: 'vex', name: 'Vex', role: 'drummer', prop: 'kit', layer: 'drums' as const}]
    expect(
        formsById(players, {
            forms: [
                {name: 'Kol', form: ' a tight groove. '},
                {name: 'Vex', form: ''},
            ],
        }),
    ).toEqual({kol: 'a tight groove'})
    expect(formsById(players, {})).toEqual({})
})

test('the question names every player and asks for the drums split by limb', () => {
    const input = playingFormsPrompt([{name: 'Kol', role: 'drummer', prop: 'kit', layer: 'drums'}], {bpm: 129.2, musicStyle: 'gothic metal'}).input
    expect(input).toContain('"name":"Kol"')
    expect(input).toContain('"bpm":129')
    expect(input).toContain('hi-hat')
})
