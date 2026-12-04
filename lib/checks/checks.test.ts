import {afterAll, describe, expect, test} from 'bun:test'
import {mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {findProblems, frameStats, isHard, scoreOf, type FrameStats} from '../clip-qa.ts'
import type {Project} from '../project.ts'
import {auditFindings, askBeat} from './ask-plan.ts'
import {performerMoments} from './performer.ts'
import {planFindings} from './plan.ts'
import {allPlanFindings} from './run.ts'
import {checkMarks, planStamp, readChecks, writeChecks} from './store.ts'

// #1272: what the code finds in a plan and a render, what the model is asked, and what is kept of it.
const dir = mkdtempSync(join(tmpdir(), 'checks-'))
afterAll(() => rmSync(dir, {recursive: true, force: true}))

const cast = {
    characters: [
        {id: 'mara', name: 'Mara'},
        {id: 'ben', name: 'Ben'},
    ],
    locations: [],
} as unknown as Project['cast']
const request = (id: string, extra: object = {}, place = 'kitchen') => ({
    id,
    beatId: 'beat-01',
    shots: [{label: 'a', at: 0, framing: '', camera: '', subjects: []}],
    assets: {pictures: [{kind: 'location', id: place}]},
    ...extra,
})

describe('the plan, by code', () => {
    test('somebody acting who is not in the shot, a crowded size, an empty and a repeated shot', () => {
        const shot = {action: '{Mara} waves at {Ben}', size: 'close', characters: ['mara']}
        const data = {
            cast,
            shotMoments: {
                'beat-01': {tokens: true, shots: [shot, shot, {action: '', characters: []}, {action: 'x', size: 'extreme', characters: ['mara', 'ben']}]},
            },
        } as unknown as Project
        const found = planFindings(
            ['slot-001', 'slot-002', 'slot-003', 'slot-004'].map(id => request(id)),
            data,
        )
        expect(found.map(f => `${f.clip} ${f.kind}`)).toEqual(['slot-001 unseen', 'slot-002 repeat', 'slot-002 unseen', 'slot-003 empty', 'slot-004 crowded'])
        expect(found[0]!.text).toBe('Shot 1: Ben acts in its text and is not in the shot')
    })
    test('a continuation: another place, and an end nobody said', () => {
        const data = {
            cast,
            shotMoments: {
                'beat-01': {
                    tokens: true,
                    shots: [
                        {action: 'a', characters: ['mara']},
                        {action: 'b', characters: ['mara']},
                    ],
                },
            },
        } as unknown as Project
        const found = planFindings([request('slot-001'), request('slot-002', {startsFrom: 'slot-001'}, 'garden')], data)
        expect(found.map(f => `${f.clip} ${f.kind}`)).toEqual(['slot-002 place-change', 'slot-001 end-unsaid'])
    })
})

describe('what only reading tells', () => {
    test('the model answers in fields, the code counts and decides', async () => {
        const answers = await askBeat({shots: [{action: 'x'}]}, async () => ({
            shots: [{shot: 1, actions: 5, walkWithoutDirection: false, readableText: true, changesClothes: false}],
        }))
        expect(auditFindings('beat-01', answers, () => 'slot-001').map(f => f.kind)).toEqual(['actions', 'text'])
        expect(auditFindings('beat-01', [{...answers[0]!, actions: 3, readableText: false}], () => 'slot-001')).toEqual([])
    })
    test('an answer counts only for exactly the shots it was given about', () => {
        const plan = {shots: [{action: 'x'}]}
        const record = {
            ...readChecks(dir),
            asked: {
                'beat-01': {plan: planStamp(plan), shots: [{shot: 1, actions: 9, walkWithoutDirection: false, readableText: false, changesClothes: false}]},
            },
        }
        const data = {shotMoments: {'beat-01': plan}} as unknown as Project
        expect(allPlanFindings({requests: [request('slot-001')] as never, data}, record).map(f => f.kind)).toEqual(['actions'])
        const changed = {shotMoments: {'beat-01': {shots: [{action: 'y'}]}}} as unknown as Project
        expect(allPlanFindings({requests: [request('slot-001')] as never, data: changed}, record)).toEqual([])
    })
})

describe('a rendered clip', () => {
    const frames = (n: number, s: Partial<FrameStats>) => Array.from({length: n}, () => ({mean: 90, peak: 200, diff: 5, sharp: 10, ...s}))
    test('a long smear and an almost still clip are marked, never rendered again', () => {
        const smear = findProblems([...frames(72, {}), ...frames(30, {sharp: 2}), ...frames(24, {})], 24)
        expect(smear.map(f => f.kind)).toEqual(['smear'])
        const still = findProblems(frames(96, {diff: 0.28}), 24)
        expect(still.map(f => f.kind)).toEqual(['still'])
        expect([...smear, ...still].some(isHard)).toBe(false)
        expect(scoreOf([...smear, ...still])).toBe(0)
    })
    test('the detail of a frame is measured', () => {
        const flat = new Uint8Array(160 * 90).fill(100)
        const busy = Uint8Array.from(flat, (_, i) => (i % 2 ? 200 : 20))
        expect(frameStats(flat).sharp).toBe(0)
        expect(frameStats(busy).sharp!).toBeGreaterThan(100)
    })
    test('of two takes with a wrong face the closer one scores better', () => {
        expect(scoreOf([{kind: 'face', at: 0, seconds: 0.7}])).toBeLessThan(scoreOf([{kind: 'face', at: 0, seconds: 0.9}]))
    })
    test('faces are looked at in shots with one character, mouths while one singer on screen sings', () => {
        const picture = {kind: 'character', subject: '<Subject 1>', name: 'Mara', file: 'a.png', id: 'mara', label: '', description: ''}
        const clip = {
            duration: 8,
            shots: [
                {at: 0, subjects: ['<Subject 1>']},
                {at: 4, subjects: ['<Subject 1>', '<Subject 2>']},
            ],
            vocals: [
                {at: 1, end: 3.5, text: 'la', line: 1, singers: [{id: 'mara', subject: '<Subject 1>', speaker: ''}]},
                {at: 5, end: 5.4, text: 'la', line: 2, singers: [{id: 'mara', subject: '<Subject 1>', speaker: ''}]},
            ],
            assets: {pictures: [picture, {...picture, subject: '<Subject 2>', id: 'ben'}]},
        } as never
        const found = performerMoments(clip)
        expect(found.faces.map(f => f.shot)).toEqual([1])
        expect(found.lines).toHaveLength(1)
    })
    test('a mark counts only for the file it was found in', () => {
        mkdirSync(join(dir, 'videos'), {recursive: true})
        const video = join(dir, 'videos', 'slot-001.mp4')
        writeFileSync(video, 'x')
        utimesSync(video, 1000, 1000)
        writeChecks(dir, {...readChecks(dir), clips: {'slot-001': {video: 1_000_000, findings: [{kind: 'black', at: 0, seconds: 1}]}}})
        expect(checkMarks(dir, [])('slot-001').map(m => m.text)).toEqual(['The render has black 0.0-1.0 s'])
        utimesSync(video, 2000, 2000)
        expect(checkMarks(dir, [])('slot-001')).toEqual([])
    })
})
