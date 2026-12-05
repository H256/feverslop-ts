import {expect, test} from 'bun:test'
import {directionViewCache} from './views.ts'

const base = {
    a: {staging: 'attic', shots: [{action: 'Enters.'}, {action: 'Waits.'}, {action: 'Leaves.'}]},
    b: {shots: [{action: 'Looks down.'}]},
}
const edited = {...base, a: {...base.a, shots: [{action: 'Enters.'}, {action: 'Waits.', view: 'back'}, {action: 'Leaves.'}]}}
const views = {a: [0, 1, 2], b: [1]}

test('reselects only the edited shot and retains neighboring views in the same beat', () => {
    const initial = directionViewCache(base, base, views)
    expect(initial.invalidated).toBe(false)
    const change = directionViewCache(base, edited, initial.kept, initial.keys)
    expect(change.kept).toEqual({a: [0, undefined, 2], b: [1]})
    expect(change.invalidated).toBe(true)
    const repeat = directionViewCache(base, edited, {a: [0, 3, 2], b: [1]}, change.keys)
    expect(repeat.invalidated).toBe(false)
    const restore = directionViewCache(base, base, repeat.kept, repeat.keys)
    expect(restore.kept).toEqual({a: [0, undefined, 2], b: [1]})
    expect(restore.invalidated).toBe(true)
})

test('migrates legacy beat hashes while preserving the original neighboring shots', () => {
    const stamp = Bun.hash(JSON.stringify(base.a)).toString(16)
    expect(directionViewCache(base, edited, views, {a: stamp}).kept.a).toEqual([0, undefined, 2])
})

test('keeps saved views on upgrade when a legacy hash cannot identify individual shot changes', () => {
    expect(directionViewCache(base, edited, views, {a: 'older-directed-plan'}).kept.a).toEqual([0, 1, 2])
})

test('reselects if the staging changes or a view is missing', () => {
    const initial = directionViewCache(base, base, views)
    const staged = {...base, a: {...base.a, staging: 'street'}}
    expect(directionViewCache(base, staged, views, initial.keys).kept.a).toEqual([undefined, undefined, undefined])
    expect(directionViewCache(base, base, {a: [0, -1, 2], b: [1]}, initial.keys).kept.a).toEqual([0, undefined, 2])
})
