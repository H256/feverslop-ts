import {describe, expect, test} from 'bun:test'
import {buildClipRequests, clipCuts, countShotsPerBeat, propActivityPerBeat} from './compose.ts'
import type {Character, ShotPlan, StoryBeat} from './project.ts'
import {castProps} from './props.ts'

// A band that breaks off inside a clip (#968): the quiet is a shot of its own - one shot from the playing into the quiet was
// rendered playing all through it. tides-of-eternal-flame-261113, slot-025: the band is out from 2:42.45 to 2:46.65.
const band: Character[] = [
    {id: 'lead', name: 'Lead', role: 'singer'},
    {id: 'gtr', name: 'Gtr', role: 'guitarist', prop: 'an electric guitar', propStem: 'guitar'},
]
const beat = {
    id: 'b1',
    order: 1,
    summary: 'Lead sings the bridge, Gtr beside her.',
    moments: ['Lead sings.'],
    locationId: 'stage',
    characterIds: ['lead', 'gtr'],
    intensity: 0.5,
    weight: 1,
    kind: 'build',
    stateAfter: [],
} as StoryBeat
const slots = [{id: 'slot-025', index: 0, section: 'Bridge', start: 160.287, end: 168.229, bars: 4, energy: 0.6, lyrics: []}]
const mapping = [{slotId: 'slot-025', beatId: 'b1'}]
const music = {bpm: 123, durationSec: 215, downbeats: [158.29, 160.29, 162.26, 164.26, 166.32, 168.23], barEnergy: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6], sections: []}
const propActivity = {
    guitar: [
        {start: 0.6, end: 162.45},
        {start: 166.65, end: 178.7},
    ],
}
const base = {slots, mapping, beats: [beat], characters: band, music, propActivity}
const shot = (action: string): ShotPlan => ({action, characters: ['lead', 'gtr']})

describe('a break of the band inside a clip', () => {
    test('is a shot of its own: playing, the quiet, the band coming back', () => {
        expect(clipCuts(base).get('slot-025')).toEqual([0, 1.973, 6.033])
        expect(countShotsPerBeat(base)).toEqual({b1: 3})
    })

    test('a beat planned before with the cuts on the bars keeps them until it is planned again', () => {
        const planned = {b1: {shots: [shot('Gtr strums.'), shot('Lead sings.')]}}
        expect(clipCuts({...base, shotMoments: planned}).get('slot-025')).toEqual([0, 3.973])
        // planned for the new cuts: those
        const replanned = {b1: {shots: [shot('Gtr strums.'), shot('Lead sings alone.'), shot('Gtr strikes back in.')]}}
        expect(clipCuts({...base, shotMoments: replanned}).get('slot-025')).toEqual([0, 1.973, 6.033])
    })

    test('the planner is told when in a shot the instrument is heard', () => {
        const [gtr] = propActivityPerBeat(base, propActivity).b1!
        expect(gtr!.activePerShot).toEqual([true, false, true])
        // shot 1 runs to 2:42.26, a moment before the guitar stops: heard all through it; shot 3 from 2:46.32, the guitar from 2:46.65
        expect(gtr!.heardPerShot).toEqual([undefined, undefined, [{start: 0.33, end: 1.909}]])
    })

    test('the clip prompt is cut in three shots', () => {
        const c = buildClipRequests({
            ...base,
            locations: [{id: 'stage', name: 'Stage'}],
            characterDescriptions: {},
            locationDescriptions: {},
            lookBrief: '',
            language: 'English',
            stemsAvailable: true,
            shotMoments: {b1: {shots: [shot('Gtr strums.'), shot('Lead sings alone.'), shot('Gtr strikes back in.')]}},
            props: castProps(band),
        })[0]!
        expect(c.shots.map(s => s.at)).toEqual([0, 1.973, 6.033])
        expect(c.prompt).toContain('cut in 3 shots')
    })
})

describe('the windows the planner is told (#982)', () => {
    // no break (the guitar plays into the second shot and stops there): the cuts are on the bars; a sung word crosses the middle one,
    // so compose moves it out of the word - and the planner is told the second shot's heard time from the cut that is made
    const stops = {guitar: [{start: 0, end: 165.287}]}
    const words = [{text: 'rain', start: 3.7, end: 4.3}]
    const sung = {...base, slots: [{...slots[0]!, vocals: [{line: 0, text: 'rain', start: 3.7, end: 4.3, words}]}]}
    const planned = {b1: {shots: [shot('Gtr strums.'), shot('Lead sings.')]}}
    const singing = {singers: ['lead'], lines: [{line: 0, text: 'rain', singers: ['lead']}]}
    test('with a sung word over a cut, the heard time follows the cut that is made, out of the word', () => {
        expect(clipCuts({...sung, shotMoments: planned}).get('slot-025')).toEqual([0, 3.973])
        const [still] = propActivityPerBeat({...sung, shotMoments: planned}, stops).b1!
        const [moved] = propActivityPerBeat({...sung, shotMoments: planned, singing}, stops).b1!
        // cut on the bar: 3.973 s into the clip, the guitar stops at 165.287 - 160.287 = 5 s: heard 1.027 s of the second shot
        expect(still!.heardPerShot![1]).toEqual([{start: 0, end: 1.027}])
        // the cut moved out of the word (before it, 3.6 s): heard 1.4 s of the shot that now starts there
        expect(moved!.heardPerShot![1]).toEqual([{start: 0, end: 1.4}])
    })
})

// #1414: a story beat - the band is not on screen playing, whatever the stems hold
describe('a story beat', () => {
    test('has no players, so no shot of it plays an instrument', () => {
        expect(propActivityPerBeat({...base, beats: [{...beat, performance: false}]}, propActivity).b1).toBeUndefined()
        expect(propActivityPerBeat({...base, beats: [{...beat, performance: true}]}, propActivity).b1).toHaveLength(1)
    })
    test('a part of the song without the band has no players, the beat chosen as a band beat has', () => {
        expect(propActivityPerBeat({...base, bandParts: {Bridge: false}}, propActivity).b1).toBeUndefined()
        expect(propActivityPerBeat({...base, bandParts: {Bridge: true}}, propActivity).b1![0]!.activePerShot).toEqual([true, false, true])
        expect(propActivityPerBeat({...base, beats: [{...beat, performance: true}], bandParts: {Bridge: false}}, propActivity).b1).toHaveLength(1)
    })
})

// #1429: in a part of the song with the band on screen a band shot runs about 4 s at most; elsewhere, and without players, the cuts stay
describe('band shots in a band part', () => {
    const long = [{id: 'slot-001', index: 0, section: 'Chorus', start: 0, end: 9.6, bars: 5, energy: 0.3, lyrics: []}]
    const beats = [{...beat, moments: ['Gtr plays.']}]
    const onBeat = {
        ...base,
        slots: long,
        mapping: [{slotId: 'slot-001', beatId: 'b1'}],
        beats,
        music: {...music, downbeats: [0, 1.92, 3.84, 5.76, 7.68]},
        propActivity: {guitar: [{start: 0, end: 20}]},
    }
    test('are cut to about 4 s, whatever the moments of the beat', () => {
        // one moment: merged into one shot (#1290) - a band shot is an event of the music, not a moment of the story
        expect(clipCuts(onBeat).get('slot-001')).toHaveLength(1)
        expect(clipCuts({...onBeat, bandParts: {Chorus: false}}).get('slot-001')).toHaveLength(1)
        expect(clipCuts({...onBeat, bandParts: {Chorus: true}}).get('slot-001')).toHaveLength(3)
    })
    test('a beat without players keeps its cuts in a band part', () => {
        const noBand = {...onBeat, characters: [band[0]!]}
        expect(clipCuts({...noBand, bandParts: {Chorus: true}}).get('slot-001')).toEqual(clipCuts(noBand).get('slot-001')!)
    })
})
