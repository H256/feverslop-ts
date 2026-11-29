import {expect, test} from 'bun:test'
import {defaults} from './config.ts'
import {continuityImpact, prepareContinuityReplan} from './inputs.ts'
import {fingerprintOf, type Project} from './project.ts'

const fixture = () =>
    ({
        inputs: {continuity: fingerprintOf('auto')},
        timeline: {
            maxClipSec: 8.25,
            slots: [
                {id: 'a', start: 0, end: 8},
                {id: 'b', start: 8, end: 16},
                {id: 'c', start: 16, end: 24},
            ],
        },
        mapping: [
            {slotId: 'a', beatId: 'long'},
            {slotId: 'b', beatId: 'long'},
            {slotId: 'c', beatId: 'single'},
        ],
        beats: [
            {id: 'long', continuous: true},
            {id: 'single', continuous: true},
        ],
        blocking: {long: {staging: 'old'}, single: {staging: 'keep'}},
        shotMoments: {long: {shots: []}, single: {shots: []}},
        shotViews: {long: [0], single: [1]},
    }) as unknown as Project

test('a larger clip limit keeps the cut and only the changed multi-clip beat is replanned', () => {
    const data = fixture()
    const impact = continuityImpact(data, {...defaults, continuity: 'never', contextFrames: 0})
    expect(impact).toEqual({recut: false, beats: ['long']})
    prepareContinuityReplan(data, impact.beats)
    expect(data.blocking).toBeUndefined()
    expect(data.partials?.blocking?.single?.value).toEqual({staging: 'keep'})
    expect(data.partials?.blocking?.long).toBeUndefined()
    expect(data.shotMoments).toEqual({single: {shots: []}})
    expect(data.shotViews).toEqual({single: [1]})
    expect(data.timeline?.slots).toHaveLength(3)
})

test('a lower limit recuts only when an existing clip exceeds it', () => {
    const data = fixture()
    expect(continuityImpact(data, {...defaults, continuity: 'auto', contextFrames: 22}).recut).toBe(false)
    expect(continuityImpact(data, {...defaults, continuity: 'auto', contextFrames: 39}).recut).toBe(true)
})
