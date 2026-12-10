import {expect, test} from 'bun:test'
import {ghostReframes, REFRAME_CAMERA} from './ghost-reframe.ts'

const shots = [
    {id: 'beat-01:shot1', start: 10, end: 13, data: {size: 'close'}},
    {id: 'beat-01:shot2', start: 13, end: 16, data: {size: 'wide'}},
]
const ghost = (at: number) => ({kind: 'ghost' as const, at, seconds: 1})

test('a ghosted shot gets one size wider and a slow push-in, by the song time of the finding (#1461)', () => {
    expect(ghostReframes([ghost(1)], 10, shots, [])).toEqual([
        {id: 'ghost-reframe-beat-01:shot1', scope: {kind: 'shot', id: 'beat-01:shot1'}, size: 'medium', camera: REFRAME_CAMERA},
    ])
    // a wide shot cannot go wider: the camera alone changes
    expect(ghostReframes([ghost(4)], 10, shots, [])).toEqual([
        {id: 'ghost-reframe-beat-01:shot2', scope: {kind: 'shot', id: 'beat-01:shot2'}, camera: REFRAME_CAMERA},
    ])
})

test('once per shot, other findings and times outside the shots are left alone', () => {
    expect(ghostReframes([ghost(1)], 10, shots, [{id: 'ghost-reframe-beat-01:shot1'}])).toEqual([])
    expect(ghostReframes([ghost(1), ghost(2)], 10, shots, [])).toHaveLength(1)
    expect(ghostReframes([{kind: 'face', at: 1, seconds: 1}], 10, shots, [])).toEqual([])
    expect(ghostReframes([ghost(30)], 10, shots, [])).toEqual([])
})
