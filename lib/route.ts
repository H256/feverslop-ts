import {MUSIC_ROUTE_SONG_STEPS, PLAN_STAGE_STEPS} from '../shared/plan-steps.ts'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {
    type MainAction,
    type MakeOptions,
    type Route,
    ROUTE,
    type RouteStage,
    DEFAULT_STOPS,
    type StageView,
    type Stop,
    STOPS,
    type TrialStatus,
} from '../shared/route.ts'
import {loadProjectConfig, type ProjectConfig} from './config.ts'
import {writeJsonFile} from './json-file.ts'
import {median, predictJobs, type RenderJob} from './predict.ts'
import {renderedFrames, workflowHash} from './render.ts'
import {SEQUENCE_FRAMES} from './sequenceSheet.ts'
import {loadSettings} from './settings.ts'
import {musicStage, type PlanStage, PLAN_STAGES} from './stages.ts'
import type {Status} from './status.ts'
import {readTimings, type Timing} from './timings.ts'
import {workflowNeeds} from './workflow-needs.ts'
import type {Project} from './project.ts'

// Where a music video stands on its route to the finished video (#1271), what each stage left takes - from times measured on this
// machine and its servers, nothing invented - and the record of `bun run make`: its options and the stops it has passed.

export type MakeRecord = MakeOptions & {passed: Stop[]; stopped?: Stop; trialClip?: string}
export const MAKE_FILE = 'make.json'
export const defaultMake: MakeRecord = {stopAt: DEFAULT_STOPS, skip: [], auto: false, passed: []}

export function readMake(dir: string): MakeRecord {
    const file = join(dir, MAKE_FILE)
    try {
        return existsSync(file) ? {...defaultMake, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<MakeRecord>)} : {...defaultMake}
    } catch {
        return {...defaultMake}
    }
}
export const writeMake = (dir: string, record: MakeRecord) => writeJsonFile(join(dir, MAKE_FILE), record)

/** The planning steps of each stage, as project.json has them. */
const STAGE_STEPS: Record<'story' | 'cast' | 'look' | 'shots', string[]> = {
    story: [...MUSIC_ROUTE_SONG_STEPS.story, ...PLAN_STAGE_STEPS.music.story],
    cast: [...MUSIC_ROUTE_SONG_STEPS.cast, ...PLAN_STAGE_STEPS.music.cast],
    look: PLAN_STAGE_STEPS.music.look,
    shots: PLAN_STAGE_STEPS.music.plan,
}
const PLAN_OF: Record<'story' | 'cast' | 'look' | 'shots', PlanStage> = {story: 'story', cast: 'cast', look: 'look', shots: 'plan'}

/**
 * The seconds the language model took for a step in a project, the median over the projects that were measured on this model:
 * a step that asks once per beat or character takes as long as a project of the usual size did.
 */
export function llmStepSeconds(timings: Timing[], model: string | undefined, step: string): number | undefined {
    const byProject = new Map<string, number>()
    for (const t of timings) {
        if (t.kind !== 'llm' || t.step !== step || t.outcome === 'failed' || (model && t.name !== model)) continue
        const key = t.project ?? ''
        byProject.set(key, (byProject.get(key) ?? 0) + t.seconds)
    }
    return byProject.size ? median([...byProject.values()]) : undefined
}

export type RouteFacts = {
    planned: PlanStage | undefined
    /** the planning steps a run would make */
    toPlan: string[]
    pictures: {total: number; missing: number}
    clips: {total: number; missing: number; stale: number}
    final: 'missing' | 'current' | 'older' | 'variant'
    review?: boolean // a direction waits for its review
    trial?: TrialStatus
}

export function trialStatus(
    render: {clips: {id: string}[]; missingClips: {id: string}[]; staleClips: {id: string}[]},
    id: string | undefined,
): TrialStatus | undefined {
    if (!id || !render.clips.some(clip => clip.id === id)) return
    if (render.missingClips.some(clip => clip.id === id)) return {id, state: 'missing'}
    if (render.staleClips.some(clip => clip.id === id)) return {id, state: 'stale'}
    return {id, state: 'current'}
}

const reached = (planned: PlanStage | undefined, stage: PlanStage) => !!planned && PLAN_STAGES.indexOf(planned) >= PLAN_STAGES.indexOf(stage)

/** The stages of the route with their state and how much of each is there - without estimates. */
export function stagesOf(facts: RouteFacts, options: MakeOptions): StageView[] {
    const done: Record<RouteStage, {done: number; total: number; complete: boolean}> = {} as never
    for (const stage of ['story', 'cast', 'look', 'shots'] as const) {
        const steps = STAGE_STEPS[stage]
        const open = facts.toPlan.filter(s => steps.includes(s))
        const complete = reached(facts.planned, PLAN_OF[stage]) && !open.length && (stage !== 'shots' || facts.clips.total > 0)
        done[stage] = {done: complete ? steps.length : steps.length - open.length, total: steps.length, complete}
    }
    const rendered = facts.clips.total - facts.clips.missing - facts.clips.stale
    done.render = {
        done: Math.max(0, rendered),
        total: facts.clips.total,
        complete: facts.clips.total > 0 && rendered === facts.clips.total && !facts.pictures.missing,
    }
    const assembled = done.render.complete && (facts.final === 'current' || facts.final === 'variant')
    done.finish = {done: assembled ? 1 : 0, total: 1, complete: assembled}
    let now = false
    return ROUTE.map(stage => {
        const {complete, ...count} = done[stage]
        if (complete) return {stage, state: 'done' as const, uses: '', ...count}
        // a skipped finish is never made; a skipped look run is made as part of the shots
        if ((options.skip as string[]).includes(stage)) return {stage, state: 'skipped' as const, uses: '', ...count}
        const state = now ? ('next' as const) : ('now' as const)
        now = true
        return {stage, state, uses: '', ...count}
    })
}

/** The one thing a page offers to do now. */
export function mainAction(facts: RouteFacts, stages: StageView[]): MainAction {
    const open = stages.find(s => s.state === 'now')
    if (facts.review) return {kind: 'review', label: 'Review the direction'}
    if (!open) return {kind: 'done', label: 'All done'}
    if (open.stage === 'story' || open.stage === 'cast' || open.stage === 'look' || open.stage === 'shots')
        return {kind: 'plan', label: `Plan the ${open.stage === 'shots' ? 'shots' : open.stage}`, seconds: open.seconds}
    if (open.stage === 'render') {
        if (facts.pictures.missing) return {kind: 'pictures', label: `Render ${facts.pictures.missing} picture${facts.pictures.missing > 1 ? 's' : ''}`}
        if ((facts.trial && facts.trial.state !== 'current') || (facts.clips.missing === facts.clips.total && facts.clips.total > 1))
            return {kind: 'trial', label: 'Render one trial clip'}
        if (facts.clips.stale && !facts.clips.missing) return {kind: 'render', label: `Render what changed (${facts.clips.stale})`, seconds: open.seconds}
        const remaining = facts.clips.missing + facts.clips.stale
        const counted = `${remaining} clip${remaining === 1 ? '' : 's'}`
        const label = open.done > 0 ? `Render the remaining ${remaining === 1 ? 'clip' : counted}` : `Render ${counted}`
        return {kind: 'render', label, seconds: open.seconds}
    }
    return {kind: 'assemble', label: facts.final === 'older' ? 'Rebuild the final video' : 'Assemble the final video'}
}

export const factsOf = (status: Pick<Status, 'render' | 'steps' | 'next'>, data: Project): RouteFacts => ({
    planned: musicStage(data),
    toPlan: status.steps.filter(s => (s.state === 'redo' || s.state === 'missing') && s.step !== 'songStyle').map(s => s.step),
    pictures: {total: status.render.pictures.length, missing: status.render.missingPictures.length},
    clips: {total: status.render.clips.length, missing: status.render.missingClips.length, stale: status.render.staleClips.length},
    final: status.render.finalState,
    review: status.next.page === 'direction',
})

const loraOf = (workflow: string) => {
    try {
        return workflowNeeds(workflow).models.find(m => /lora|turbo/i.test(m))
    } catch {
        return undefined
    }
}

/** The route of a project with estimates and what each stage runs on. */
export async function routeOf(dir: string, status: Pick<Status, 'render' | 'steps' | 'next'>, data: Project, config?: ProjectConfig): Promise<Route> {
    const used = config ?? (await loadProjectConfig(dir))
    const record = readMake(dir)
    const trial = trialStatus(status.render, record.trialClip)
    const facts = {...factsOf(status, data), trial}
    const stages = stagesOf(facts, record)
    const settings = await loadSettings({projectModel: used.llm.model})
    const model = settings.llm.model
    const servers = settings.comfy.map(s => s.name)
    const timings = readTimings()
    const sheet = used.sequenceSheets ? used.sequenceWorkflow : used.imageWorkflow
    const jobSeconds = async (jobs: RenderJob[]) => {
        if (!jobs.length) return 0
        const predicted = predictJobs(timings, jobs, servers)
        // a job without a measurement is not guessed: the stage then has no estimate
        return predicted.known === jobs.length ? predicted.seconds : undefined
    }
    const clipJobs = async (count: number) => {
        const hash = await workflowHash(used.videoWorkflow).catch(() => undefined)
        const clips = status.render.clips as unknown as {frames: number; startsFrom?: string}[]
        const usual = clips.length ? median(clips.map(c => c.frames)) : 124
        const frames = await renderedFrames({frames: usual}, used).catch(() => usual)
        return Array.from({length: count}, (): RenderJob => ({
            kind: 'clip',
            name: used.videoWorkflow,
            workflowHash: hash,
            frames,
            resolution: used.videoResolution,
        }))
    }
    for (const view of stages) {
        if (view.stage === 'render') {
            const hash = await workflowHash(sheet).catch(() => undefined)
            const pictures: RenderJob[] = Array.from({length: facts.pictures.missing}, () => ({
                kind: 'picture',
                name: sheet,
                workflowHash: hash,
                ...(used.sequenceSheets ? {frames: SEQUENCE_FRAMES} : {resolution: used.imageResolution}),
            }))
            const lora = loraOf(used.videoWorkflow)
            view.uses = `${used.videoWorkflow}${lora ? ` · LoRA ${lora}` : ''}`
            // before the shots are planned there are no clips to count: no estimate rather than one of nothing
            if (view.state !== 'done' && facts.clips.total)
                view.seconds = await jobSeconds([...pictures, ...(await clipJobs(facts.clips.missing + facts.clips.stale))])
        } else if (view.stage === 'finish') view.uses = 'ffmpeg on this machine'
        else {
            view.uses = model ?? 'the language model'
            if (view.state === 'done') continue
            const open = STAGE_STEPS[view.stage].filter(step => facts.toPlan.includes(step) || !facts.planned)
            const known = open.flatMap(step => llmStepSeconds(timings, model, step) ?? [])
            view.seconds = known.length ? known.reduce((a, b) => a + b, 0) : undefined
        }
    }
    return {
        stages,
        options: {stopAt: record.stopAt.filter(s => (STOPS as readonly string[]).includes(s)), skip: record.skip, auto: record.auto},
        main: mainAction(facts, stages),
        trial,
        ...(record.stopped && (record.stopped !== 'trial' || trial?.state === 'current') ? {stopped: record.stopped} : {}),
    }
}

////////// THE RUN

export type Step =
    | {kind: 'run'; stage: RouteStage | 'trial' | 'song'; args: string[]}
    | {kind: 'stop'; at: Stop; why: string}
    | {kind: 'blocked'; why: string}
    | {kind: 'done'}

/** What `bun run make` does next: a stop that is due, else the run of the first stage that is open. */
export function nextStep(facts: RouteFacts & {song: boolean; firstClip?: string}, record: MakeRecord, ran: Set<string>): Step {
    const stages = stagesOf(facts, record)
    const open = stages.find(s => s.state === 'now')
    // a stop is due after its stage was made by this route, once - not for a stage that was there before
    const due =
        !record.auto &&
        record.stopAt.find(stop => stop !== 'trial' && ran.has(stop) && !record.passed.includes(stop) && stages.find(s => s.stage === stop)?.state === 'done')
    if (due) return {kind: 'stop', at: due, why: `after ${due}: look at it, then go on`}
    if (!record.auto && ran.has('trial') && record.stopAt.includes('trial') && facts.trial?.state === 'current')
        return {kind: 'stop', at: 'trial', why: 'after one trial clip: look at it before all of them are rendered'}
    if (facts.review) return {kind: 'blocked', why: 'a direction waits for its review (the Direction page, or bun run direction)'}
    if (!open) return {kind: 'done'}
    if (!facts.song) return {kind: 'run', stage: 'song', args: ['--render=song']}
    if (open.stage === 'story') return {kind: 'run', stage: 'story', args: ['--until=story']}
    if (open.stage === 'cast') return {kind: 'run', stage: 'cast', args: ['--until=cast']}
    if (open.stage === 'look') return {kind: 'run', stage: 'look', args: ['--until=look', '--render=images']}
    if (open.stage === 'shots') return {kind: 'run', stage: 'shots', args: []}
    if (open.stage === 'render') {
        if (facts.pictures.missing) return {kind: 'run', stage: 'render', args: ['--render=images']}
        const trial = facts.trial
        const firstTrial = facts.clips.missing === facts.clips.total && facts.clips.total > 1 ? facts.firstClip : undefined
        const trialId = trial ? (trial.state === 'current' ? undefined : trial.id) : firstTrial
        if (record.stopAt.includes('trial') && !record.auto && trialId)
            return {
                kind: 'run',
                stage: 'trial',
                args: ['--render=videos', `--only=${trialId}`, '--trial', ...(trial?.state === 'stale' ? ['--refresh=clips'] : [])],
            }
        return {kind: 'run', stage: 'render', args: ['--render=videos', ...(facts.clips.stale ? ['--refresh=clips'] : [])]}
    }
    return {kind: 'run', stage: 'finish', args: ['--render=final']}
}
