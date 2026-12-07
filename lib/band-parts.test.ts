import {describe, expect, test} from 'bun:test'
import {bandPartsPrompt, readBandParts, songParts} from './band-parts.ts'

const sections = [
    {label: 'Verse', start: 0, end: 20, energy: 0.3},
    {label: 'Chorus', start: 20, end: 40, energy: 0.8},
    {label: 'Verse', start: 40, end: 60, energy: 0.4},
    {label: 'Chorus', start: 60, end: 80, energy: 0.9},
]

describe('band parts (#1414)', () => {
    test('each part once, with its times and mean loudness', () => {
        expect(songParts(sections)).toEqual(['Verse', 'Chorus'])
        const ask = bandPartsPrompt(sections, '[Verse]\nla')
        expect(ask.input).toContain('- "Verse": 0-20 s, 40-60 s, loudness 0.35')
        expect(ask.input).toContain('- "Chorus": 20-40 s, 60-80 s, loudness 0.85')
        expect(JSON.stringify(ask.schema)).toContain('"required":["Verse","Chorus"]')
    })
    test('a part the answer leaves out keeps the band, as before', () => {
        expect(readBandParts({band: {Verse: false}}, sections)).toEqual({Verse: false, Chorus: true})
        expect(readBandParts('nonsense', sections)).toEqual({Verse: true, Chorus: true})
    })
})
