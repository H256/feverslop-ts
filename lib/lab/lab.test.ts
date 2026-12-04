import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {labJob} from '../editor/lab-run.ts'
import {labClip} from './clip.ts'
import {beatsOf, labInput, PRESETS} from './input.ts'
import {compareSheet} from './sheet.ts'

// #1276: a clip by hand. Nothing is rendered here.
const dir = mkdtempSync(join(tmpdir(), 'lab-'))
afterAll(() => rmSync(dir, {recursive: true, force: true}))

describe('the input', () => {
    test('every preset renders as it is', () => {
        for (const preset of Object.keys(PRESETS)) {
            const {clip, pictures} = labClip(labInput({preset}))
            expect(clip.prompt).toContain('detailed_description:')
            expect(clip.prompt).not.toContain('{person}')
            expect(pictures.length).toBe(PRESETS[preset]!.input.person ? 2 : 1)
        }
    })
    test('what happens follows the seconds', () => {
        expect(beatsOf('0-2: a\n2 - 5 s: b', 5)).toEqual([
            {from: 0, to: 2, text: 'a'},
            {from: 2, to: 5, text: 'b'},
        ])
        expect(beatsOf('just this', 4)).toEqual([{from: 0, to: 4, text: 'just this'}])
        expect(() => beatsOf('0-2: a\n3-5: b', 5)).toThrow('follow each other')
        expect(() => beatsOf('0-2: a', 5)).toThrow('the clip has 5')
        expect(() => beatsOf('a\nb', 5)).toThrow('need their times')
    })
    test('what is given goes over the preset, and what cannot be rendered is said', () => {
        const input = labInput({preset: 'person', seconds: 8})
        expect(input.action).toContain(', then ')
        expect(() => labInput({action: 'x'})).toThrow('place is missing')
        expect(() => labInput({place: 'a hall', action: '{person} waves'})).toThrow('no person')
        expect(() => labInput({preset: 'nope'})).toThrow('no preset')
        expect(() => labInput({place: 'a hall', action: 'x', seconds: 60})).toThrow('seconds')
    })
})

describe('the prompt', () => {
    test("it is the film composer's: place and person as subjects, the line spoken, a start picture said", () => {
        const {clip} = labClip(labInput({preset: 'line'}))
        expect(clip.prompt).toContain('<Subject 1> is the place environment in <Picture 1>')
        expect(clip.prompt).toContain('<d>[English] I did not think you would come back.</d>')
        expect(labClip(labInput({preset: 'continuing', start: '/x.png'})).clip.prompt).toContain('begins on the frame')
    })
    test('the sheet shows every result with its settings, text as text', () => {
        const input = labInput({place: 'a <hall> & more', action: 'x'})
        const html = compareSheet({
            name: 'a',
            made: '',
            input,
            seed: 7,
            prompt: '<d>',
            results: [
                {workflow: 'w1', file: 'videos/w1.mp4'},
                {workflow: 'w2', error: '<boom>'},
            ],
        })
        expect(html).toContain('<video src="videos/w1.mp4"')
        expect(html).toContain('&lt;boom&gt;')
        expect(html).toContain('a &lt;hall&gt; &amp; more')
        expect(html).not.toContain('<d>')
    })
})

describe('the command', () => {
    const cwd = process.cwd()
    beforeAll(() => process.chdir(dir))
    afterAll(() => process.chdir(cwd))
    test('a dry run writes the prompt and the sheet, and nothing of a project', () => {
        const tool = join(import.meta.dir, '..', '..', 'tools', 'lab.ts')
        const run = Bun.spawnSync(
            ['bun', tool, '--preset=landscape', '--name=t1', '--seed=5', '--workflows=h3-ref2video-film,h3-ref2video-film-2pass', '--dry-run'],
            {cwd: dir},
        )
        expect(run.exitCode).toBe(0)
        expect(readFileSync(join(dir, 'labs/t1/compare.html'), 'utf8')).toContain('h3-ref2video-film-2pass')
        expect(JSON.parse(readFileSync(join(dir, 'labs/t1/lab.json'), 'utf8')).seed).toBe(5)
    })
    test('the page may ask only for known workflows and servers', () => {
        const asked = {input: {preset: 'x'}, workflows: ['h3-ref2video-film']}
        expect(() => labJob({...asked, input: {place: 'p', action: 'a'}, workflows: ['krea2-image']}, [])).toThrow('workflow')
        expect(() => labJob({...asked, input: {place: 'p', action: 'a'}, servers: ['nope']}, [])).toThrow('server')
        const job = labJob({...asked, input: {place: 'p', action: 'a'}}, [])
        expect(job.args[2]).toBe('--workflows=h3-ref2video-film')
        rmSync(job.folder, {recursive: true, force: true})
    })
})
