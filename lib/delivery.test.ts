import {afterAll, describe, expect, test} from 'bun:test'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DELIVERIES, deliveryOf} from '../shared/deliveries.ts'
import {LOOKS} from '../shared/looks.ts'
import {applyDelivery, applyRules, deliveredPlans, measure, proposeDelivery, readDelivery, writeDelivery} from './delivery.ts'
import {initOptions} from './init-options.ts'
import {allLooks, lookStyle, markTested, saveOwnLook} from './looks.ts'
import type {BeatShots, ShotPlan} from './project.ts'
import {characterLookPrompt} from './prompts.ts'

// #1277: delivery rules applied by code to the planned shots, and looks chosen apart from them.
const dir = mkdtempSync(join(tmpdir(), 'delivery-'))
const before = process.env.FEVERSLOP_LIBRARY
process.env.FEVERSLOP_LIBRARY = join(dir, 'library')
afterAll(() => {
    if (before === undefined) delete process.env.FEVERSLOP_LIBRARY
    else process.env.FEVERSLOP_LIBRARY = before
    rmSync(dir, {recursive: true, force: true})
})

const shot = (action: string, sings = false): ShotPlan => ({
    action,
    camera: 'planner camera',
    size: 'medium',
    characters: ['mara'],
    people: {mara: {state: 'x', ...(sings ? {singing: true} : {})}},
})
const plans: Record<string, BeatShots> = {
    b1: {shots: [shot('a', true), shot('b', true), shot('c', true), shot('d', true), shot('e')]},
    b2: {shots: [shot('f'), shot('g'), shot('h'), shot('i'), shot('j')]},
}
const cinema = deliveryOf('cinema')!

describe('the rules', () => {
    test("the share without a face, the singer share and the cameras are the code's; the planner's plan stays", () => {
        const half = {...cinema, inserts: 0.5, singer: 0.5}
        const result = applyRules(half, ['b1', 'b2'], plans)
        expect(result.chosen).toHaveLength(5)
        // two of the four sung shots, three of the others - never the shot a beat opens on
        expect(result.chosen.filter(c => c.beat === 'b1' && c.index < 4)).toHaveLength(2)
        expect(result.chosen.some(c => c.beat === 'b2' && c.index === 0)).toBe(false)
        expect(new Set(result.plans.b1!.shots.map(s => s.camera))).toEqual(new Set(half.cameras))
        expect(plans.b1!.shots[0]!.camera).toBe('planner camera')
    })
    test("an edited shot stays the director's", () => {
        const result = applyRules({...cinema, inserts: 1, singer: 0}, ['b1'], plans, {}, (_, s) => s.action === 'b')
        expect(result.chosen.map(c => c.index)).not.toContain(1)
        expect(result.plans.b1!.shots[1]!.camera).toBe('planner camera')
    })
    test('a short shot is joined with the one before it in its clip', () => {
        const spots = {
            b2: {
                spots: [
                    {clip: 0, opens: true, fixed: false},
                    {clip: 0, opens: false, fixed: false},
                    {clip: 0, opens: false, fixed: false},
                    {clip: 1, opens: true, fixed: false},
                    {clip: 1, opens: false, fixed: true},
                ],
                seconds: [4, 1, 4, 1, 1],
            },
        }
        const result = applyRules({...cinema, minShot: 3, inserts: 0}, ['b2'], plans, spots)
        expect(result.plans.b2!.merged).toEqual([2])
        expect(result.plans.b2!.shots).toHaveLength(4)
    })
    test('every delivery measured on a plan changes what it says', () => {
        for (const delivery of DELIVERIES) {
            const result = applyRules(delivery, ['b1', 'b2'], plans)
            expect(result.chosen.length).toBeGreaterThanOrEqual(Math.round(delivery.inserts * 10) - 1)
        }
    })
})

describe('the inserts', () => {
    test('written by the model once and kept; a text that names somebody leaves its shot, to be asked again', async () => {
        const record = {inserts: {}}
        const asked: number[] = []
        const ask = async (options: {input: string | unknown}) => {
            const n = (String(options.input).match(/"action":"[a-j]"/g) ?? []).length
            asked.push(n)
            return {
                shots: [
                    {action: 'rain on the glass', framing: 'close-up'},
                    {action: '{Mara} again', framing: 'x'},
                ].slice(0, n),
            }
        }
        const input = {
            delivery: {...cinema, inserts: 0.4, singer: 1},
            order: ['b2'],
            plans: {b2: plans.b2!},
            characters: [{id: 'mara', name: 'Mara', role: ''}],
            record,
        }
        const result = await applyDelivery(input, ask as never)
        expect([result.chosen, result.written, measure(result.plans).faceless]).toEqual([2, 1, 1])
        await applyDelivery(input, ask as never)
        await applyDelivery(input, ask as never)
        // two asked, then only the one that was missing - and nothing once both are there
        expect(asked).toEqual([2, 1])
    })
    test('what was applied counts only for the plan it was made from', async () => {
        const record = readDelivery(dir)
        await applyDelivery({delivery: {...cinema, inserts: 0, singer: 1}, order: ['b1'], plans: {b1: plans.b1!}, characters: [], record})
        writeDelivery(dir, record)
        expect(deliveredPlans(dir, 'cinema', {b1: plans.b1!}).b1!.shots[0]!.camera).toBe('planner camera')
        expect(deliveredPlans(dir, 'cinema', {b2: plans.b2!}).b2).toBe(plans.b2)
    })
    test('the planner may only propose a delivery there is', async () => {
        expect(await proposeDelivery({summary: '', sections: []}, async () => ({id: 'horror', reason: 'dark'}))).toEqual({id: 'horror', reason: 'dark'})
        await expect(proposeDelivery({summary: '', sections: []}, async () => ({id: 'opera'}))).rejects.toThrow('no delivery')
    })
})

describe('looks', () => {
    test('a style line with the free text on top; the rules go into the character prompt only with a look', () => {
        expect(
            lookStyle(
                LOOKS.find(l => l.id === 'noir'),
                'rain, Noir',
            ),
        ).toBe('noir, rain')
        const char = {name: 'a', role: 'b'}
        expect(characterLookPrompt('x', char, [], 'RULE').input).toContain('- RULE')
        expect(characterLookPrompt('x', char).input).not.toContain('RULE')
    })
    test('a saved look of your own is there for a new project, and a look can be noted as tested', async () => {
        const saved = await saveOwnLook(
            'My Rainy Look',
            'rain, neon',
            LOOKS.find(l => l.id === 'anime'),
        )
        expect(saved).toMatchObject({id: 'my-rainy-look', group: 'mine', people: LOOKS.find(l => l.id === 'anime')!.people})
        await markTested('my-rainy-look', 'h3-ref2video-prism-2pass')
        expect(allLooks(join(dir, 'library')).find(l => l.id === 'my-rainy-look')!.testedOn).toEqual(['h3-ref2video-prism-2pass'])
        const options = await initOptions(['new-one', '--idea=a song', '--look=my-rainy-look', '--delivery=auto'])
        expect(options!.seed.config).toMatchObject({look: 'my-rainy-look', delivery: 'auto'})
        await expect(initOptions(['new-two', '--idea=x', '--look=nope'])).rejects.toThrow('no look')
        await expect(saveOwnLook('Noir', 'x', undefined)).rejects.toThrow('shipped')
    })
})
