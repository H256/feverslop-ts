import {cli} from '../lib/cli.ts'
import {extraArgument} from '../lib/command-schema.ts'
// A music-video shot's own choice (#1411), as the workspace's shot panel makes it - CLI first: whether a guitar or bass player in a
// medium or close shot shows the striking hand. Kept in shot-choices.json of the project; without --striking-hand the project's
// config.strikingHand applies. The shot's clip prompt changes with it, so the clip counts as stale.
// usage: bun run shot-choice <project-id> [<beat-id>:shot<n>] [--striking-hand=hidden|shown|default]
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {commandTarget} from '../lib/editor/preproduction.ts'
import {writeShotChoiceOf} from '../lib/editor/choices.ts'
import {isStrikingHand, readShotChoices, SHOT_ID} from '../lib/shot-choices.ts'
cli('shot-choice')

const usage = 'usage: bun run shot-choice <project-id> [<beat-id>:shot<n>] [--striking-hand=hidden|shown|default]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({args: Bun.argv.slice(2), allowPositionals: true, options: {'striking-hand': {type: 'string'}}})
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const extra = extraArgument(positionals, ['a project id', 'a shot id'])
if (extra) log.usageError(extra, usage)
const target = commandTarget(positionals[0], false)
if (typeof target === 'string') log.usageError(target, usage)
const t = target as Exclude<typeof target, string>
const shot = positionals[1]
const hand = args['striking-hand']

if (!shot) {
    // no shot: every choice of the project
    const all = Object.entries(readShotChoices(t.dir))
    if (!all.length) log.step('Choices', 'none - every shot follows config.strikingHand')
    for (const [id, c] of all) log.step(id, `striking hand ${c.strikingHand}`)
} else {
    if (!SHOT_ID.test(shot)) log.usageError(`"${shot}" is no shot id - e.g. beat-09:shot2`, usage)
    if (hand === undefined) {
        log.step(shot, `striking hand ${readShotChoices(t.dir)[shot]?.strikingHand ?? 'as config.strikingHand says'}`)
    } else {
        if (hand !== 'default' && !isStrikingHand(hand)) log.usageError(`--striking-hand takes hidden, shown or default, not "${hand}"`, usage)
        await writeShotChoiceOf(t, shot, hand === 'default' ? null : {strikingHand: hand as 'hidden' | 'shown'})
        log.next(`bun index.ts ${t.id} --render=videos --refresh=clips   ${styles.muted('- the clip of this shot is stale now')}`)
        log.success(hand === 'default' ? `${shot} follows config.strikingHand again` : `${shot}: striking hand ${hand}`)
    }
}
