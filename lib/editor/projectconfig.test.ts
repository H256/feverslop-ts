import {removeHeld} from '../previous-output.ts'
import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {loadProjectConfig} from '../config.ts'
import type {ClipRequest} from '../compose.ts'
import {clipFingerprint} from '../render.ts'
import {previewConfig, readConfig, workflowsByKind, writeConfig} from './projectconfig.ts'
import type {EditorTarget} from './project.ts'

// The settings of a project: what the Settings page shows, and what a change would do (#576)
let root: string
const write = (file: string, content: unknown) => {
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}
const music = (): EditorTarget => ({id: 'music', kind: 'music', dir: join(root, 'projects', 'music')})
const film = (): EditorTarget => ({id: 'film', kind: 'film', dir: join(root, 'films', 'film')})
const configOf = (target: EditorTarget) => JSON.parse(readFileSync(join(target.dir, 'config.json'), 'utf8'))

beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'project-config-'))
    write(join(music().dir, 'config.json'), {singers: ['elias'], videoWorkflow: 'h3-ref2video-2pass', contextFrames: 22})
    write(join(film().dir, 'project.json'), {})
    // one clip rendered from the plan as it is: current - until the settings it is made from change
    const request: ClipRequest = {
        id: 'slot-001',
        index: 1,
        start: 0,
        end: 2,
        duration: 2,
        frameStart: 0,
        frames: 48,
        section: 'Verse',
        beatId: 'b1',
        shots: [],
        assets: {pictures: [], audio: []},
        prompt: 'a prompt',
    } as unknown as ClipRequest
    write(join(music().dir, 'output/clips/slot-001.json'), request)
    write(join(music().dir, 'videos/slot-001.mp4'), '0123456789')
    write(join(music().dir, 'videos/slot-001.mp4.json'), {fingerprint: clipFingerprint(request, music().dir, await loadProjectConfig(music().dir))})
})
afterAll(() => removeHeld(root))

test('settings preview reports whether the next run keeps the cut or replans every beat', async () => {
    const target: EditorTarget = {id: 'continuity', kind: 'music', dir: join(root, 'projects', 'continuity')}
    write(join(target.dir, 'config.json'), {continuity: 'auto', contextFrames: 22})
    write(join(target.dir, 'project.json'), {
        beats: [{id: 'b1', continuous: true}],
        mapping: [
            {slotId: 'a', beatId: 'b1'},
            {slotId: 'b', beatId: 'b1'},
        ],
        timeline: {
            maxClipSec: 8.25,
            slots: [
                {id: 'a', start: 0, end: 8},
                {id: 'b', start: 8, end: 16},
            ],
        },
    })
    expect((await previewConfig(target, {continuity: 'never'})).notes).toContain('The next run keeps the cut and replans the blocking and shots of 1 beat.')
    expect((await previewConfig(target, {contextFrames: 39})).notes).toContain(
        'The next run cuts the song again and replans every beat because a clip exceeds the new limit.',
    )
})

describe('what the project has', () => {
    test('every setting with its value, its default, and whether config.json has it; other keys are not offered', async () => {
        const {settings} = await readConfig(music())
        const by = (key: string) => settings.find(s => s.key === key)!
        expect(by('videoWorkflow')).toMatchObject({
            value: 'h3-ref2video-2pass',
            default: 'h3-ref2video-prism-2pass',
            own: true,
            control: 'select',
            group: 'Workflows',
        })
        expect(by('videoAspect')).toMatchObject({value: '16:9', own: false})
        expect(by('contextFrames')).toMatchObject({value: 22, default: 0, own: true, control: 'number'})
        expect(settings.some(s => s.key === 'singers')).toBe(false)
    })
    test('the workflows offered are the ones of that kind, the film its own, and the one the project has is always among them', async () => {
        const choices = (settings: Awaited<ReturnType<typeof readConfig>>['settings']) =>
            settings.find(s => s.key === 'videoWorkflow')!.choices!.map(c => c.value)
        const music1 = choices((await readConfig(music())).settings)
        expect(music1).toContain('h3-ref2video-prism-2pass')
        expect(music1).not.toContain('h3-ref2video-film-2pass')
        expect(music1).not.toContain('krea2-image')
        const film1 = choices((await readConfig(film())).settings)
        expect(film1).toContain('h3-ref2video-film-prism-2pass')
        expect(film1).not.toContain('h3-ref2video-2pass')
        write(join(root, 'films', 'own', 'config.json'), {videoWorkflow: 'h3-ref2video-film-beta'})
        expect(workflowsByKind().image).toEqual(expect.arrayContaining(['kroma-image', 'krea2-image']))
    })
    test("a film has the film's settings: no sheet workflow, no pinned first frame", async () => {
        const keys = (await readConfig(film())).settings.map(s => s.key)
        expect(keys).toContain('qaRetries')
        expect(keys).not.toContain('sequenceWorkflow')
        expect(keys).not.toContain('pinStartFrame')
    })
    test('continuity is set here too, with the choices of the kind', async () => {
        const choices = async (target: EditorTarget) => (await readConfig(target)).settings.find(s => s.key === 'continuity')!.choices!.map(c => c.value)
        expect(await choices(music())).toEqual(['never', 'auto', 'always'])
        expect(await choices(film())).toEqual(['never', 'auto', 'scene'])
        expect((await previewConfig(music(), {continuity: 'scene'})).problems[0]).toContain('continuity must be')
        expect((await previewConfig(music(), {continuity: 'auto'})).notes.join(' ')).not.toContain('does nothing')
        expect((await previewConfig(music(), {continuity: 'never'})).notes.join(' ')).toContain('does nothing')
    })
})

describe('what a change would do', () => {
    test('a value the loader refuses is said in its words, and nothing else is promised', async () => {
        expect((await previewConfig(music(), {contextFrames: 20})).problems).toEqual(['contextFrames must be 0 (off) or 5 + 17·k frames - 22 or 39 - got 20'])
        expect((await previewConfig(music(), {videoWorkflow: 'nope'})).problems).toEqual(['videoWorkflow: no workflow comfy/workflows/nope.ts'])
        expect((await previewConfig(music(), {singers: ['x']})).problems[0]).toContain('not a setting here')
    })
    test('the keys that change - a value the file has already is no change - and a rendered clip it makes stale', async () => {
        expect(await previewConfig(music(), {contextFrames: 22})).toMatchObject({
            problems: [],
            changed: [],
            stale: {clips: [], pictures: []},
            rendered: {clips: 1, pictures: 0},
        })
        // not part of what a clip is made from
        expect(await previewConfig(music(), {leakRetries: 1, finalFps: 48})).toMatchObject({changed: ['leakRetries', 'finalFps'], stale: {clips: []}})
        // the workflow and the size are
        expect((await previewConfig(music(), {videoWorkflow: 'h3-ref2video-prism-2pass'})).stale.clips).toEqual(['slot-001'])
        expect((await previewConfig(music(), {videoResolution: 1.2})).stale.clips).toEqual(['slot-001'])
        // back to the default - null - is a change too
        expect((await previewConfig(music(), {videoWorkflow: null})).stale.clips).toEqual(['slot-001'])
    })
    test('what is only said: retries that a fixed seed makes useless, and many retries - never lowered', async () => {
        expect((await previewConfig(music(), {seed: 7, qaRetries: 1})).notes.join(' ')).toContain('fixed seed')
        const many = await previewConfig(music(), {qaRetries: 5})
        expect(many.problems).toEqual([])
        expect(many.notes.join(' ')).toContain('qaRetries 5')
    })
})

describe('writing it', () => {
    test('text settings discard surrounding whitespace before validation and saving', async () => {
        const target = {id: 'pasted-settings', kind: 'music' as const, dir: join(root, 'projects', 'pasted-settings')}
        write(join(target.dir, 'config.json'), {})
        const change = {lipsyncDummy: '  A puppet with blue hair. \r\n', lipsyncDummy2: '\n A singer in a red coat. \t'}
        expect(await previewConfig(target, change)).toMatchObject({problems: [], changed: ['lipsyncDummy', 'lipsyncDummy2']})
        expect(await writeConfig(target, change)).toMatchObject({written: true})
        expect(configOf(target)).toEqual({lipsyncDummy: 'A puppet with blue hair.', lipsyncDummy2: 'A singer in a red coat.'})
        expect(await writeConfig(target, {lipsyncDummy: ' A puppet with blue hair.\n'})).toMatchObject({written: false, changed: []})
        expect(await writeConfig(target, {lipsyncDummy: ' A puppet.\nA red coat. \n'})).toMatchObject({
            written: false,
            problems: [expect.stringContaining('lipsyncDummy must be one line of text')],
        })
    })

    test('what is changed is written and the rest of config.json stays; null takes a key back out; nothing wrong is written', async () => {
        const target = {id: 'written', kind: 'music' as const, dir: join(root, 'projects', 'written')}
        write(join(target.dir, 'config.json'), {singers: ['elias'], seed: 5})
        expect(await writeConfig(target, {videoAspect: '9:16', seed: null})).toMatchObject({written: true, changed: ['videoAspect', 'seed']})
        expect(configOf(target)).toEqual({singers: ['elias'], videoAspect: '9:16'})
        const before = readFileSync(join(target.dir, 'config.json'), 'utf8')
        expect(await writeConfig(target, {videoAspect: 'wide'})).toMatchObject({
            written: false,
            problems: [expect.stringContaining('videoAspect must be an aspect ratio')],
        })
        expect(await writeConfig(target, {videoAspect: '9:16'})).toMatchObject({written: false, changed: []})
        expect(readFileSync(join(target.dir, 'config.json'), 'utf8')).toBe(before)
        expect(existsSync(join(target.dir, 'config.json.tmp'))).toBe(false)
    })
    test('a project without a config.json gets one; while a run holds the project nothing is written', async () => {
        const target = {id: 'fresh', kind: 'film' as const, dir: join(root, 'films', 'fresh')}
        mkdirSync(target.dir, {recursive: true})
        expect((await writeConfig(target, {qaRetries: 1})).written).toBe(true)
        expect(configOf(target)).toEqual({qaRetries: 1})
        // a run of another process holds it (the parent of this one is alive)
        writeFileSync(join(target.dir, '.lock'), String(process.ppid))
        await expect(writeConfig(target, {qaRetries: 2})).rejects.toThrow('another run')
        expect(configOf(target)).toEqual({qaRetries: 1})
        rmSync(join(target.dir, '.lock'))
    })
    test("the model and the thinking per step share config.json's llm object; default or null takes one out (#1258)", async () => {
        const target = {id: 'thinking', kind: 'music' as const, dir: join(root, 'projects', 'thinking')}
        write(join(target.dir, 'config.json'), {singers: ['elias'], llm: {model: 'm1'}})
        const by = async (key: string) => (await readConfig(target)).settings.find(s => s.key === key)!
        expect(await by('llm.thinking.shotMoments')).toMatchObject({value: 'default', default: 'default', own: false, control: 'select'})
        expect(await writeConfig(target, {'llm.thinking.shotMoments': 'off'})).toMatchObject({written: true})
        expect(configOf(target)).toEqual({singers: ['elias'], llm: {model: 'm1', thinking: {shotMoments: 'off'}}})
        expect(await by('llm.thinking.shotMoments')).toMatchObject({value: 'off', own: true})
        expect(await by('llm.model')).toMatchObject({value: 'm1', own: true})
        expect(await writeConfig(target, {'llm.model': null})).toMatchObject({written: true})
        expect(configOf(target)).toEqual({singers: ['elias'], llm: {thinking: {shotMoments: 'off'}}})
        expect(await writeConfig(target, {'llm.thinking.shotMoments': 'default'})).toMatchObject({written: true})
        expect(configOf(target)).toEqual({singers: ['elias']})
        expect(await writeConfig(target, {'llm.thinking.shotMoments': 'loud'})).toMatchObject({
            written: false,
            problems: [expect.stringContaining('llm.thinking.shotMoments must be one of')],
        })
    })
    test('the finish: on or off, and each field on its own - folded into the one object of config.json (#809)', async () => {
        const target = {id: 'finished', kind: 'music' as const, dir: join(root, 'projects', 'finished')}
        write(join(target.dir, 'config.json'), {singers: ['elias']})
        const by = async (key: string) => (await readConfig(target)).settings.find(s => s.key === key)!
        expect(await by('finish')).toMatchObject({value: false, default: false, own: false, group: 'Finish'})
        expect(await by('finish.grain')).toMatchObject({value: 0, default: 0, own: false, needs: 'finish', step: 0.5})
        // a field set turns the finish on; its other fields are the mild one's
        expect(await writeConfig(target, {'finish.grain': 3})).toMatchObject({written: true, changed: ['finish.grain']})
        expect(configOf(target)).toEqual({singers: ['elias'], finish: {grain: 3}})
        expect(await by('finish')).toMatchObject({value: true, own: true})
        expect(await by('finish.grain')).toMatchObject({value: 3, own: true})
        expect(await by('finish.sharpen')).toMatchObject({value: 0.4, own: false})
        // another field joins it; one back at its default leaves the object - an empty one is the plain "on"
        await writeConfig(target, {'finish.colorMatch': 0.5, 'finish.colorReference': 'slot-014'})
        expect(configOf(target).finish).toEqual({grain: 3, colorMatch: 0.5, colorReference: 'slot-014'})
        await writeConfig(target, {'finish.grain': null, 'finish.colorMatch': 0, 'finish.colorReference': null})
        expect(configOf(target).finish).toBe(true)
        // a value out of range is refused in the loader's words, and nothing written
        expect(await writeConfig(target, {'finish.sharpen': 2})).toMatchObject({
            written: false,
            problems: [expect.stringContaining('sharpen must be between 0 and 1')],
        })
        // off: no finish at all, the default
        expect(await writeConfig(target, {finish: null})).toMatchObject({written: true, changed: ['finish']})
        expect(configOf(target)).toEqual({singers: ['elias']})
        // a custom finish written by hand is read field by field, and a whole object is still taken as it is
        write(join(target.dir, 'config.json'), {finish: {sharpen: 0.2}})
        expect(await by('finish.sharpen')).toMatchObject({value: 0.2, own: true})
        await writeConfig(target, {finish: {grain: 2}})
        expect(configOf(target)).toEqual({finish: {grain: 2}})
    })
})
