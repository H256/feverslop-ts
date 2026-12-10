import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {checkClip, type Finding} from '../clip-qa.ts'
import {videoStamp} from '../clip-checks.ts'
import type {ClipRequest} from '../compose.ts'
import {applyDirectionOverlay} from '../direction/service.ts'
import type {Project} from '../project.ts'
import {readClipRequests} from '../render-state.ts'
import {asBeatShots} from '../shot-plan.ts'
import {askBeat, auditFindings} from './ask-plan.ts'
import {performerFaults} from './performer.ts'
import {clipShots, planFindings, type PlanFinding} from './plan.ts'
import {type ChecksRecord, clipFindings, planStamp} from './store.ts'

// One check of a music video, plan and renders (#1272), for `bun run check` and the workspace's marks.

export type CheckedProject = {dir: string; requests: ClipRequest[]; data: Project}

export async function readCheckedProject(id: string, dir: string): Promise<CheckedProject> {
    const requests = await readClipRequests<ClipRequest>(dir)
    const file = join(dir, 'project.json')
    const data = applyDirectionOverlay({id, dir, kind: 'music'}, existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Project) : ({} as Project), {
        allowPending: true,
    })
    return {dir, requests, data}
}

/** The findings of the plan: those the code sees, and the answers of the language model that still fit the shots they were about. */
export function allPlanFindings({requests, data}: Omit<CheckedProject, 'dir'>, record: ChecksRecord): PlanFinding[] {
    const shots = clipShots(requests, data.shotMoments)
    const asked = Object.entries(record.asked).flatMap(([beat, answer]) => {
        const plan = data.shotMoments?.[beat]
        if (!plan || planStamp(plan) !== answer.plan) return []
        return auditFindings(beat, answer.shots, number => shots.find(c => c.clip.beatId === beat && c.shots.some(s => s.number === number))?.clip.id)
    })
    return [...planFindings(requests, data), ...asked]
}

/** Asks the language model about every planned beat it was not asked about as it is now. */
export async function askPlan(
    project: CheckedProject,
    record: ChecksRecord,
    beats: Set<string>,
    said: (beat: string) => void,
    ask?: Parameters<typeof askBeat>[1],
) {
    for (const [beat, stored] of Object.entries(project.data.shotMoments ?? {})) {
        if (!beats.has(beat) || record.asked[beat]?.plan === planStamp(stored)) continue
        said(beat)
        record.asked[beat] = {plan: planStamp(stored), shots: await askBeat(asBeatShots(stored), ask)}
    }
}

/** Measures the rendered clips - about a second each - and with `vision` has the performer looked at. */
export async function checkClips(
    project: CheckedProject,
    record: ChecksRecord,
    clips: ClipRequest[],
    options: {vision?: boolean; said?: (clip: string, findings: Finding[]) => void; failed?: (clip: string, error: Error) => void} = {},
) {
    for (const clip of clips) {
        const video = join(project.dir, 'videos', `${clip.id}.mp4`)
        const stamp = videoStamp(project.dir, clip.id)
        if (stamp === undefined) continue
        // what the vision model saw before is not lost by measuring again
        const before = clipFindings(project.dir, clip.id, record).filter(
            f => f.kind === 'content' || f.kind === 'face' || f.kind === 'ghost' || f.kind === 'silent',
        )
        const seen = record.clips[clip.id]?.video === stamp && record.clips[clip.id]?.vision
        try {
            const cuts = clip.shots.map(s => s.at).filter(at => at > 0)
            const findings: Finding[] = await checkClip(video, cuts, clip.frames)
            const looked = options.vision ? await performerFaults(video, project.dir, clip) : []
            findings.push(...(options.vision ? [...before.filter(f => f.kind === 'content'), ...looked] : before))
            record.clips[clip.id] = {video: stamp, findings, ...(options.vision || seen ? {vision: true} : {})}
            options.said?.(clip.id, findings)
        } catch (e) {
            options.failed?.(clip.id, e as Error)
        }
    }
}
