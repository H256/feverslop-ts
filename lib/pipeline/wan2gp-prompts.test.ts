import {afterAll, expect, test} from 'bun:test'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {ClipRequest} from '../compose.ts'
import type {ProjectConfig} from '../config.ts'
import {removeHeld} from '../previous-output.ts'
import {ProjectStore} from '../project.ts'
import {fingerprint} from '../provenance.ts'
import {WAN2GP_PROMPT_RULES} from '../wan2gp-prompt.ts'
import {planWan2gpPrompts} from './wan2gp-prompts.ts'

const outputDir = mkdtempSync(join(tmpdir(), 'wan2gp-prompts-'))
afterAll(() => removeHeld(outputDir))

// a step that only kept per-clip answers had no result, so the status asked for it forever ("1 step(s) to generate: wan2gpPrompts")
test('the step has a result once every clip was asked', async () => {
    const project = new ProjectStore('zz-not-on-disk')
    project.save = async () => {}
    const clip = {id: 'slot-001', prompt: 'long', assets: {pictures: []}} as unknown as ClipRequest
    const input = {prompt: clip.prompt, pictures: [], rules: WAN2GP_PROMPT_RULES}
    project.data.partials = {wan2gpPrompts: {[clip.id]: {fingerprint: fingerprint(input), value: 'short'}}}

    await planWan2gpPrompts(project, {renderEngine: 'wan2gp'} as ProjectConfig, [clip], outputDir)

    expect(project.data.wan2gpPrompts).toEqual({'slot-001': 'short'})
    expect(clip.wan2gpPrompt).toBe('short')
})
