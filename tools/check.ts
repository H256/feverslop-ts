import {cli} from '../lib/cli.ts'
// Checks a music video's planned shots and rendered clips (#1272). Findings are marks with their reason - a warning, not a ban.
// The plan is checked by code; --ask has the language model say what only reading the shots tells. The renders are measured
// with ffmpeg; --vision has the model that reads pictures look at faces and singing mouths. Kept in output/checks.json.
// usage: bun run check <project-id> [--only=slot-001,…] [--plan|--clips] [--ask] [--vision] [--replan] [--no-write] [--json]
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {describe as describeFindings, isHard} from '../lib/clip-qa.ts'
import {allPlanFindings, askPlan, checkClips, readCheckedProject} from '../lib/checks/run.ts'
import {clipFindings, readChecks, writeChecks} from '../lib/checks/store.ts'
import {loadProjectConfig} from '../lib/config.ts'
import {configureLlm, picturesReadable} from '../lib/llm.ts'
import {jsonOutput, log, styles} from '../lib/log.ts'
import {projectDir, projectExists} from '../lib/project-setup.ts'
import {loadSettings} from '../lib/settings.ts'
cli('check')

const usage = 'usage: bun run check <project-id> [--only=slot-001,…] [--plan|--clips] [--ask] [--vision] [--replan] [--no-write] [--json]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                only: {type: 'string'},
                plan: {type: 'boolean'},
                clips: {type: 'boolean'},
                ask: {type: 'boolean'},
                vision: {type: 'boolean'},
                replan: {type: 'boolean'},
                'no-write': {type: 'boolean'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const [id] = positionals
if (!id || positionals.length > 1) log.usageError('which project?', usage)
if (!projectExists(id!)) log.usageError(`No project "${id}" in projects/`, usage)
if (args.replan && args['no-write']) log.usageError('--replan keeps which beats it planned again: not with --no-write', usage)

const dir = projectDir(id!)
const project = await readCheckedProject(id!, dir)
if (!project.requests.length) log.usageError(`${id} has no clips yet - plan it first: bun index.ts ${id}`, usage)
const asked = args.only?.split(',').filter(Boolean)
const unknown = asked?.filter(clip => !project.requests.some(r => r.id === clip))
if (unknown?.length) log.usageError(`no clip "${unknown.join(', ')}"`, usage)
const clips = project.requests.filter(clip => !asked || asked.includes(clip.id))
const record = readChecks(dir)
const both = !args.plan && !args.clips

if (args.ask || args.vision) {
    const config = await loadProjectConfig(dir)
    configureLlm((await loadSettings({projectModel: config.llm.model})).llm)
    if (args.vision && !(await picturesReadable())) log.usageError('--vision needs a model that reads pictures - bun run setup vision', usage)
}

const save = () => {
    if (!args['no-write']) writeChecks(dir, record)
}

if (args.ask) {
    await askPlan(project, record, new Set(clips.map(c => c.beatId)), beat => log.step('Asking', beat))
    save()
}
if (both || args.clips) {
    await checkClips(project, record, clips, {
        vision: args.vision,
        said: (clip, findings) => {
            if (findings.length) log.line(`${styles.warning('!')} ${styles.name(clip)} ${describeFindings(findings)}`)
        },
        failed: (clip, error) => log.warn(`${clip}: not checked - ${error.message}`),
    })
    save()
}

const plan = both || args.plan || args.ask ? allPlanFindings(project, record).filter(f => !asked || asked.includes(f.clip)) : []
const renders = both || args.clips ? clips.flatMap(clip => clipFindings(dir, clip.id, record).map(finding => ({clip: clip.id, ...finding}))) : []

if (jsonOutput()) log.json({plan, clips: renders, replanned: record.replanned})
else {
    for (const f of plan) log.line(`${styles.warning('!')} ${styles.name(f.clip)} ${f.beat}: ${f.text}`)
    const rendered = new Set(renders.map(f => f.clip))
    const serious = new Set(renders.filter(isHard).map(f => f.clip))
    log.step(
        'Plan',
        plan.length
            ? `${plan.length} mark(s) on ${new Set(plan.map(f => f.clip)).size} clip(s)`
            : both || args.plan || args.ask
              ? 'nothing found'
              : 'not checked',
    )
    log.step('Renders', both || args.clips ? `${rendered.size} clip(s) marked, ${serious.size} of them worth another render` : 'not checked')
    if (!args.ask && (both || args.plan))
        log.line(styles.muted('        · --ask also checks what only reading the shots tells: actions per shot, walks, signs, clothes'))
}

if (args.replan) {
    // a beat is planned again once for its findings; what remains after that stays a mark
    const beats = [...new Set(plan.map(f => f.beat))].filter(beat => !record.replanned.includes(beat))
    if (!beats.length) log.step('Plan again', plan.length ? 'these beats were planned again once already - the marks stay' : 'nothing to plan again')
    else {
        log.step('Plan again', beats.join(', '))
        const proc = Bun.spawn(['bun', join(import.meta.dir, '..', 'index.ts'), id!, '--redo=shotMoments', `--beats=${beats.join(',')}`], {
            stdio: ['inherit', 'inherit', 'inherit'],
        })
        const code = await proc.exited
        if (code !== 0) process.exit(code)
        record.replanned.push(...beats)
        save()
        log.next(`bun run check ${id}${args.ask ? ' --ask' : ''}`)
    }
} else if (plan.some(f => !record.replanned.includes(f.beat)) && !jsonOutput()) log.next(`bun run check ${id} --replan${args.ask ? ' --ask' : ''}`)
