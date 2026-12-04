import {cli} from '../lib/cli.ts'
import {extraArgument} from '../lib/command-schema.ts'
// The look of a music video or film, as the workspace's Look page has it - CLI first (#548): the look of the whole, and per character
// and place its look, description, background and floor plan. Without an option it is printed; --json prints it in the form --set
// takes back. A changed text is kept as written, what is written from it is written again for that one only; --again has the
// language model write characters or places anew. Nothing is rendered; the next plan run writes what is missing.
// --style writes input/style.txt (#1225): tags or a sentence, the next plan run writes the look of the whole from it.
// usage: bun run look <project-id> [--film] [--json | --set=look.json | --again=leo,location:hall | --style="noir, cyberpunk"]
import {existsSync, readFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {commandTarget, type LookChange, planCommand, readLook, writeLook, writeStyle} from '../lib/editor/preproduction.ts'
import {loadProjectConfig} from '../lib/config.ts'
import {styleFile} from '../lib/editor/preproduction/look.ts'
import {readInputFile} from '../lib/inputs.ts'
import {switchLook} from '../lib/look-change.ts'
import {lookOf, lookStyle, saveOwnLook} from '../lib/looks.ts'
cli('look')

const usage =
    'usage: bun run look <project-id> [--film] [--json | --set=look.json | --again=<character>,location:<place> | --style=<tags or a sentence> | --look=<id>|none | --save-as=<name>]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: {
                film: {type: 'boolean', default: false},
                json: {type: 'boolean', default: false},
                set: {type: 'string'},
                again: {type: 'string'},
                style: {type: 'string'},
                look: {type: 'string'},
                'save-as': {type: 'string'},
            },
        })
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
// a word more than it takes is said before any work (#938)
const extra = extraArgument(positionals, ['a project id'])
if (extra) log.usageError(extra, usage)
const target = commandTarget(positionals[0], args.film)
if (typeof target === 'string') log.usageError(target, usage)
const t = target as Exclude<typeof target, string>
// the chosen look (#1277): changed - what was planned stays, the look of the whole is written anew and the pictures are to be drawn again
if (args.look !== undefined) {
    if (t.kind === 'film') log.usageError('a look is chosen for a music video - a film has its style (--style=)', usage)
    const result = await switchLook(t, args.look === 'none' ? '' : args.look).catch((e: Error) => log.usageError(e.message, usage))
    if (!result.changed) log.success('the look is the same - nothing changed')
    else if (result.planned) {
        log.step('Look', args.look)
        log.next(`bun index.ts ${t.id} --render=images --again --restyle`)
        log.success('the look is changed: the look of the whole is written anew, what was planned stays - draw the pictures again in it')
    } else log.success('the look is saved - the plan run writes it')
    process.exit(0)
}
// "save as my look": the style of this project under a name of your own, in the library
if (args['save-as'] !== undefined) {
    const config = await loadProjectConfig(t.dir)
    const base = await lookOf(config.look)
    const saved = await saveOwnLook(args['save-as'], lookStyle(base, await readInputFile(styleFile(t.dir))), base).catch((e: Error) =>
        log.usageError(e.message, usage),
    )
    log.success(`saved as "${saved.name}" (--look=${saved.id}) in the library`)
    process.exit(0)
}
// before the look is asked for: a style can be set before there is one
if (args.style !== undefined) {
    const result = await writeStyle(t, args.style)
    if (!result.changed) log.success('the style is the same - nothing changed')
    else {
        log.step('Style', result.style || styles.muted('none - the look is chosen from the story'))
        if (readLook(t).lookBrief !== undefined) {
            log.next(planCommand(t, 'look'))
            log.info(styles.muted('then redraw the pictures in the new look: References, or --render=images --only=<ids> --again --restyle'))
        }
        log.success('the style is saved')
    }
    process.exit(0)
}
const look = readLook(t)
if (look.lookBrief === undefined)
    log.usageError(`no look yet - plan up to it: ${t.kind === 'film' ? 'bun film.ts' : 'bun index.ts'} ${t.id} --until=look`, usage)
const elements = [...look.characters, ...look.locations]

if (args.set !== undefined || args.again !== undefined) {
    let change: LookChange = {}
    if (args.set !== undefined) {
        if (!existsSync(args.set)) log.usageError(`no file ${args.set}`, usage)
        try {
            change = JSON.parse(readFileSync(args.set, 'utf8'))
        } catch (e) {
            log.usageError(`${args.set} is no JSON: ${(e as Error).message} - bun run look ${t.id} --json gives the form`, usage)
        }
    }
    // "leo" is the character or place of that id, "location:hall" or "character:leo" says which
    const again = (args.again ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
        .map(name => {
            const [kind, id] = name.includes(':') ? (name.split(':') as [string, string]) : [undefined, name]
            const found = elements.find(e => e.id === id && (!kind || e.kind === kind))
            if (!found) log.usageError(`no character or place "${name}" - the ids are: ${elements.map(e => e.id).join(', ')}`, usage)
            return {kind: found!.kind, id: found!.id}
        })
    const result = await writeLook(t, {...change, again: [...(change.again ?? []), ...again]})
    if (!result.changed) log.success('the look is the same - nothing changed')
    else {
        for (const line of result.remade) log.step('Written anew', `${line} ${styles.muted('- by the next plan run, the others keep theirs')}`)
        if (result.dropped.length)
            log.step('Dropped', `${result.dropped.join(', ')} ${styles.muted('- the next plan run makes them again, the language model only')}`)
        log.next(planCommand(t, 'look'))
        log.success('the look is saved')
    }
} else if (args.json) {
    const form = (e: (typeof elements)[number]) =>
        Object.fromEntries(
            Object.entries({kind: e.kind, id: e.id, look: e.look, description: e.description, anchors: e.anchors, layout: e.layout}).filter(
                ([, v]) => v !== undefined,
            ),
        )
    console.log(JSON.stringify({lookBrief: look.lookBrief, elements: elements.filter(e => !e.library).map(form)}, null, 2))
} else {
    log.step('Look', look.lookBrief!)
    for (const e of elements) {
        log.info(`\n${styles.name(e.id)} ${e.name}${e.library ? styles.muted(` - played by library:${e.library}, its texts are the library's`) : ''}`)
        for (const [label, text] of [
            ['look', e.look],
            ['description', e.description],
            ['background', e.anchors],
            ['floor plan', e.layout],
        ] as const) {
            if (text !== undefined) log.info(`   ${styles.muted(label.padEnd(12))} ${text}`)
        }
    }
    log.next(
        `bun run look ${t.id}${t.kind === 'film' ? ' --film' : ''} --json > look.json   (change it, then --set=look.json; or --again=<id> to have one written anew)`,
    )
}
