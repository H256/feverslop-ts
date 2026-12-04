import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {type Delivery, DELIVERIES, deliveryOf} from '../shared/deliveries.ts'
import {writeJsonFile} from './json-file.ts'
import {askJson, type AskOptions} from './llm.ts'
import type {BeatShots, Character, ShotPlan} from './project.ts'
import {readTokens} from './refs.ts'
import {mergeShot, remaining, type ShotSpot} from './shot-merge.ts'

// The rules of a delivery (#1277) applied to the planned shots, after planning: the code decides which shots lose their face, which
// cameras they get and which short shots are joined; the language model only writes what such a shot shows. The planner's plan in
// project.json stays as it is - switching the delivery re-plans nothing but those shots. What comes of it is kept in delivery.json.

export const DELIVERY_FILE = 'delivery.json'

export type DeliveryRecord = {
    /** the delivery the planner chose for "auto", and why */
    chosen?: {id: string; reason: string}
    /** what the rules made of the plan, and what they made it from */
    applied?: {key: string; plans: Record<string, BeatShots>}
    /** the text of each insert, by what it was written for - asked once */
    inserts: Record<string, {action: string; framing: string}>
}

export function readDelivery(dir: string): DeliveryRecord {
    const file = join(dir, DELIVERY_FILE)
    try {
        return existsSync(file) ? {inserts: {}, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<DeliveryRecord>)} : {inserts: {}}
    } catch {
        return {inserts: {}}
    }
}
export const writeDelivery = (dir: string, record: DeliveryRecord) => writeJsonFile(join(dir, DELIVERY_FILE), record)

const hash = (value: unknown) => Bun.hash(JSON.stringify(value)).toString(16)

/** The delivery of a config value: '' none, 'auto' the one the planner chose, else its id. */
export const chosenDelivery = (setting: string, record: DeliveryRecord): Delivery | undefined =>
    deliveryOf(setting === 'auto' ? (record.chosen?.id ?? '') : setting)

export const appliedKey = (delivery: Delivery, plans: Record<string, BeatShots>) => hash([delivery, plans])

/** The plans as the delivery made them, when they still are of this plan - else the planner's own. */
export function deliveredPlans(dir: string, setting: string, plans: Record<string, BeatShots>): Record<string, BeatShots> {
    const record = readDelivery(dir)
    const delivery = chosenDelivery(setting, record)
    return delivery && record.applied?.key === appliedKey(delivery, plans) ? record.applied.plans : plans
}

const sings = (shot: ShotPlan) => Object.values(shot.people ?? {}).some(p => p.singing)
export const faceless = (shot: ShotPlan) => !shot.characters?.length || (!!shot.characters.length && shot.characters.every(id => shot.people?.[id]?.faceHidden))

/** The numbers a delivery is measured by. */
export function measure(plans: Record<string, BeatShots>) {
    const shots = Object.values(plans).flatMap(p => p.shots)
    const sung = shots.filter(sings)
    return {
        shots: shots.length,
        faceless: shots.filter(faceless).length,
        sungWithSinger: sung.length,
        cameras: new Set(shots.map(s => s.camera ?? '')).size,
    }
}

/** `n` of the items, spread evenly over them. */
const spread = <T>(items: T[], n: number): T[] =>
    n <= 0 ? [] : n >= items.length ? items : Array.from({length: n}, (_, i) => items[Math.floor(((i + 0.5) * items.length) / n)]!)

export type Chosen = {beat: string; index: number}
/** Where the shots of a beat are (numbered as planned, lib/shot-merge.ts) and how long each is, in seconds. */
export type BeatSpots = {spots: ShotSpot[]; seconds: number[]}

/**
 * The rules that need no model: the short shots joined, the shots that are to lose their face chosen, the cameras set. `chosen`:
 * the shots whose text has to be written. `order`: the beats in the order of the video.
 */
export function applyRules(
    delivery: Delivery,
    order: string[],
    plans: Record<string, BeatShots>,
    beatSpots: Record<string, BeatSpots> = {},
    // a shot the director edited (Direction): the rules leave its text and camera as they are
    mine: (beat: string, shot: ShotPlan) => boolean = () => false,
) {
    const next: Record<string, BeatShots> = structuredClone(plans)
    const beats = order.filter(id => next[id])
    if (delivery.minShot > 0)
        for (const id of beats) {
            const plan = next[id]!
            const at = beatSpots[id]
            if (!at || remaining(plan, at.spots.length).length !== plan.shots.length) continue
            for (;;) {
                const numbers = remaining(plan, at.spots.length)
                // a shot's length with those joined into it
                const length = (i: number) => at.seconds.slice(numbers[i]! - 1, (numbers[i + 1] ?? at.spots.length + 1) - 1).reduce((a, b) => a + b, 0)
                const short = numbers.findIndex((n, i) => i > 0 && length(i) < delivery.minShot && !at.spots[n - 1]!.opens && !at.spots[n - 1]!.fixed)
                if (short < 0) break
                mergeShot(plan, numbers[short]!, at.spots.length)
            }
        }
    const all = beats.flatMap(beat => next[beat]!.shots.map((shot, index) => ({beat, index, shot})))
    const free = (s: (typeof all)[number]) => !mine(s.beat, s.shot)
    const sung = all.filter(s => sings(s.shot) && !faceless(s.shot))
    // too many shots with a singer on screen: the others are heard off screen
    const lose = spread(sung.filter(free), sung.length - Math.round(delivery.singer * sung.length))
    const missing = Math.round(delivery.inserts * all.length) - all.filter(s => faceless(s.shot)).length - lose.length
    // not the shot a beat opens on: it says where we are and who is there
    const more = spread(
        all.filter(s => free(s) && !sings(s.shot) && !faceless(s.shot) && s.index > 0),
        missing,
    )
    const chosen: Chosen[] = [...lose, ...more].map(({beat, index}) => ({beat, index}))
    if (delivery.cameras.length) {
        let turn = 0
        for (const {beat, shot} of all) if (!shot.hold && !mine(beat, shot)) shot.camera = delivery.cameras[turn++ % delivery.cameras.length]
    }
    return {plans: next, chosen}
}

export function insertPrompt(asked: {staging?: string; shots: {action: string}[]}, delivery: Delivery): AskOptions {
    return {
        label: 'inserts',
        input: `Each of these shots of a ${delivery.name.toLowerCase()} is to show no face and nobody to be recognised. For each, write what the picture shows instead at that moment: a detail of the place, a thing that matters in it, hands at work, a shadow - fitting what the shot was about, inside the place as laid out, one movement.
"action": one sentence, no person's name and nobody's face. "framing": the shot size and angle.
Answer only with JSON: {"shots": [{"action": "...", "framing": "..."}]} - exactly ${asked.shots.length}, in order.
---
${JSON.stringify(asked)}`,
        instructions: 'You are a director who writes insert shots. Answer only with JSON.',
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['shots'],
            properties: {
                shots: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['action', 'framing'],
                        properties: {action: {type: 'string'}, framing: {type: 'string'}},
                    },
                },
            },
        },
    }
}

type Ask = (options: AskOptions) => Promise<{shots?: {action?: string; framing?: string}[]}>

/**
 * The delivery applied to a plan, the inserts written - one call per beat that needs new ones, the others kept. A text the model
 * does not give, or one that names a character, leaves its shot as planned. Returns the plans and what was changed.
 */
export async function applyDelivery(
    o: {
        delivery: Delivery
        order: string[]
        plans: Record<string, BeatShots>
        spots?: Record<string, BeatSpots>
        characters: Character[]
        record: DeliveryRecord
        mine?: (beat: string, shot: ShotPlan) => boolean
    },
    ask: Ask = askJson,
    said: (line: string) => void = () => {},
) {
    const {plans, chosen} = applyRules(o.delivery, o.order, o.plans, o.spots, o.mine)
    const keyOf = (c: Chosen) => hash([o.delivery.id, plans[c.beat]!.shots[c.index]!.action, plans[c.beat]!.staging])
    const beats = [...new Set(chosen.map(c => c.beat))]
    for (const beat of beats) {
        const wanted = chosen.filter(c => c.beat === beat && !o.record.inserts[keyOf(c)])
        if (!wanted.length) continue
        const answer = await ask(
            insertPrompt({staging: plans[beat]!.staging, shots: wanted.map(c => ({action: plans[beat]!.shots[c.index]!.action}))}, o.delivery),
        )
        wanted.forEach((c, i) => {
            const text = answer.shots?.[i]
            const action = text?.action?.trim()
            if (!action || readTokens(action, o.characters).ids.length || readTokens(action, o.characters).unknown.length)
                return said(`${beat}, shot ${c.index + 1}: no usable insert - it stays as planned`)
            o.record.inserts[keyOf(c)] = {action, framing: text!.framing?.trim() || 'close-up'}
        })
    }
    let written = 0
    for (const c of chosen) {
        const text = o.record.inserts[keyOf(c)]
        if (!text) continue
        const {people: _people, rest: _rest, hands: _hands, ...kept} = plans[c.beat]!.shots[c.index]!
        plans[c.beat]!.shots[c.index] = {...kept, action: text.action, framing: text.framing, size: 'close', characters: []}
        written++
    }
    o.record.applied = {key: appliedKey(o.delivery, o.plans), plans}
    return {plans, chosen: chosen.length, written}
}

export function proposePrompt(about: {summary: string; sections: string[]}): AskOptions {
    return {
        label: 'delivery',
        input: `Which way of telling fits this song's video best? The choices:
${DELIVERIES.map(d => `- ${d.id}: ${d.about}`).join('\n')}
Answer only with JSON: {"id": "<one of the ids>", "reason": "one sentence"}.
---
story: ${about.summary}
sections of the song: ${about.sections.join(', ')}`,
        instructions: 'You are a director who chooses how a video tells its story. Answer only with JSON.',
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'reason'],
            properties: {id: {type: 'string', enum: DELIVERIES.map(d => d.id)}, reason: {type: 'string'}},
        },
    }
}

/** The planner's proposal for "auto" - checked: only a delivery there is. */
export async function proposeDelivery(
    about: {summary: string; sections: string[]},
    ask: (options: AskOptions) => Promise<{id?: string; reason?: string}> = askJson,
) {
    const answer = await ask(proposePrompt(about))
    if (!answer.id || !deliveryOf(answer.id)) throw new Error(`the language model proposed no delivery there is: ${JSON.stringify(answer.id)}`)
    return {id: answer.id, reason: String(answer.reason ?? '').trim()}
}
