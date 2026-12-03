import {describe, expect, test} from 'bun:test'
import {clipCuts, countShotsPerBeat} from './compose.ts'
import type {BeatShots, Character, StoryBeat} from './project.ts'
import {beatBoundPair, likeness, mergeClearRepeats, mergePairs, type ShotSpot} from './shot-merge.ts'

// narziss beat-11: shots 2 and 3 word for word "leans his upper body further forward", only the size different - one shot again
const lean = '{Narcissus} leans his upper body further forward, his fingertips pressing into the water.'
const spots = (clips: number[]): ShotSpot[] => clips.map((clip, i) => ({clip, opens: i === 0 || clips[i - 1] !== clip, fixed: false}))

describe('a shot that shows the shot before it again (narziss beat-11)', () => {
    test('word for word is one longer shot; something that happens next stays', () => {
        const plan: BeatShots = {shots: [{action: '{Narcissus} sits on the bank.'}, {action: lean}, {action: lean}, {action: 'A leaf falls onto the pond.'}]}
        expect(mergeClearRepeats(plan, spots([0, 0, 0, 0]))).toEqual([3])
        expect(plan.merged).toEqual([3])
        expect(plan.shots.map(s => s.action)).toEqual(['{Narcissus} sits on the bank.', lean, 'A leaf falls onto the pond.'])
    })

    test('never the shot that opens a clip', () => {
        const plan: BeatShots = {shots: [{action: lean}, {action: lean}]}
        expect(mergeClearRepeats(plan, spots([0, 1]))).toEqual([])
        expect(plan.merged).toBeUndefined()
    })

    test('across the first cut of a clip the earlier one goes, the shot before it runs on (narziss beat-11)', () => {
        const plan: BeatShots = {shots: [{action: '{Narcissus} sits on the bank.'}, {action: lean}, {action: lean}]}
        expect(mergeClearRepeats(plan, spots([0, 0, 1]))).toEqual([2])
        expect(plan.shots.map(s => s.action)).toEqual(['{Narcissus} sits on the bank.', lean])
    })

    test('the last shot of a beat that the next beat opens with again goes (narziss beat-01/02)', () => {
        const prev: BeatShots = {shots: [{action: '{Narcissus} sits on the bank.'}, {action: lean}]}
        const next: BeatShots = {shots: [{action: lean}, {action: 'A leaf falls.'}]}
        expect(beatBoundPair(prev, spots([0, 0]), next)).toMatchObject({drop: 2, likeness: 1})
        expect(beatBoundPair(prev, spots([0, 1]), next)).toBeUndefined()
    })

    test('a pair whose words only partly match is a pair to ask about', () => {
        const plan: BeatShots = {
            shots: [{action: '{Narcissus} kneels at the water and looks down.'}, {action: '{Narcissus} kneels at the water, his hand on the moss.'}],
        }
        const [pair] = mergePairs(plan, spots([0, 0]))
        expect(pair!.b).toBe(2)
        expect(pair!.likeness).toBeGreaterThan(0.5)
        expect(pair!.likeness).toBeLessThan(0.8)
        expect(likeness(lean, lean)).toBe(1)
    })
})

describe('a merged shot in the cuts of its clip', () => {
    const beat = {
        id: 'b1',
        order: 1,
        summary: 's',
        moments: ['a', 'b', 'c', 'd'],
        locationId: 'pond',
        characterIds: ['n'],
        intensity: 0.5,
        weight: 1,
        kind: 'build',
        stateAfter: [],
    } as StoryBeat
    const characters: Character[] = [{id: 'n', name: 'Narcissus', role: 'singer'}]
    const downbeats = [0, 2, 4, 6, 8, 10]
    const base = {
        slots: [{id: 'slot-001', index: 0, section: 'Verse', start: 0, end: 8, bars: 4, energy: 0.5, lyrics: []}],
        mapping: [{slotId: 'slot-001', beatId: 'b1'}],
        beats: [beat],
        characters,
        music: {bpm: 120, durationSec: 10, downbeats, barEnergy: downbeats.map(() => 0.5), sections: []},
    }
    test('loses its cut - the shot before runs on - and the planner still numbers the shots as planned', () => {
        const cuts = clipCuts(base).get('slot-001')!
        const n = countShotsPerBeat(base).b1!
        expect(n).toBeGreaterThan(1)
        const shots = Array.from({length: n - 1}, (_, i) => ({action: `shot ${i + 1}`}))
        const merged = {b1: {shots, merged: [n]}}
        expect(clipCuts({...base, shotMoments: merged}).get('slot-001')).toEqual(cuts.slice(0, -1))
        expect(clipCuts({...base, shotMoments: merged, unmerged: true}).get('slot-001')).toEqual(cuts)
    })
})
