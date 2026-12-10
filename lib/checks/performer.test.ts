import {expect, test} from 'bun:test'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {runProcess} from '../process.ts'
import {facePrompt, performerFaults} from './performer.ts'

// #1199: a ghost double - two faces over each other, or the background through a face - is asked in the same question as the face
// itself: no call more per frame
test('a face doubled in two frames of a shot marks the take, one frame alone does not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ghost-'))
    const video = join(dir, 'clip.mp4')
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=4', '-pix_fmt', 'yuv420p', video], {errorMessage: e => e})
    await runProcess(['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=64x64', '-frames:v', '1', join(dir, 'lyra.png')], {
        errorMessage: e => e,
    })
    const clip = {
        duration: 4,
        shots: [{at: 0, subjects: ['<Subject 1>']}],
        vocals: [],
        assets: {pictures: [{kind: 'character', subject: '<Subject 1>', file: 'lyra.png', name: 'Lyra'}]},
    } as unknown as Parameters<typeof performerFaults>[2]
    const answers = (doubles: boolean[]) => {
        let n = 0
        return async () => ({face: 'clear', same: 9, double: doubles[n++] ?? false})
    }
    const ghost = await performerFaults(video, dir, clip, answers([false, true, true]))
    expect(ghost).toHaveLength(1)
    expect(ghost[0]).toMatchObject({kind: 'ghost', at: 2})
    expect(ghost[0]!.why).toContain('Lyra in shot 1')
    expect(await performerFaults(video, dir, clip, answers([false, true, false]))).toEqual([])
    expect(facePrompt([]).schema).toMatchObject({required: ['face', 'same', 'double']})
    // two ffmpeg starts and six frames: past the 5 s default on a loaded Windows machine
}, 30_000)
