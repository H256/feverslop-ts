import {noProject} from '../lib/usage.ts'
import {cli} from '../lib/cli.ts'
// "Make the video" (#1271): the stages of a music video one after the other - story, cast, look, shots, render, finish - each the
// pipeline's own run, stopping at the flags to be looked at. Run again, it goes on from where it stopped.
// usage: bun run make <project-id> [--stop-at=cast,trial] [--skip=look,finish] [--auto] [--restart] [--dry-run]
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import type {Project} from '../lib/project.ts'
import {songFileOf} from '../lib/inputs.ts'
import {defaultMake, factsOf, type MakeRecord, nextStep, readMake, routeOf, trialStatus, writeMake} from '../lib/route.ts'
import {projectStatus} from '../lib/status.ts'
import {ROUTE_NAMES, SKIPPABLE, type Skippable, type Stop, STOPS, timeSaid, totalSeconds, unknownStages} from '../shared/route.ts'
cli('make')

const usage = 'usage: bun run make <project-id> [--stop-at=cast,trial] [--skip=look,finish] [--auto] [--restart] [--dry-run]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                'stop-at': {type: 'string'},
                skip: {type: 'string'},
                auto: {type: 'boolean'},
                ask: {type: 'boolean'},
                restart: {type: 'boolean'},
                'dry-run': {type: 'boolean'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const [id] = positionals
if (!id || positionals.length > 1 || !projectExists(id)) log.usageError(noProject('project', id, listProjects()), usage)
const dir = projectDir(id!)

const list = <T extends string>(value: string | undefined, allowed: readonly T[], what: string): T[] | undefined => {
    if (value === undefined) return undefined
    const given = value
        .split(',')
        .map(s => s.trim())
        .filter(s => s && s !== 'none')
    const unknown = given.filter(s => !(allowed as readonly string[]).includes(s))
    if (unknown.length) log.usageError(`--${what}: ${allowed.join(', ')} or none - got ${unknown.join(', ')}`, usage)
    return given as T[]
}
const stopAt = list<Stop>(args['stop-at'], STOPS, 'stop-at')
const skip = list<Skippable>(args.skip, SKIPPABLE, 'skip')
if (args.auto && args.ask) log.usageError('--auto or --ask', usage)

const saved = readMake(dir)
const before = args.restart ? {...defaultMake, trialClip: saved.trialClip} : saved
const record: MakeRecord = {
    ...before,
    ...(stopAt ? {stopAt} : {}),
    ...(skip ? {skip} : {}),
    ...(args.auto ? {auto: true} : args.ask ? {auto: false} : {}),
    // run again after a stop: it is passed
    passed: before.stopped ? [...new Set([...before.passed, before.stopped])] : before.passed,
}
delete record.stopped

const data = () => {
    const file = join(dir, 'project.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Project) : ({} as Project)
}
const facts = async () => {
    const status = await projectStatus(id!)
    const first = (status.render.missingClips as {id: string}[])[0]?.id
    return {
        status,
        facts: {...factsOf(status, data()), song: existsSync(songFileOf(dir)), firstClip: first, trial: trialStatus(status.render, record.trialClip)},
    }
}

log.section(`MAKE ${id}`)
{
    const {status} = await facts()
    const route = await routeOf(dir, status, data())
    for (const stage of route.stages) {
        const skipped = (record.skip as string[]).includes(stage.stage)
        log.step(
            ROUTE_NAMES[stage.stage],
            `${skipped && stage.state !== 'done' ? 'skipped' : stage.state === 'done' ? 'done' : timeSaid(stage.seconds)} ${styles.muted(`${stage.total > 1 ? `${stage.done}/${stage.total} · ` : ''}${stage.uses}`)}`,
        )
    }
    const unknown = unknownStages(route.stages)
    log.step(
        'Estimate',
        `${timeSaid(totalSeconds(route.stages) || undefined)}${unknown.length ? styles.muted(` - without ${unknown.join(', ')}: nothing like it measured here yet`) : ''}`,
    )
    log.step('Mode', record.auto ? 'decide yourself: runs through' : `ask me: stops ${record.stopAt.length ? `after ${record.stopAt.join(', ')}` : 'nowhere'}`)
}
if (args['dry-run']) process.exit(0)
writeMake(dir, record)

// a stop of this command stops the run it started: it runs in a process of its own
let child: ReturnType<typeof Bun.spawn> | undefined
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.prependListener(signal, () => child?.kill(signal))

const ran = new Set<string>()
const tried = new Map<string, number>()
for (;;) {
    const now = await facts()
    const step = nextStep(now.facts, record, ran)
    if (step.kind === 'done') {
        log.success('The video is finished')
        break
    }
    if (step.kind === 'blocked') {
        log.warn(step.why)
        process.exit(1)
    }
    if (step.kind === 'stop') {
        record.stopped = step.at
        writeMake(dir, record)
        log.step('Stopped', step.why)
        log.next(`bun run make ${id}`)
        break
    }
    const key = `${step.stage} ${step.args.join(' ')}`
    tried.set(key, (tried.get(key) ?? 0) + 1)
    // a run that leaves its stage as it was is not repeated for ever
    if (tried.get(key)! > 1) {
        log.error(`${step.stage} is still open after its run - see bun run status ${id}`)
        process.exit(1)
    }
    log.section(`${step.stage.toUpperCase()}: bun index.ts ${id} ${step.args.join(' ')}`)
    child = Bun.spawn(['bun', join(import.meta.dir, '..', 'index.ts'), id!, ...step.args], {stdio: ['inherit', 'inherit', 'inherit']})
    const code = await child.exited
    child = undefined
    if (code !== 0) process.exit(code)
    if (step.stage === 'trial') record.trialClip = readMake(dir).trialClip
    ran.add(step.stage)
    // the song made: heard before anything is planned from it
    if (step.stage === 'song' && !record.auto) {
        log.step('Stopped', 'the song is made - listen to it, then go on')
        log.next(`bun run make ${id}`)
        break
    }
}
