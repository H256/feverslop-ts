import {expect, test} from 'bun:test'
import prism from './h3-sequence-to-sheet-prism.ts'
import turbo from './h3-sequence-to-sheet.ts'
import type {SequenceWorkflowOptions, WorkflowResult} from '../helpers.ts'

const sheet: SequenceWorkflowOptions = {
    prompt: 'A hall',
    startFrame: 'hall/anchor.png',
    frames: 124,
    orientation: 'landscape',
    resolution: '640x384',
    seed: 1,
    filenamePrefix: 'test',
}
type Graph = Record<string, {class_type: string; inputs: Record<string, unknown>}>
const graph = (result: WorkflowResult) => result.workflow.build({outputs: {result: result.output}}).workflow as Graph
const node = (g: Graph, type: string) => Object.entries(g).find(([, n]) => n.class_type === type)

test('a sheet without a guide starts on the anchor as its first frame', () => {
    const g = graph(prism(sheet))
    expect(node(g, 'MiniMaxH3ImageToVideo')).toBeDefined()
    expect(node(g, 'MiniMaxH3ReferenceToVideo')).toBeUndefined()
})

test('a guided sheet (#1400) is Ref2V: the anchor as reference picture, the guide clip as reference video', () => {
    const g = graph(prism({...sheet, guideVideo: 'hall/guide.mp4'}))
    expect(node(g, 'MiniMaxH3ImageToVideo')).toBeUndefined()
    const [id, references] = node(g, 'MiniMaxH3ReferenceToVideo')!
    const [anchorId] = node(g, 'LoadImage')!
    const [loadId, load] = node(g, 'LoadVideo')!
    const [guideId, guide] = node(g, 'GetVideoComponents')!
    expect(load.inputs.file).toBe('hall/guide.mp4')
    expect(guide.inputs.video).toEqual([loadId, 0])
    expect(references.inputs['ref_images.ref_image_0']).toEqual([anchorId, 0])
    expect(references.inputs['ref_videos.ref_video_0']).toEqual([guideId, 0])
    expect(references.inputs.ref_image_size).toBe('match')
    // the sampler runs on the guided conditioning and latent
    expect(node(g, 'BasicGuider')![1].inputs.conditioning).toEqual([id, 0])
    expect((node(g, 'SamplerCustomAdvanced')![1].inputs.latent_image as unknown[])[0]).toBe(id)
})

test('the first-frame turbo model refuses a guide', () => {
    expect(() => turbo({...sheet, guideVideo: 'hall/guide.mp4'})).toThrow('h3-sequence-to-sheet-prism')
})
