import {afterAll, expect, test} from 'bun:test'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {contentFaults, playsKeyboard} from './clip-content.ts'
import type {AskOptions} from './llm.ts'
import {removeHeld} from './previous-output.ts'
import {runProcess} from './process.ts'

const dir = mkdtempSync(join(tmpdir(), 'clip-content-test-'))
afterAll(() => removeHeld(dir))

test('a keyboard is played in a clip when its piano stem is heard, alone or in a mix', () => {
    expect(playsKeyboard([{stem: 'vocals'}, {stem: 'piano'}])).toBe(true)
    expect(playsKeyboard([{stem: 'mix-1', mix: ['guitar', 'piano']}])).toBe(true)
    expect(playsKeyboard([{stem: 'guitar'}, {stem: 'mix-1', mix: ['bass']}])).toBe(false)
})

// #1246: whether someone is there twice is judged on the whole frames, the keys on close views of the keyboard cut out of them
test('the whole frames for a person drawn twice; the keyboard found, cut out and its keys judged', async () => {
    const video = join(dir, 'clip.mp4')
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4:r=24', video], {errorMessage: err => err})
    const asked: {kind: string; images: number}[] = []
    const ask = async (options: AskOptions): Promise<Record<string, unknown>> => {
        const kind = options.input.includes('"box"') ? 'box' : options.input.includes('"wrong"') ? 'keys' : 'twice'
        asked.push({kind, images: options.images!.length})
        if (kind === 'twice') return {faults: [{why: 'the singer twice'}]}
        // the keyboard is in the first frame only
        if (kind === 'box') return {box: asked.filter(a => a.kind === 'box').length === 1 ? [0.2, 0.5, 0.8, 0.9] : null}
        return {wrong: [{picture: 1, why: 'the keys face the camera'}]}
    }

    expect(await contentFaults(video, [{at: 0}, {at: 2}], 4, true, ask)).toEqual([
        {fault: 'twice', why: 'the singer twice'},
        {fault: 'keys', why: 'the keys face the camera'},
    ])
    // the four frames whole, each looked for a keyboard, then the one close view
    expect(asked).toEqual([{kind: 'twice', images: 4}, ...Array(4).fill({kind: 'box', images: 1}), {kind: 'keys', images: 1}])

    asked.length = 0
    expect(await contentFaults(video, [{at: 0}], 4, false, ask)).toEqual([{fault: 'twice', why: 'the singer twice'}])
    expect(asked).toEqual([{kind: 'twice', images: 2}])
})
