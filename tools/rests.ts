import {cli} from '../lib/cli.ts'
import {extraArgument} from '../lib/command-schema.ts'
// The instrument pauses (#1406) and solos (#1256) set by hand, as the shot panel of the workspace has them - CLI first:
// input/rests.txt, the same file and the same check. Without an option they are printed; --add puts a pause in (with --solo a
// solo), --remove takes one out by its number in the list. The next plan run plans the shots again with them; the story beats stay.
// usage: bun run rests <project-id> [--json | --add=<stem>:<from>-<to> [--solo] | --remove=<n>]
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {commandTarget} from '../lib/editor/preproduction.ts'
import {writeRests} from '../lib/editor/rests.ts'
import {parseMarks, readRests} from '../lib/rests.ts'
cli('rests')

const usage = 'usage: bun run rests <project-id> [--json | --add=<stem>:<from>-<to> [--solo] | --remove=<n>]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {json: {type: 'boolean', default: false}, add: {type: 'string'}, remove: {type: 'string'}, solo: {type: 'boolean', default: false}},
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const extra = extraArgument(positionals, ['a project id'])
if (extra) log.usageError(extra, usage)
const target = commandTarget(positionals[0], false)
if (typeof target === 'string') log.usageError(target, usage)
const t = target as Exclude<typeof target, string>
const rests = (() => {
    try {
        return readRests(t.dir)
    } catch (e) {
        return log.usageError((e as Error).message, usage)
    }
})()
const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

if (args.solo && args.add === undefined) log.usageError('--solo goes with --add', usage)
if (args.add !== undefined || args.remove !== undefined) {
    let next = rests
    if (args.add !== undefined) {
        // "bass:1:20-1:45" - the stem, then the time as a line of the file has it
        const [stem, ...span] = args.add.split(':')
        const added = (() => {
            try {
                return parseMarks(`${stem} ${span.join(':')}${args.solo ? ' solo' : ''}`)
            } catch (e) {
                return log.usageError((e as Error).message.replace('rests.txt line 1: ', '--add: '), usage)
            }
        })()
        next = [...next, ...added]
    }
    if (args.remove !== undefined) {
        const n = Number(args.remove)
        if (!Number.isInteger(n) || n < 1 || n > next.length) log.usageError(`--remove: no line ${args.remove} - the list has ${next.length}`, usage)
        next = next.filter((_, i) => i !== n - 1)
    }
    const result = await writeRests(t, next).catch((e: Error) => log.usageError(e.message, usage))
    if (!result.changed) log.success('the pauses and solos are the same - nothing changed')
    else {
        log.next(`bun index.ts ${t.id}`)
        log.success('saved in input/rests.txt - the next plan run plans the shots again with them')
    }
    process.exit(0)
}
if (args.json) console.log(JSON.stringify(rests, null, 2))
else if (!rests.length) log.info(styles.muted('no instrument pauses or solos set by hand'))
else rests.forEach((r, i) => log.step(String(i + 1), `${r.stem} ${time(r.start)}-${time(r.end)}${r.solo ? ' solo' : ''}`))
