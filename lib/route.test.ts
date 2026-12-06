import {MUSIC_ROUTE_SONG_STEPS, PLAN_STAGE_STEPS} from '../shared/plan-steps.ts'
import {describe, expect, test} from 'bun:test'
import {DEFAULT_STOPS, ROUTE, type RouteStage, timeSaid} from '../shared/route.ts'
import {defaultMake, llmStepSeconds, mainAction, type MakeRecord, nextStep, type RouteFacts, stagesOf, trialStatus} from './route.ts'
import {runCommand} from './editor/runs.ts'
import type {Timing} from './timings.ts'

// #1271: the route from a song to the finished video. The runs are stood in for: each changes the facts as its stage does.
type Facts = RouteFacts & {song: boolean; firstClip?: string}
const fresh = (): Facts => ({
    song: true,
    planned: undefined,
    toPlan: [],
    pictures: {total: 0, missing: 0},
    clips: {total: 0, missing: 0, stale: 0},
    final: 'missing',
})

function after(facts: Facts, stage: string): Facts {
    const next = structuredClone(facts)
    if (stage === 'song') next.song = true
    if (stage === 'story') next.planned = 'story'
    if (stage === 'cast') next.planned = 'cast'
    if (stage === 'look') next.planned = 'look'
    if (stage === 'shots')
        Object.assign(next, {planned: 'plan', pictures: {total: 4, missing: 0}, clips: {total: 3, missing: 3, stale: 0}, firstClip: 'slot-001'})
    if (stage === 'trial') {
        next.clips = {total: 3, missing: 2, stale: 0}
        next.trial = {id: next.trial?.id ?? next.firstClip!, state: 'current'}
    }
    if (stage === 'render') next.clips = {total: 3, missing: 0, stale: 0}
    if (stage === 'finish') next.final = 'current'
    return next
}

/** `bun run make` as it loops: until a stop or the end; run again, it goes on. */
function make(facts: Facts, record: MakeRecord) {
    const ran = new Set<string>()
    const said: string[] = []
    for (let i = 0; i < 20; i++) {
        const step = nextStep(facts, record, ran)
        if (step.kind === 'run') {
            said.push(step.stage)
            ran.add(step.stage)
            facts = after(facts, step.stage)
            continue
        }
        said.push(step.kind === 'stop' ? `stop:${step.at}` : step.kind)
        if (step.kind === 'stop') record = {...record, passed: [...record.passed, step.at]}
        return {facts, record, said}
    }
    throw new Error(`no end: ${said.join(' ')}`)
}

describe('make', () => {
    test('a completed trial is derived from the chosen clip and is invalidated when its render becomes stale or goes missing', () => {
        const clip = {id: 'slot-002'}
        const render = {clips: [{id: 'slot-001'}, clip], missingClips: [], staleClips: []}
        expect(trialStatus(render, clip.id)).toEqual({id: clip.id, state: 'current'})
        expect(trialStatus({...render, missingClips: [clip]}, clip.id)).toEqual({id: clip.id, state: 'missing'})
        const trial = trialStatus({...render, staleClips: [clip]}, clip.id)
        expect(trial).toEqual({id: clip.id, state: 'stale'})
        expect(trialStatus(render, 'slot-099')).toBeUndefined()
        const facts = {...after(after(fresh(), 'shots'), 'trial'), trial}
        expect(nextStep(facts, {...defaultMake, passed: ['trial']}, new Set(['trial']))).toEqual({
            kind: 'run',
            stage: 'trial',
            args: ['--render=videos', '--only=slot-002', '--trial', '--refresh=clips'],
        })
    })
    test('from a song to the finished video with the default flags: after the cast, after one trial clip', () => {
        const first = make(fresh(), {...defaultMake, stopAt: DEFAULT_STOPS})
        expect(first.said).toEqual(['story', 'cast', 'stop:cast'])
        const second = make(first.facts, first.record)
        expect(second.said).toEqual(['look', 'shots', 'trial', 'stop:trial'])
        const third = make(second.facts, second.record)
        expect(third.said).toEqual(['render', 'finish', 'done'])
    })
    test('decide yourself runs through; a skipped finish is not made', () => {
        expect(make(fresh(), {...defaultMake, auto: true}).said).toEqual(['story', 'cast', 'look', 'shots', 'render', 'finish', 'done'])
        expect(make(fresh(), {...defaultMake, auto: true, skip: ['finish', 'look']}).said).toEqual(['story', 'cast', 'shots', 'render', 'done'])
    })
    test('a stop is not due for a stage that was there before; stale clips are refreshed; a song is made first', () => {
        const planned = {...after(after(fresh(), 'shots'), 'render')}
        planned.clips = {total: 3, missing: 0, stale: 2}
        const step = nextStep(planned, defaultMake, new Set())
        expect(step).toEqual({kind: 'run', stage: 'render', args: ['--render=videos', '--refresh=clips']})
        expect(nextStep({...fresh(), song: false}, defaultMake, new Set())).toMatchObject({stage: 'song'})
        expect(nextStep({...fresh(), review: true}, defaultMake, new Set()).kind).toBe('blocked')
    })
})

describe('the stage bar', () => {
    test('counts every music planning step in exactly its route stage, including song preparation', () => {
        const {story, cast, look, plan} = PLAN_STAGE_STEPS.music
        const groups = [
            ['story', [...MUSIC_ROUTE_SONG_STEPS.story, ...story]],
            ['cast', [...MUSIC_ROUTE_SONG_STEPS.cast, ...cast]],
            ['look', look],
            ['shots', plan],
        ] as const
        for (const [stage, steps] of groups) {
            for (const step of steps) {
                const planning = stagesOf({...fresh(), toPlan: [step]}, defaultMake).slice(0, groups.length)
                expect(planning.filter(s => s.done < s.total).map(s => s.stage)).toEqual([stage])
                expect(planning.find(s => s.stage === stage)).toMatchObject({total: steps.length, done: steps.length - 1})
            }
        }
    })
    test('each stage done, now or next, with one main action', () => {
        const facts = after(fresh(), 'shots')
        const stages = stagesOf(facts, defaultMake)
        expect(stages.map(s => s.state)).toEqual(['done', 'done', 'done', 'done', 'now', 'next'])
        expect(stages.map(s => s.stage)).toEqual([...ROUTE] as RouteStage[])
        expect(mainAction(facts, stages).kind).toBe('trial')
        const tried = after(facts, 'trial')
        expect(mainAction(tried, stagesOf(tried, defaultMake)).label).toBe('Render the remaining 2 clips')
        const stale = {...facts, clips: {total: 3, missing: 0, stale: 1}}
        expect(mainAction(stale, stagesOf(stale, defaultMake)).label).toBe('Render what changed (1)')
        const old = {...after(facts, 'render'), final: 'older' as const}
        expect(mainAction(old, stagesOf(old, defaultMake)).label).toBe('Rebuild the final video')
        const done = after(after(facts, 'render'), 'finish')
        expect(mainAction(done, stagesOf(done, defaultMake)).kind).toBe('done')
    })
    test('a step takes what it took in a project, the median of them; unmeasured is no number', () => {
        const t = (project: string, seconds: number) => ({kind: 'llm', name: 'm', step: 'beats', project, seconds, at: ''}) as Timing
        expect(llmStepSeconds([t('a', 10), t('a', 20), t('b', 50), t('c', 40)], 'm', 'beats')).toBe(40)
        expect(llmStepSeconds([], 'm', 'beats')).toBeUndefined()
        expect([timeSaid(undefined), timeSaid(40), timeSaid(600), timeSaid(7300)]).toEqual(['no measurement', '40 s', '10 min', '2 h 2 min'])
    })
    test('the page may only ask for stops and skips there are', () => {
        const target = {id: 'x', kind: 'music' as const}
        expect(runCommand(target, {type: 'make', stopAt: [], skip: ['finish'], auto: true}).args).toEqual(['x', '--stop-at=none', '--skip=finish', '--auto'])
        expect(() => runCommand(target, {type: 'make', stopAt: ['--x']})).toThrow('stop-at')
        expect(runCommand(target, {type: 'clips', ids: ['slot-002'], trial: true}).args).toEqual([
            'x',
            '--render=videos',
            '--only=slot-002',
            '--trial',
            '--refresh=clips',
        ])
        expect(() => runCommand(target, {type: 'clips', ids: ['slot-001', 'slot-002'], trial: true})).toThrow('exactly one')
    })
})
