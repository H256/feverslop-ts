import {expect, test} from 'bun:test'
import {mapBeatsToSlots} from './music.ts'
import type {Slot, StoryBeat} from './project.ts'

const slot = (i: number, energy: number) => ({id: `slot-${i}`, index: i, section: 'x', start: i * 5, end: i * 5 + 5, bars: 2, energy, lyrics: []}) as Slot
const beat = (i: number, intensity: number, weight = 1) => ({id: `beat-${i}`, intensity, weight, kind: 'story'}) as unknown as StoryBeat
const startOf = (assignments: {slotId: string; beatId: string}[], id: string) => Number(assignments.find(a => a.beatId === id)!.slotId.slice(5))

// #1256: the energy match alone pulled a calm beat early onto a quiet stretch, a clip and more before the stretch it was
// written for - every beat after it slid along
test('a beat stays near the stretch of the song it was written for', () => {
    // 12 clips, 4 beats of 3 clips each; the music is quiet early and loud late, the beats the other way round
    const slots = [0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9].map((e, i) => slot(i, e))
    const beats = [beat(1, 0.2), beat(2, 0.9), beat(3, 0.2), beat(4, 0.9)]
    const m = mapBeatsToSlots(beats, slots)
    expect(beats.map(b => startOf(m, b.id))).toEqual([0, 3, 6, 9])
})

test('a heavy beat still gets more screen time, the rest stay near their stretch', () => {
    const slots = Array.from({length: 12}, (_, i) => slot(i, 0.5))
    const beats = [beat(1, 0.5), beat(2, 0.5, 2), beat(3, 0.5), beat(4, 0.5)]
    const m = mapBeatsToSlots(beats, slots)
    const starts = beats.map(b => startOf(m, b.id))
    expect(starts[2]! - starts[1]!).toBeGreaterThan(3)
    starts.forEach((s, i) => expect(Math.abs(s - i * 3)).toBeLessThanOrEqual(2))
})
