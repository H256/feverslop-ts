import {existsSync} from 'node:fs'
import {basename, join, resolve} from 'node:path'
import {versionStamp} from '../lib/archive.ts'
import {probeVideo} from '../lib/assemble.ts'
import {cli} from '../lib/cli.ts'
import {parseCommand, usageOf} from '../lib/command-schema.ts'
import {filmDir, filmExists, filmIds} from '../lib/film/setup.ts'
import {lockProject} from '../lib/lock.ts'
import {keepLogIn, log} from '../lib/log.ts'
import {publicationCommand} from '../lib/postwork/commands.ts'
import {introFile, markerFile, postworkProblem} from '../lib/postwork/config.ts'
import {collectFacts, creditLines, fontFiles, projectTitle} from '../lib/postwork/credits.ts'
import {publicationSource, publicationVideo} from '../lib/postwork/publication.ts'
import {loadPostwork, type PostworkLayer} from '../lib/postwork/store.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import {beginRun} from '../lib/run-record-view.ts'
import {readSettingsFile} from '../lib/settings.ts'
import {noProject} from '../lib/usage.ts'
import {version} from '../package.json'

cli('publish-video')

const usage = usageOf(publicationCommand)
const args = (() => {
    try {
        return parseCommand(publicationCommand, Bun.argv.slice(2))
    } catch (e) {
        return log.usageError((e as Error).message, usage)
    }
})()
const [id] = args.positionals
const film = args.flag('film')
if (!id || !(film ? filmExists(id) : projectExists(id)))
    log.usageError(film ? noProject('film', id, filmIds()) : noProject('project', id, listProjects()), usage)
const dir = film ? filmDir(id!) : projectDir(id!)
const kind = film ? 'film' : 'music'

const {master, clip, edit} = await (async () => {
    try {
        const overrides: unknown = JSON.parse(args.text('settings') ?? '{}')
        const wrong = postworkProblem(overrides)
        if (wrong) throw Error(wrong)
        if (Object.keys(overrides as object).some(step => !['label', 'credits', 'intro'].includes(step)))
            throw Error('--settings takes label, credits and intro')
        const given = overrides as PostworkLayer
        const saved = await loadPostwork(dir)
        const label = {...saved.label, ...given.label}
        const intro = {...saved.intro, ...given.intro}
        const credits = {...saved.credits, ...given.credits}
        const master = publicationSource(dir, id!, args.text('from'))
        const clip = introFile(intro.file, dir)
        const sound = credits.end && credits.sound ? resolve(dir, credits.sound) : undefined
        if (sound && !existsSync(sound)) throw Error(`credits sound: no file ${sound}`)
        const facts = credits.end && credits.facts ? collectFacts(dir, {version, fallbackLlm: (await readSettingsFile()).llm?.model}) : undefined
        const lines = creditLines(credits, facts, {title: projectTitle(dir, kind, id!, credits.title), kind})
        const creditFiles = {
            ...fontFiles(credits.font, dir),
            marker: credits.opening && credits.marker ? markerFile(credits.marker, dir) : undefined,
            sound,
        }
        return {master, clip, edit: {label, marker: markerFile(label.marker, dir), intro, credits, lines, creditFiles}}
    } catch (e) {
        return log.usageError((e as Error).message, usage)
    }
})()

const info = await probeVideo(master)
log.step('Master', `${basename(master)} · ${info.width}×${info.height} · ${info.fps} fps`)
log.step('Intro', basename(clip))
if (args.flag('dry-run')) {
    log.step('Dry run', 'nothing written')
    process.exit(0)
}

lockProject(dir, id!)
keepLogIn(join(dir, 'logs', `${versionStamp()}.log`))
beginRun(dir, 'tools/publish-video.ts')
const done = await publicationVideo(master, clip, edit)
log.step('Saved', basename(done))
