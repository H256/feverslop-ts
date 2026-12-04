import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {routeOf} from '../lib/route.ts'
import {ROUTE_NAMES, timeSaid} from '../shared/route.ts'
import {noProject} from '../lib/usage.ts'
import {extraArgument} from '../lib/command-schema.ts'
import {newestRunEvents, runSummary} from '../lib/run-events.ts'
import {cli} from '../lib/cli.ts'
// Where a project stands: which steps are done, which an edited input or setting will redo on the next run, which
// pictures and clips are rendered, missing or stale, and the command that comes next. Read-only - no lock, no LLM, no
// ComfyUI; the render estimate comes from the measured timings. --film: the same for a film in films/.
// usage: bun run status <project-id> [--json] [--film]
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import {printClips} from '../lib/status-clips.ts'
import {filmDir} from '../lib/film/setup.ts'
import {CLIP_FILTERS, type ClipFilter} from '../shared/clip-views.ts'
import {filmExists, filmIds} from '../lib/film/setup.ts'
import {filmStatus, projectStatus, type StepState} from '../lib/status.ts'
import {lastRun, runState} from '../lib/run-record.ts'
import {lastRunLines} from '../lib/run-record-view.ts'
cli('status')

const usage = 'usage: bun run status <project-id> [--json] [--film] [--chains | --types | --filter=not-rendered,with-lines,pinned,flagged [--search=words]]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                json: {type: 'boolean', default: false},
                film: {type: 'boolean', default: false},
                chains: {type: 'boolean'},
                types: {type: 'boolean'},
                filter: {type: 'string'},
                search: {type: 'string'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
// a word more than it takes is said before any work (#938)
const extra = extraArgument(positionals, ['a project id'])
if (extra) log.usageError(extra, usage)
const id = positionals[0]

if (args.film) {
    if (!id || !filmExists(id)) {
        log.usageError(noProject('film', id, filmIds()), usage)
    }
} else if (!id || !projectExists(id)) {
    log.usageError(noProject('project', id, listProjects()), usage)
}

// the storyboard's views in the terminal (#1275): the same clips and filters as the workspace's
if (args.chains || args.types || args.filter !== undefined || args.search !== undefined) {
    const filters = (args.filter ?? '').split(',').filter(Boolean)
    const unknown = filters.filter(f => !(CLIP_FILTERS as readonly string[]).includes(f))
    if (unknown.length) log.usageError(`--filter: ${CLIP_FILTERS.join(', ')} - got ${unknown.join(', ')}`, usage)
    await printClips(
        {id: id!, kind: args.film ? 'film' : 'music', dir: args.film ? filmDir(id!) : projectDir(id!)},
        {
            chains: !!args.chains,
            types: !!args.types,
            filters: filters as ClipFilter[],
            search: args.search ?? '',
        },
    )
    process.exit(0)
}

const {dir, changed, notes, steps, render, next, preproduction, json} = args.film ? await filmStatus(id!) : await projectStatus(id!)
const {pictures, missingPictures, stalePictures, clips, missingClips, staleClips, finalVideo, finalState} = render
const finalLabel = args.film ? 'Film' : 'Final video'
const run = lastRun(dir)

if (args.json) {
    log.json({
        ...json,
        // what the events of the newest run say: its step, warnings, failure and jobs (#829)
        lastRun: run ? {...run, state: runState(run), said: runSummary(newestRunEvents(dir).events)} : null,
        changedInputs: changed,
        steps,
        pictures: {total: pictures.length, missing: missingPictures.map(p => p.id), stale: stalePictures.map(p => p.id)},
        clips: {total: clips.length, missing: missingClips.map(c => c.id), stale: staleClips.map(c => c.id)},
        finalVideo:
            finalState === 'missing' ? 'missing' : finalState === 'current' ? 'current' : finalState === 'variant' ? 'made over' : 'older than the clips',
        next,
        preproduction,
    })
    process.exit(0)
}

const mark: Record<StepState, string> = {done: styles.answer('✔'), redo: styles.warning('⟳'), missing: styles.warning('✗'), unused: styles.muted('–')}
for (const c of changed) log.step('Changed', `${styles.name(c.name)} ${styles.muted(`- the next run redoes ${c.steps.join(', ')} and what is built on it`)}`)
for (const [label, text] of notes) log.step(label, text)
// in columns, in pipeline order
const width = Math.max(...steps.map(s => s.step.length)) + 4
const perLine = Math.max(1, Math.floor(((process.stdout.columns || 100) - 2) / width))
for (let i = 0; i < steps.length; i += perLine) {
    log.info(
        steps
            .slice(i, i + perLine)
            .map(({step, state}) => `${mark[state]} ${(state === 'unused' ? styles.muted : (t: string) => t)(step.padEnd(width - 2))}`)
            .join(''),
    )
}
log.info(styles.muted(`✔ done · ⟳ redone by the next run · ✗ not generated yet · – not used by this ${args.film ? 'film' : 'project'}`))

log.section('RENDERS')
log.step(
    'Pictures',
    pictures.length
        ? `${pictures.length - missingPictures.length} of ${pictures.length} rendered${missingPictures.length ? styles.muted(` - missing: ${missingPictures.map(p => p.id).join(', ')}`) : ''}${stalePictures.length ? styles.warning(` · ${stalePictures.length} stale: ${stalePictures.map(p => p.id).join(', ')}`) : ''}`
        : styles.muted('no plan yet'),
)
log.step(
    'Clips',
    clips.length
        ? `${clips.length - missingClips.length} of ${clips.length} rendered${staleClips.length ? styles.warning(` · ${staleClips.length} stale: ${staleClips.map(c => c.id).join(', ')}`) : ''}`
        : styles.muted('no plan yet'),
)
log.step(
    finalLabel,
    finalState === 'missing'
        ? styles.muted('not assembled yet')
        : finalState === 'current'
          ? finalVideo
          : finalState === 'variant'
            ? styles.muted('a made-over one (bun run refinish) - its own is not assembled')
            : styles.warning(`${finalVideo} - older than its clips`),
)

if (run && runState(run) !== 'finished') {
    log.section('LAST RUN')
    for (const line of lastRunLines(run)) log.line(line)
}

// the route to the finished video and where make stopped (#1271) - a music video
if (!args.film) {
    const route = await routeOf(
        dir,
        {render, steps, next},
        JSON.parse(existsSync(join(dir, 'project.json')) ? readFileSync(join(dir, 'project.json'), 'utf8') : '{}'),
    )
    log.section('ROUTE')
    log.line(
        route.stages
            .map(
                s =>
                    `${s.state === 'done' ? styles.answer('✔') : s.state === 'now' ? styles.warning('▸') : styles.muted(s.state === 'skipped' ? '–' : '·')} ${ROUTE_NAMES[s.stage]}`,
            )
            .join('  '),
    )
    const open = route.stages.find(s => s.state === 'now')
    if (open)
        log.step(
            'Stage',
            `${ROUTE_NAMES[open.stage]}${open.total > 1 ? ` ${open.done}/${open.total}` : ''} ${styles.muted(`- ${timeSaid(open.seconds)} · ${open.uses}`)}`,
        )
    if (route.stopped) log.step('Stopped', `bun run make stopped at ${route.stopped} - run it again to go on`)
}

log.section('NEXT')
if (next.command) {
    log.info(styles.muted(next.why))
    log.next(next.command)
    if (next.estimate) log.step('Estimate', styles.muted(next.estimate))
} else log.step('Done', styles.muted(next.why))
