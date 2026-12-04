import type {ClipRequest} from '../compose.ts'
import type {BeatShots, Character, Project, ShotPlan} from '../project.ts'
import {readTokens} from '../refs.ts'
import {asBeatShots, SHOT_ROOM} from '../shot-plan.ts'

// The planned shots checked by code (#1272): only what the plan's own fields, ids and {Name} tokens say - never the words of a
// text. What needs reading a text (how many actions, a walk without a direction, a sign in the picture) is asked of the language
// model in lib/checks/ask-plan.ts. A finding is a yellow mark with its reason: a warning, not a ban.

export type PlanFinding = {
    clip: string
    beat: string
    /** the shot as the planner numbers it within its beat, from 1 */
    shot?: number
    kind: 'unseen' | 'empty' | 'repeat' | 'crowded' | 'end-unsaid' | 'place-change' | 'actions' | 'direction' | 'text' | 'clothes'
    text: string
}

/** The planned shots of every clip of a beat, in the order of the clips - as the clip panel counts them. */
export function clipShots<T extends Pick<ClipRequest, 'id' | 'beatId' | 'shots'>>(requests: T[], shotMoments: Project['shotMoments']) {
    const done = new Map<string, number>()
    return requests.map(clip => {
        const stored = shotMoments?.[clip.beatId]
        const plan: BeatShots | undefined = stored && asBeatShots(stored)
        const offset = done.get(clip.beatId) ?? 0
        done.set(clip.beatId, offset + clip.shots.length)
        return {
            clip,
            plan,
            shots: clip.shots.flatMap((_, n): {number: number; shot: ShotPlan}[] => {
                const shot = plan?.shots[offset + n]
                return shot ? [{number: offset + n + 1, shot}] : []
            }),
        }
    })
}

type Request = Pick<ClipRequest, 'id' | 'beatId' | 'shots' | 'startsFrom'> & {assets: {pictures: {kind: string; id: string}[]}}

export function planFindings(requests: Request[], data: Pick<Project, 'shotMoments' | 'cast'>): PlanFinding[] {
    const characters: Character[] = data.cast?.characters ?? []
    const names = (ids: string[]) => ids.map(id => characters.find(c => c.id === id)?.name ?? id).join(', ')
    const clips = clipShots(requests, data.shotMoments)
    const found: PlanFinding[] = []
    const seen = new Map<string, number>()
    clips.forEach(({clip, plan, shots}) => {
        const add = (kind: PlanFinding['kind'], text: string, shot?: number) =>
            found.push({clip: clip.id, beat: clip.beatId, kind, text, ...(shot ? {shot} : {})})
        for (const {number, shot} of shots) {
            if (!shot.action?.trim()) add('empty', `Shot ${number} has no action`, number)
            else {
                const key = `${clip.beatId}|${JSON.stringify([shot.action, shot.size, shot.characters, shot.people])}`
                const first = seen.get(key)
                if (first !== undefined && first !== number)
                    add('repeat', `Shot ${number} is the same as shot ${first}: the clip model renders it twice`, number)
                else seen.set(key, number)
            }
            const shown = shot.characters ?? Object.keys(shot.people ?? {})
            // only a plan with tokens says who a text is about
            if (plan?.tokens) {
                const written = readTokens(
                    [shot.action, shot.rest, ...Object.values(shot.people ?? {}).flatMap(p => [p.state, p.frame, p.motion])].filter(Boolean).join(' '),
                    characters,
                ).ids.filter(id => !shown.includes(id))
                if (written.length)
                    add(
                        'unseen',
                        `Shot ${number}: ${names(written)} act${written.length > 1 ? '' : 's'} in its text and ${written.length > 1 ? 'are' : 'is'} not in the shot`,
                        number,
                    )
            }
            const room = shot.size ? SHOT_ROOM[shot.size] : undefined
            if (room !== undefined && shown.length > room)
                add('crowded', `Shot ${number}: ${shown.length} people in a ${shot.size} shot, which holds ${room}`, number)
        }
    })
    for (const [index, {clip}] of clips.entries()) {
        if (!clip.startsFrom) continue
        const before = clips.find(c => c.clip.id === clip.startsFrom)
        if (!before) continue
        const place = (request: Request) => request.assets.pictures.find(p => p.kind === 'location')?.id
        const here = place(requests[index]!)
        const there = place(requests[clips.indexOf(before)]!)
        if (here && there && here !== there)
            found.push({
                clip: clip.id,
                beat: clip.beatId,
                kind: 'place-change',
                text: `Goes on from ${clip.startsFrom} but is in another place (${there} → ${here})`,
            })
        const last = before.shots.at(-1)
        const open = last ? (last.shot.characters ?? []).filter(id => !(last.shot.people?.[id]?.state || last.shot.people?.[id]?.motion)) : []
        if (last && open.length)
            found.push({
                clip: before.clip.id,
                beat: before.clip.beatId,
                shot: last.number,
                kind: 'end-unsaid',
                text: `${clip.id} goes on from this clip, and its last shot does not say where ${names(open)} ${open.length > 1 ? 'end' : 'ends'}`,
            })
    }
    return found
}
