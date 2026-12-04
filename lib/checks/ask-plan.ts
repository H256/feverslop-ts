import {askJson, type AskOptions} from '../llm.ts'
import type {BeatShots} from '../project.ts'
import type {PlanFinding} from './plan.ts'

// What of a planned shot only reading its text tells (#1272), asked of the language model in fields of their own - the code
// counts and decides, no word of a text is matched. One call per beat.

export type ShotAnswer = {shot: number; actions: number; walkWithoutDirection: boolean; readableText: boolean; changesClothes: boolean}

export function auditPrompt(plan: BeatShots): AskOptions {
    const shots = plan.shots.map((s, i) => ({shot: i + 1, action: s.action, rest: s.rest, people: s.people}))
    return {
        input: `Below are the planned shots of one scene of a video, a shot being a few seconds long. For every shot answer:
- actions: how many separate things happen one after the other in it (a movement and what follows from it is one)
- walkWithoutDirection: true when someone walks or runs and the shot does not say which way or toward what
- readableText: true when the picture is meant to show readable writing - a sign, a screen, a letter, a title
- changesClothes: true when someone puts on, takes off or changes clothes, or wears something else than before
Answer only with JSON: {"shots": [{"shot": 1, "actions": 1, "walkWithoutDirection": false, "readableText": false, "changesClothes": false}]}
---
${JSON.stringify(shots)}`,
        instructions: 'You review a shot plan. Answer only with the JSON.',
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
                        required: ['shot', 'actions', 'walkWithoutDirection', 'readableText', 'changesClothes'],
                        properties: {
                            shot: {type: 'integer'},
                            actions: {type: 'integer'},
                            walkWithoutDirection: {type: 'boolean'},
                            readableText: {type: 'boolean'},
                            changesClothes: {type: 'boolean'},
                        },
                    },
                },
            },
        },
    }
}

/** The most things one shot of a few seconds shows. */
export const MAX_ACTIONS = 3

/** The findings of one beat's answers; `clipOf` says the clip a shot (from 1) is in. */
export function auditFindings(beat: string, answers: ShotAnswer[], clipOf: (shot: number) => string | undefined): PlanFinding[] {
    return answers.flatMap(a => {
        const clip = clipOf(a.shot)
        if (!clip) return []
        const finding = (kind: PlanFinding['kind'], text: string): PlanFinding => ({clip, beat, shot: a.shot, kind, text: `Shot ${a.shot}: ${text}`})
        return [
            ...(a.actions > MAX_ACTIONS ? [finding('actions', `${a.actions} actions in one shot - more than ${MAX_ACTIONS} do not fit`)] : []),
            ...(a.walkWithoutDirection ? [finding('direction', 'somebody walks without a direction')] : []),
            ...(a.readableText ? [finding('text', 'writing or a sign in the picture - the video model cannot write')] : []),
            ...(a.changesClothes ? [finding('clothes', 'a change of clothes - the reference pictures hold one outfit')] : []),
        ]
    })
}

export async function askBeat(plan: BeatShots, ask: (options: AskOptions) => Promise<{shots?: ShotAnswer[]}> = askJson): Promise<ShotAnswer[]> {
    const answer = await ask(auditPrompt(plan))
    return Array.isArray(answer.shots) ? answer.shots.filter(s => Number.isInteger(s?.shot)) : []
}
