import {afterAll, expect, test} from 'bun:test'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {contentFaults, playsKeyboard} from './clip-content.ts'
import {removeHeld} from './previous-output.ts'
import {runProcess} from './process.ts'

const dir = mkdtempSync(join(tmpdir(), 'clip-content-test-'))
afterAll(() => removeHeld(dir))

test('a keyboard is played in a clip when its piano stem is heard, alone or in a mix', () => {
    expect(playsKeyboard([{stem: 'vocals'}, {stem: 'piano'}])).toBe(true)
    expect(playsKeyboard([{stem: 'mix-1', mix: ['guitar', 'piano']}])).toBe(true)
    expect(playsKeyboard([{stem: 'guitar'}, {stem: 'mix-1', mix: ['bass']}])).toBe(false)
})

// #1246: two frames of every shot go to the model; only the faults it was asked about come back
test('the frames of every shot are judged; the keys only where a keyboard is played', async () => {
    const video = join(dir, 'clip.mp4')
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4:r=24', video], {errorMessage: err => err})
    const asked: {images: number; keys: boolean}[] = []
    const answer = {
        faults: [
            {fault: 'keys', why: 'the keys face the camera'},
            {fault: 'twice', why: 'the singer twice'},
            {fault: 'other', why: 'not asked'},
        ],
    }
    const ask = async (options: {images?: string[]; input: string}) => (
        asked.push({images: options.images!.length, keys: options.input.includes('"keys"')}),
        answer
    )

    expect(await contentFaults(video, [{at: 0}, {at: 2}], 4, true, ask)).toEqual([
        {fault: 'keys', why: 'the keys face the camera'},
        {fault: 'twice', why: 'the singer twice'},
    ])
    expect(await contentFaults(video, [{at: 0}], 4, false, ask)).toEqual([{fault: 'twice', why: 'the singer twice'}])
    expect(asked).toEqual([
        {images: 4, keys: true},
        {images: 2, keys: false},
    ])
})
