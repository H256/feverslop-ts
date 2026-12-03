import {expect, test} from 'bun:test'
import {loadWorkflow} from './render.ts'

test('two jobs loading one workflow at once both get it fully evaluated (#1302)', async () => {
    type Module = {default: unknown; renderFrames?: (frames: number) => number}
    const [a, b] = await Promise.all([loadWorkflow<Module>('h3-ref2video-2pass'), loadWorkflow<Module>('h3-ref2video-2pass')])
    expect(a).toBe(b)
    expect(typeof b.renderFrames).toBe('function')
})
