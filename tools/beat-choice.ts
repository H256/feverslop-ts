import {cli} from '../lib/cli.ts'
import {extraArgument} from '../lib/command-schema.ts'
// Whether the band plays on screen in a beat of a music video (#1414): the story planner decides it per beat ("performance"),
// this overrides it - kept in beat-choices.json of the project. Without a beat: every beat with the planner's word, the choice and
// the share of band beats. The shots of a changed beat are planned again with the command it prints.
// usage: bun run beat-choice <project-id> [<beat-id>] [--performance=band|story|default]
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {log, styles} from '../lib/log.ts'
import {commandTarget} from '../lib/editor/preproduction.ts'
import {readBeatChoices, withBeatChoices} from '../lib/beat-choices.ts'
import {writeBeatChoiceOf} from '../lib/editor/choices.ts'
import type {StoryBeat} from '../lib/project.ts'
cli('beat-choice')

const usage = 'usage: bun run beat-choice <project-id> [<beat-id>] [--performance=band|story|default]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({args: Bun.argv.slice(2), allowPositionals: true, options: {performance: {type: 'string'}}})
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const extra = extraArgument(positionals, ['a project id', 'a beat id'])
if (extra) log.usageError(extra, usage)
const target = commandTarget(positionals[0], false)
if (typeof target === 'string') log.usageError(target, usage)
const t = target as Exclude<typeof target, string>
const planned: StoryBeat[] = (JSON.parse(readFileSync(join(t.dir, 'project.json'), 'utf8')) as {beats?: StoryBeat[]}).beats ?? []
if (!planned.length) log.usageError('the project has no beats yet - plan it first', usage)
const beatId = positionals[1]
const said = (p: boolean | undefined) => (p === false ? 'story' : p ? 'band' : 'not decided (band where heard)')

if (!beatId) {
    const choices = readBeatChoices(t.dir)
    const beats = withBeatChoices(planned, choices)
    for (const [i, b] of beats.entries())
        log.step(b.id, `${said(b.performance)}${choices[b.id] ? styles.muted(` - your choice, the planner said ${said(planned[i]!.performance)}`) : ''}`)
    const band = beats.filter(b => b.performance !== false).length
    log.step('Band beats', `${band} of ${beats.length}`)
} else {
    const beat = planned.find(b => b.id === beatId)
    if (!beat) log.usageError(`no beat "${beatId}" - the beats are ${planned.map(b => b.id).join(', ')}`, usage)
    const choice = args.performance
    if (choice === undefined) log.step(beatId, said(withBeatChoices([beat!], readBeatChoices(t.dir))[0]!.performance))
    else {
        if (!['band', 'story', 'default'].includes(choice)) log.usageError(`--performance takes band, story or default, not "${choice}"`, usage)
        await writeBeatChoiceOf(t, beatId, choice === 'default' ? null : choice === 'band')
        log.next(`bun index.ts ${t.id} --redo=shotMoments --beats=${beatId}   ${styles.muted('- plans the shots of this beat again')}`)
        log.success(choice === 'default' ? `${beatId} follows the planner again (${said(beat!.performance)})` : `${beatId}: ${choice}`)
    }
}
