import {noProject} from '../lib/usage.ts'
import {cli} from '../lib/cli.ts'
// How a music video tells its story (#1277): its delivery, what its rules make of the planned shots, and a change of it. The rules
// are applied by the next plan run; only the inserts they ask for are written by the language model.
// usage: bun run delivery <project-id> [--set=<delivery>|auto|none] [--json]
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {loadProjectConfig} from '../lib/config.ts'
import {applyRules, chosenDelivery, measure, readDelivery} from '../lib/delivery.ts'
import {beatSpots, editedShots} from '../lib/delivery-plan.ts'
import {applyDirectionOverlay} from '../lib/direction/service.ts'
import {writeConfig} from '../lib/editor/projectconfig.ts'
import {jsonOutput, log, styles} from '../lib/log.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import {type Project, shotActivityOf} from '../lib/project.ts'
import {asBeatShots} from '../lib/shot-plan.ts'
import {DELIVERIES, deliveryOf} from '../shared/deliveries.ts'
cli('delivery')

const usage = 'usage: bun run delivery <project-id> [--set=<delivery>|auto|none] [--json]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({args: Bun.argv.slice(2), allowPositionals: true, options: {set: {type: 'string'}}})
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const [id] = positionals
if (!id || positionals.length > 1 || !projectExists(id)) log.usageError(noProject('project', id, listProjects()), usage)
const dir = projectDir(id!)

if (args.set !== undefined) {
    const value = args.set === 'none' ? '' : args.set
    if (value && value !== 'auto' && !deliveryOf(value)) log.usageError(`--set: auto, none or ${DELIVERIES.map(d => d.id).join(', ')}`, usage)
    const result = await writeConfig({id: id!, dir, kind: 'music'}, {delivery: value})
    if (result.problems.length) log.usageError(result.problems.join('; '), usage)
    log.success(result.written ? `the delivery is ${value || 'none'}` : 'nothing changed')
    if (result.written) log.next(`bun index.ts ${id}`)
    process.exit(0)
}

const config = await loadProjectConfig(dir)
const record = readDelivery(dir)
const delivery = chosenDelivery(config.delivery, record)
const file = join(dir, 'project.json')
const stored = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Project) : ({} as Project)
const data = applyDirectionOverlay({id: id!, dir, kind: 'music'}, stored, {allowPending: true})
const plans = Object.fromEntries(Object.entries(data.shotMoments ?? {}).map(([beat, value]) => [beat, asBeatShots(value)]))

// what the rules come to on this plan - the choice of the code, whether or not the inserts are written yet
const predicted = (() => {
    const {timeline, mapping, beats, cast, music} = data
    if (!delivery || !timeline || !mapping || !beats || !cast || !music) return undefined
    const spots = beatSpots({
        slots: timeline.slots,
        mapping,
        beats,
        characters: cast.characters,
        music,
        propActivity: shotActivityOf(data),
        bandParts: data.bandParts,
        shotMoments: stored.shotMoments,
    })
    const result = applyRules(
        delivery,
        beats.map(b => b.id),
        plans,
        spots,
        editedShots(stored.shotMoments, plans),
    )
    for (const chosen of result.chosen) {
        const shot = result.plans[chosen.beat]!.shots[chosen.index]!
        result.plans[chosen.beat]!.shots[chosen.index] = {...shot, characters: [], people: undefined}
    }
    return {inserts: result.chosen.length, after: measure(result.plans)}
})()
const before = Object.keys(plans).length ? measure(plans) : undefined
// beats planned in the older form say only what happens, not who is in a shot: they count as without a face and no insert is chosen
const older = Object.values(data.shotMoments ?? {}).filter(value => Array.isArray(value)).length

if (jsonOutput()) log.json({setting: config.delivery, delivery: delivery?.id, reason: record.chosen?.reason, planned: before, applied: predicted})
else {
    log.step(
        'Delivery',
        delivery
            ? `${delivery.name} ${styles.muted(config.delivery === 'auto' ? `- chosen by the planner: ${record.chosen?.reason}` : `- ${delivery.about}`)}`
            : config.delivery === 'auto'
              ? 'the planner chooses on the next plan run'
              : 'none - the plan as written',
    )
    const line = (m: NonNullable<typeof before>) =>
        `${m.shots} shots, ${m.faceless} without a face (${Math.round((100 * m.faceless) / Math.max(1, m.shots))} %), ${m.sungWithSinger} with a singer on screen, ${m.cameras} cameras`
    if (before) log.step('Planned', line(before))
    if (older)
        log.warn(
            `${older} beat(s) are planned in an older form that does not say who is in a shot: counted as without a face, and the rules that need it do nothing there - bun index.ts ${id} --redo=shotMoments plans the shots again`,
        )
    if (predicted) log.step('Applied', `${line(predicted.after)} ${styles.muted(`- ${predicted.inserts} insert(s) to be written`)}`)
}
