import {cli} from '../lib/cli.ts'
// The Lab (#1276): one clip by hand, outside any project - and the same input on several workflows or servers side by side.
// usage: bun run lab (--preset=person | --place=… --action=… [--person=…]) [--workflows=a,b] [--seed=] [--final] [--start=pic.png]
//        [--comfy=name,name] [--per-server] [--name=<lab>] [--dry-run]
//        bun run lab --list | --presets
//        bun run lab --use=<lab> --project=<id> --shot=<beat-01:shot2> [--film]
import {existsSync, readFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {versionStamp} from '../lib/archive.ts'
import {filmDefaults} from '../lib/film/config.ts'
import {labInput, PRESETS} from '../lib/lab/input.ts'
import {newLab, runLab, saveSheet, targetName, type LabTarget} from '../lib/lab/run.ts'
import {LAB_NAME, labDir, listLabs, readLab} from '../lib/lab/store.ts'
import {lockProject} from '../lib/lock.ts'
import {jsonOutput, keepLogIn, log, styles} from '../lib/log.ts'
import {labWorkflows} from '../lib/lab/workflows.ts'
import {runEvent} from '../lib/run-events.ts'
import {loadSettings} from '../lib/settings.ts'
import {keepTimingsIn} from '../lib/timings.ts'
import type {LabInput} from '../shared/lab.ts'
cli('lab')

const usage =
    'usage: bun run lab (--preset=<name> | --place=… --action=…) [--person=…] [--workflows=a,b] [--seed=] [--final] [--start=pic.png] [--comfy=a,b] [--per-server] [--name=] [--dry-run]'
const FIELDS = [
    'style',
    'place',
    'person',
    'person-name',
    'voice',
    'size',
    'camera',
    'action',
    'say',
    'sound',
    'seconds',
    'seed',
    'start',
    'person-picture',
    'place-picture',
] as const
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                ...(Object.fromEntries(FIELDS.map(name => [name, {type: 'string'}])) as Record<(typeof FIELDS)[number], {type: 'string'}>),
                preset: {type: 'string'},
                prompt: {type: 'string'},
                input: {type: 'string'},
                final: {type: 'boolean'},
                workflows: {type: 'string'},
                comfy: {type: 'string'},
                'per-server': {type: 'boolean'},
                name: {type: 'string'},
                'dry-run': {type: 'boolean'},
                list: {type: 'boolean'},
                presets: {type: 'boolean'},
                use: {type: 'string'},
                project: {type: 'string'},
                shot: {type: 'string'},
                film: {type: 'boolean'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
if (positionals.length) log.usageError(`"${positionals[0]}": everything is an option`, usage)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

if (args.presets) {
    for (const [id, preset] of Object.entries(PRESETS)) log.line(`${styles.name(id.padEnd(12))} ${preset.title}`)
    process.exit(0)
}
if (args.list) {
    const labs = listLabs()
    if (jsonOutput()) log.json(labs)
    else
        for (const lab of labs)
            log.line(
                `${styles.name(lab.name)} ${styles.muted(`${lab.results.filter(r => r.file).length} of ${lab.results.length} rendered - ${join(labDir(lab.name), 'compare.html')}`)}`,
            )
    process.exit(0)
}

// the settings of a Lab taken to a shot of a project: an instruction of Direction for that shot, taken the usual way
if (args.use) {
    const lab = LAB_NAME.test(args.use) ? readLab(args.use) : undefined
    if (!lab) log.usageError(`no lab "${args.use}" - bun run lab --list`, usage)
    if (!args.project || !args.shot) log.usageError('--use goes with --project=<id> and --shot=<beat-01:shot2 or scene:shot>', usage)
    const {input} = lab!
    const text = [
        `Shot size: ${input.size}. Camera: ${input.camera}.`,
        `What happens: ${input.action.replaceAll('{person}', 'the person').split('\n').join('; ')}.`,
        input.sound ? `Sound: ${input.sound}.` : '',
    ]
        .filter(Boolean)
        .join(' ')
    const proc = Bun.spawn(
        ['bun', join(import.meta.dir, 'direction.ts'), args.project!, ...(args.film ? ['--film'] : []), `--add=${text}`, `--scope=shot:${args.shot}`],
        {stdio: ['inherit', 'inherit', 'inherit']},
    )
    const code = await proc.exited
    if (code === 0) log.next(`bun run direction ${args.project}${args.film ? ' --film' : ''} --preview`)
    process.exit(code)
}

const {input, targets, name} = (() => {
    try {
        const fromFile = args.input ? (JSON.parse(readFileSync(args.input, 'utf8')) as Partial<LabInput> & {preset?: string}) : {}
        const number = (value: string | undefined, what: string) => {
            if (value === undefined) return undefined
            if (value.trim() === '' || !Number.isFinite(Number(value))) throw new Error(`--${what} must be a number, got "${value}"`)
            return Number(value)
        }
        const given: Partial<LabInput> & {preset?: string} = {
            ...fromFile,
            preset: args.preset ?? fromFile.preset,
            style: args.style,
            place: args.place,
            person: args.person,
            personName: args['person-name'],
            voice: args.voice,
            size: args.size,
            camera: args.camera,
            // --prompt: the whole of what happens in one line
            action: args.action?.replaceAll('\\n', '\n') ?? args.prompt,
            say: args.say,
            sound: args.sound,
            seconds: number(args.seconds, 'seconds'),
            seed: number(args.seed, 'seed'),
            quality: args.final ? 'final' : undefined,
            start: args.start ? resolve(args.start) : undefined,
            personPicture: args['person-picture'] ? resolve(args['person-picture']) : undefined,
            placePicture: args['place-picture'] ? resolve(args['place-picture']) : undefined,
        }
        // what the file says stays where no option is given
        const input = labInput({...fromFile, ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined))})
        for (const [field, file] of [
            ['start', input.start],
            ['person picture', input.personPicture],
            ['place picture', input.placePicture],
        ] as const)
            if (file && !existsSync(file)) throw new Error(`${field}: no file ${file}`)
        const workflows = args.workflows?.split(',').filter(Boolean) ?? [filmDefaults.videoWorkflow]
        const known = labWorkflows()
        const unknown = workflows.filter(w => !known.includes(w))
        if (unknown.length) throw new Error(`no clip workflow "${unknown[0]}" - ${known.join(', ')}`)
        const name = args.name ?? `lab-${versionStamp()}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
        if (!LAB_NAME.test(name)) throw new Error(`--name: lowercase letters, digits and "-", got "${name}"`)
        if (readLab(name)) throw new Error(`there is a lab "${name}" already - another --name`)
        return {input, name, targets: workflows.map(workflow => ({workflow}) as LabTarget)}
    } catch (e) {
        return log.usageError(message(e), usage)
    }
})()

const settings = await loadSettings(args.comfy ? {comfy: args.comfy} : {})
const all: LabTarget[] = args['per-server'] ? targets.flatMap(t => settings.comfy.map(server => ({...t, server: server.name}))) : targets
const entry = newLab(name, input, all)
log.section('LAB')
log.step('Input', styles.muted(`${input.seconds} s, ${input.quality}, seed ${entry.seed}`))
log.step('Targets', all.map(targetName).join(', '))
if (args['dry-run']) {
    saveSheet(entry)
    log.step('Dry run', styles.muted('the prompt and the sheet written, nothing rendered'))
    log.output(join(labDir(name), 'prompt.txt'))
    process.exit(0)
}
const dir = labDir(name)
saveSheet(entry)
lockProject(dir, name)
keepTimingsIn(dir)
keepLogIn(join(dir, 'logs', `${versionStamp()}.log`))
runEvent({type: 'jobs', kind: 'clip', ids: all.map(t => `lab-${targetName(t)}`)})
await runLab(entry, settings.comfy)
log.output(join(dir, 'compare.html'))
if (entry.results.some(r => !r.file)) process.exit(1)
