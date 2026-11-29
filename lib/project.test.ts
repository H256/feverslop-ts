import {describe, expect, test} from 'bun:test'
import {dropBeatPlans, projectFormatRedo, type Project, ProjectStore} from './project.ts'
import type {ProjectConfig} from './config.ts'
import {projectInputs, stepUsed} from './inputs.ts'

const store = (data: object) => {
    const project = new ProjectStore('zz-not-on-disk')
    project.data = structuredClone(data)
    return project
}

describe('what the next run would redo, without redoing it', () => {
    test('format migrations name only cached changed steps and their dependents', () => {
        expect(projectFormatRedo(0, 1, {locationLooks: 'look'})).toEqual([])
        expect(projectFormatRedo(1, 2, {locationLooks: 'look', locationDescriptions: {}, shotMoments: {}}, {2: ['locationLooks']})).toEqual([
            'locationLooks',
            'locationDescriptions',
            'shotMoments',
        ])
    })
    test('a step and the steps built on it that have a result', () => {
        const project = store({story: 's', summary: 'x', cast: {characters: [], locations: []}, lookBrief: 'l', beats: [], music: {}})
        expect(project.redoneBy(['summary'])).toEqual(['summary', 'lookBrief'])
        expect(project.redoneBy(['story'])).toEqual(['story', 'summary', 'cast', 'lookBrief', 'beats'])
        expect(project.data.summary).toBe('x')
    })
    test('changing the summary redoes singer choices that use it', () => {
        const project = store({summary: 'old story', cast: {characters: [], locations: []}, singing: {singers: []}})
        expect(project.redoneBy(['summary'])).toContain('singing')
    })
    test('a changed input names its steps; an unchanged one does not', () => {
        const project = store({inputs: {'story-idea.txt': Bun.hash('old').toString(16)}, story: 's'})
        expect(project.changedInputs({'story-idea.txt': {value: 'new', steps: ['story']}})).toEqual([{name: 'story-idea.txt', steps: ['story']}])
        expect(project.changedInputs({'story-idea.txt': {value: 'old', steps: ['story']}})).toEqual([])
    })
    test('an input without a fingerprint counts as its assumed value', () => {
        const project = store({inputs: {}, story: 's'})
        expect(project.changedInputs({singers: {value: '[]', steps: ['singing'], assumed: '[]'}})).toEqual([])
        expect(project.changedInputs({singers: {value: '["auto"]', steps: ['singing'], assumed: '[]'}})).toEqual([{name: 'singers', steps: ['singing']}])
    })
})

describe('the blocking, a step of its own before the shots', () => {
    const planned: Project = {
        beats: [],
        mapping: [],
        blocking: {b1: {staging: 's', starts: {}, ends: {}}},
        shotMoments: {b1: {shots: []}},
        shotViews: {b1: [0]},
    }
    test('redoing the shots keeps the blocking', () => {
        const project = store(planned)
        expect(project.redoneBy(['shotMoments'])).toEqual(['shotMoments', 'shotViews'])
        project.invalidate('shotMoments')
        expect(project.data.blocking).toEqual(planned.blocking)
        expect(project.data.shotMoments).toBeUndefined()
    })
    test('redoing the beats or the blocking redoes the blocking and the shots', () => {
        expect(store(planned).redoneBy(['beats'])).toEqual(['beats', 'mapping', 'blocking', 'shotMoments', 'shotViews'])
        expect(store(planned).redoneBy(['blocking'])).toEqual(['blocking', 'shotMoments', 'shotViews'])
        expect(store(planned).redoneBy(['locationLayouts'])).toEqual(['blocking', 'shotMoments', 'shotViews'])
    })
    test('recutting also drops pending blocking and shot plans from an interrupted selective replan', () => {
        const project = store({
            ...planned,
            blocking: undefined,
            shotMoments: undefined,
            partials: {
                blocking: {kept: {fingerprint: 'kept by hand', value: {}}},
                shotMoments: {kept: {fingerprint: 'kept by hand', value: {}}},
            },
        })
        project.invalidate('timeline')
        expect(project.data.partials?.blocking).toBeUndefined()
        expect(project.data.partials?.shotMoments).toBeUndefined()
    })
    test('a changed continuity is tracked without invalidating the whole blocking step', async () => {
        const inputs = await projectInputs('zz-not-on-disk', {continuity: 'never', fightClips: false} as ProjectConfig)
        const project = store({...planned, inputs: {continuity: Bun.hash('auto').toString(16)}})
        const steps = project.changedInputs({continuity: inputs.continuity!}).flatMap(c => c.steps)
        expect(project.redoneBy(steps)).toEqual([])
    })
    // a ComfyUI project never makes the short wan2gp prompts: counted as missing, the status asked for the step forever (#1222)
    test('the wan2gp prompts are a step of wan2gp projects only', () => {
        expect(stepUsed('wan2gpPrompts', 'zz-not-on-disk', {}, {renderEngine: 'comfy'} as ProjectConfig)).toBe(false)
        expect(stepUsed('wan2gpPrompts', 'zz-not-on-disk', {}, {} as ProjectConfig)).toBe(false)
        expect(stepUsed('wan2gpPrompts', 'zz-not-on-disk', {}, {renderEngine: 'wan2gp'} as ProjectConfig)).toBe(true)
    })
    test('a project planned before the step keeps its shots: the blocking is made when they are planned again', async () => {
        const {blocking: _none, ...before} = planned
        const config = {} as ProjectConfig
        expect(stepUsed('blocking', 'zz-not-on-disk', before, config)).toBe(false)
        expect(stepUsed('blocking', 'zz-not-on-disk', {...before, shotMoments: undefined}, config)).toBe(true)
        expect(stepUsed('blocking', 'zz-not-on-disk', planned, config)).toBe(true)
        // made now, the blocking redoes nothing that is there
        const project = store(before)
        project.save = () => Promise.resolve()
        await project.step('blocking', 'blocking', async () => ({}))
        expect(project.data.shotMoments).toEqual(planned.shotMoments)
        expect(project.data.shotViews).toEqual(planned.shotViews)
    })
})

describe('the shots of chosen beats planned again (#762)', () => {
    test('their plans and kept answers go, the other beats stay', () => {
        const data = {
            shotMoments: {'beat-01': {shots: []}, 'beat-02': {shots: []}},
            partials: {shotMoments: {'beat-02': {fingerprint: 'x', value: 1}, 'beat-03': {fingerprint: 'y', value: 2}}},
        } as unknown as Pick<Project, 'shotMoments' | 'partials'>
        expect(dropBeatPlans(data, ['beat-02', 'beat-03'])).toEqual(['beat-02'])
        expect(Object.keys(data.shotMoments!)).toEqual(['beat-01'])
        expect(data.partials!.shotMoments).toEqual({})
    })
})

describe('the activity of the shots, a step of its own (#1115)', () => {
    test('redoing it plans the shots again and keeps the beats, the group members and the blocking', () => {
        const project = store({
            propActivity: {},
            shotActivity: {},
            beats: [],
            characterLookVariants: {},
            mapping: [],
            blocking: {},
            shotMoments: {},
            shotViews: {},
        })
        expect(project.redoneBy(['shotActivity'])).toEqual(['shotActivity', 'shotMoments', 'shotViews'])
    })
    test('the shots read their own measure, and a project planned before it the one of the beats', async () => {
        const {shotActivityOf} = await import('./project.ts')
        expect(shotActivityOf({propActivity: {drums: [{start: 0, end: 1}]}})).toEqual({drums: [{start: 0, end: 1}]})
        expect(shotActivityOf({propActivity: {drums: [{start: 0, end: 1}]}, shotActivity: {drums: [{start: 0, end: 0.8}]}})).toEqual({
            drums: [{start: 0, end: 0.8}],
        })
    })
})

describe('what a redo dropped stays at hand for the run', () => {
    test('a redone step and the steps built on it are kept in before(); a step that had no result is not', () => {
        const project = store({beats: [{id: 'b1'}], characterLookVariants: {crowd: ['a', 'b']}, characterDescriptionVariants: {crowd: ['x', 'y']}})
        project.invalidate('beats')
        expect(project.data.characterLookVariants).toBeUndefined()
        expect(project.before('characterLookVariants')).toEqual({crowd: ['a', 'b']})
        expect(project.before('characterDescriptionVariants')).toEqual({crowd: ['x', 'y']})
        expect(project.before('shotMoments')).toBeUndefined()
    })
})
