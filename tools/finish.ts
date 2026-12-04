import {noProject} from '../lib/usage.ts'
import {cli} from '../lib/cli.ts'
// The finish of a video that is there already (#1274, docs/postwork.md): colour and sound with ffmpeg, in seconds to minutes and
// without rendering a clip. Reads a joined final video and writes <name>-finished.mp4 next to it. What is asked is kept in the
// project (config.json "finish" and "postwork": {"mix": …}), so the next final video is finished the same way.
// usage: bun run finish <id> [--film] [--look=film] [--lut=x.cube] [--match-colour] [--fade-out=3] [--sound=file@sec] [--dry-run]
import {basename, join} from 'node:path'
import {parseCommand, usageOf} from '../lib/command-schema.ts'
import {loadProjectConfig} from '../lib/config.ts'
import {versionStamp} from '../lib/archive.ts'
import {filmDir, filmExists, filmIds} from '../lib/film/setup.ts'
import {loadFilmConfig} from '../lib/film/config.ts'
import {finishCopy} from '../lib/final-pass.ts'
import {changesPicture, type Finish, finishFilter, lutFile, type LookPreset} from '../lib/finish.ts'
import {lockProject} from '../lib/lock.ts'
import {keepLogIn, log, styles} from '../lib/log.ts'
import {finishCommand} from '../lib/postwork/commands.ts'
import type {MixSettings} from '../lib/postwork/config.ts'
import {askedFinish, clipSpans, finishSource, finishStill} from '../lib/postwork/finish-plan.ts'
import {saveFinish} from '../lib/postwork/finish-settings.ts'
import {changesSound, mixGraph, mixInputs} from '../lib/postwork/mix.ts'
import {loadPostwork, savePostwork, withOptions} from '../lib/postwork/store.ts'
import {probeVideo} from '../lib/assemble.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import {beginRun} from '../lib/run-record-view.ts'
cli('finish')

const usage = usageOf(finishCommand)
const args = (() => {
    try {
        return parseCommand(finishCommand, Bun.argv.slice(2))
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const [id] = args.positionals
const film = args.flag('film')
if (!id || !(film ? filmExists(id) : projectExists(id)))
    log.usageError(film ? noProject('film', id, filmIds()) : noProject('project', id, listProjects()), usage)
const dir = film ? filmDir(id!) : projectDir(id!)

const signed = (name: string) => {
    const text = args.text(name)
    if (text === undefined) return undefined
    if (!Number.isFinite(Number(text))) log.usageError(`--${name} must be a number, got "${text}"`, usage)
    return Number(text)
}
const match = args.switched('match-colour')
const picture: Partial<Finish> = {
    look: args.text('look') as LookPreset | undefined,
    lut: args.text('lut'),
    colorMatch: match === undefined ? undefined : match ? 0.5 : 0,
    exposure: signed('exposure'),
    contrast: args.number('contrast'),
    saturation: args.number('saturation'),
    temperature: signed('temperature'),
    vignette: args.number('vignette'),
    sharpen: args.number('sharpen'),
    grain: args.number('grain'),
}
const sound: Partial<MixSettings> = {
    musicVolume: args.number('music-volume'),
    clipVolume: args.number('clip-volume'),
    music: args.text('music'),
    musicOffset: args.number('music-offset'),
    fadeIn: args.number('fade-in'),
    fadeOut: args.number('fade-out'),
    duck: args.switched('duck'),
    sounds: args.list('sound'),
}
const given = (values: object) => Object.values(values).some(value => value !== undefined)

const asked = await (async () => {
    try {
        const config = film ? undefined : await loadProjectConfig(dir)
        const songAudio = !!config?.songAudio
        const finish = askedFinish((config ?? (await loadFilmConfig(dir))).finish, picture, {
            plain: args.flag('plain'),
            soundOnly: !given(picture) && given(sound),
        })
        const mix = withOptions('mix', (await loadPostwork(dir)).mix, sound)
        const source = finishSource(dir, id!, args.text('from'))
        // a film's clips are trimmed as they are joined: where they are is the assembly's to know, so nothing here is measured per clip
        const spans = film ? [] : await clipSpans(dir)
        lutFile(finish, dir)
        // what cannot be mixed is said before anything is written
        const probe = await probeVideo(source)
        const graph = changesSound(mix)
            ? mixGraph(mix, await mixInputs(source, mix, {dir, song: songAudio, spans, videoSeconds: probe.frames / probe.fps}))
            : undefined
        return {songAudio, finish, mix, source, spans, graph, seconds: probe.frames / probe.fps}
    } catch (e) {
        return log.usageError((e as Error).message, usage)
    }
})()
const {finish, source, spans, graph} = asked

log.step('From', basename(source))
if (film && finish.colorMatch > 0) log.warn('matching the clips of a film is done when it is joined (bun film.ts <id> --render=final) - this run leaves it out')
log.step('Picture', changesPicture(finish) ? styles.muted(finishFilter(finish)) : 'as it is')
log.step('Sound', graph ? styles.muted(`mixed${graph.files.length ? ` with ${graph.files.length} file(s)` : ''}`) : 'as it is')

if (args.number('still') !== undefined) {
    const at = args.number('still')!
    if (at < 0 || at > asked.seconds) log.usageError(`--still: a second of the video, 0 to ${asked.seconds.toFixed(1)}`, usage)
    const out = {before: join(dir, 'output', 'finish-before.jpg'), after: join(dir, 'output', 'finish-after.jpg')}
    await finishStill(source, finish, at, dir, out)
    log.output(out.before)
    log.output(out.after)
    process.exit(0)
}
if (args.flag('dry-run')) {
    if (graph) log.step('Audio filter', styles.muted(graph.graph))
    log.step('Dry run', styles.muted('nothing written'))
    process.exit(0)
}

lockProject(dir, id!)
keepLogIn(join(dir, 'logs', `${versionStamp()}.log`))
beginRun(dir, 'tools/finish.ts')
saveFinish(dir, finish)
if (given(sound)) await savePostwork('project', dir, 'mix', sound)
log.step('Kept', styles.muted('the finish and the sound in config.json - a new final video gets the same'))
const done = await finishCopy(source, finish, spans, {kind: film ? 'film' : 'music', songAudio: asked.songAudio})
log.step('Saved', `${basename(done)} ${styles.muted(`next to ${basename(source)}`)}`)
