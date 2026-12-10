import {lookOf, lookStyle, peopleRules} from './lib/looks.ts'
import {testedOn} from './shared/looks.ts'
import {noProject} from './lib/usage.ts'
import {cli} from './lib/cli.ts'
import {extraArgument, parseArgsOptions, usageArgs} from './lib/command-schema.ts'
import {planCommand} from './lib/pipeline-commands.ts'
import {toSlug} from './lib/slug.ts'
import {existsSync, mkdirSync, readdirSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {formatDuration, keepLogIn, log, runLogFile, runWarnings, setOutput, styles} from './lib/log.ts'
import {MUSIC_RENDER, readRunOptions} from './lib/run-options.ts'
import {renderAndAssemble} from './lib/pipeline/render-music.ts'
import {renderPictures} from './lib/pipeline/pictures.ts'
import {serverNames, sourceNote, startRenderer} from './lib/pipeline/render-steps.ts'
import {dryRun, redoReasons, sectionsChanged} from './lib/pipeline/dry-run.ts'
import {buildRequests} from './lib/pipeline/requests.ts'
import {planWan2gpPrompts} from './lib/pipeline/wan2gp-prompts.ts'
import {hearSong} from './lib/pipeline/song.ts'
import {planBeats, planMembers} from './lib/pipeline/beats.ts'
import {readBeatChoices, withBeatChoices} from './lib/beat-choices.ts'
import {planLook} from './lib/pipeline/look.ts'
import {planShots} from './lib/pipeline/plan-shots.ts'
import {chooseSingers} from './lib/pipeline/singers-choice.ts'
import {projectStatus} from './lib/status.ts'
import {keepTimingsIn, runTimings} from './lib/timings.ts'
import {ask, askJson, configureLlm, configureThinking} from './lib/llm.ts'
import {join} from 'node:path'
import {type Character, dropBeatPlans, type Location, ProjectStore, type PropStem, STEP_NAMES, type StepName} from './lib/project.ts'
import {unknownIds} from './lib/batch.ts'
import {directionNotTaken} from './lib/direction/service.ts'
import {readMake, writeMake} from './lib/route.ts'
import {lockProject} from './lib/lock.ts'
import {beginRun} from './lib/run-record-view.ts'
import {parseRests, RESTS_FILE, withoutRests} from './lib/rests.ts'
import {projectLyricSections, separateInstrumentStems, stemActivity, stemFramePower} from './lib/music.ts'
import {groupMemberId, pictureAsset} from './lib/compose.ts'
import {takeOwnDescription} from './lib/own-picture.ts'
import {type PictureJob, Renderer} from './lib/render.ts'
import {languageName, loadProjectConfig} from './lib/config.ts'
import {sungLines, withoutNoteLines} from './lib/lyrics.ts'
import {archiveFiles, versionStamp} from './lib/archive.ts'
import {clipRequestsDir, clipRequestsIn} from './lib/previous-output.ts'
import {writeGallery} from './lib/gallery.ts'
import {EXPORT_FORMATS} from './lib/timeline-export.ts'
import {formatTime, MAX_CLIP_SEC, maxClipFor} from './lib/frames.ts'
import {loadSettings} from './lib/settings.ts'
import {listProjects, projectExists, validProjectId} from './lib/project-setup.ts'
import * as clack from '@clack/prompts'
import {pictureProp, propMissing} from './lib/prop-check.ts'
import {continuityImpact, lostStems, ownSongOf, prepareContinuityReplan, projectInputs, songFileOf, readInputFile} from './lib/inputs.ts'
import {reviewed} from './lib/review.ts'
import {stopAfter} from './lib/stages.ts'
import {castFromLibrary, copyKey, finishCastingTexts} from './lib/casting.ts'
import {describeInitCast, initCastNote, missingError, missingFromCast, readInitCast, takeInitPictures} from './lib/init-cast.ts'
import {libraryDir} from './lib/library.ts'
import {type AssetKind} from './lib/asset-import.ts'
import {askLayers, meanDb, silentStem, STEM_NAMES, stemQuestion, withStems} from './lib/cast-stems.ts'
import {askStanding, holdersOf, withStanding} from './lib/cast-standing.ts'
import {castPrompt, songLyricsPrompt, songStylePrompt, storyPrompt, summaryPrompt} from './lib/prompts.ts'
import {messageOf} from './lib/text.ts'
import {castProps, propPictureJob} from './lib/props.ts'
cli('plan')

// the options of a plan run: lib/pipeline-commands.ts
const usage = `bun index.ts ${usageArgs(planCommand)}`
const {values: args, positionals} = (() => {
    try {
        return parseArgs({
            args: Bun.argv.slice(2),
            allowPositionals: true,
            options: parseArgsOptions(planCommand.options),
        })
    } catch (e) {
        return log.usageError(messageOf(e), usage)
    }
})()
// a word more than it takes is said before any work (#938)
const extra = extraArgument(positionals, ['a project id'])
if (extra) log.usageError(extra, usage)
setOutput({show: args.show.split(',').filter(Boolean)})
// the options of a run both pipelines take (lib/run-options.ts) - "song" is never part of --render=all, it has to be asked for
const {render, refresh, only, retake, until} = (() => {
    try {
        return readRunOptions(args, MUSIC_RENDER, !!(process.stdin.isTTY && process.stdout.isTTY), positionals[0])
    } catch (e) {
        return log.usageError(messageOf(e), usage)
    }
})()
if (args.trial && (render.size !== 1 || !render.has('videos') || only.size !== 1 || args.preview || retake || args.gallery))
    log.usageError('--trial needs --render=videos and exactly one --only clip', usage)
if (until && ([...render].some(r => r !== 'images') || args.retake || args.gallery || args.export || args['dry-run']))
    log.usageError(
        '--until plans up to a stage and stops - it goes with no --render (but --render=images with --until=look), --retake, --gallery, --export or --dry-run',
        usage,
    )
// the pictures of the cast and the places are there once the look is: rendered before the shots are planned (#540)
if (until && render.has('images') && until !== 'look')
    log.usageError('--until with --render=images is --until=look: the pictures are made from the look', usage)
const exportFormats = [
    ...new Set(
        args.export
            .split(',')
            .filter(Boolean)
            .flatMap(f => (f === 'all' ? [...EXPORT_FORMATS] : [f])),
    ),
]
const unknownFormats = exportFormats.filter(f => !(EXPORT_FORMATS as readonly string[]).includes(f))
if (unknownFormats.length) log.usageError(`--export: unknown "${unknownFormats.join(', ')}" - use ${EXPORT_FORMATS.join(', ')} or all`, usage)
const redoSteps = args.redo.split(',').filter(Boolean) as StepName[]
const unknownRedo = redoSteps.filter(s => !(STEP_NAMES as string[]).includes(s))
if (unknownRedo.length) log.usageError(`--redo: unknown step "${unknownRedo.join(', ')}" - use ${STEP_NAMES.join(', ')}`, usage)
// --beats=beat-05,beat-07 with --redo=shotMoments: only these beats are planned again, on the floor plans they have; the
// shots of the others (and the clips rendered from them) stay (#762)
const replanBeats = [...new Set(args.beats.split(',').filter(Boolean))]
if (replanBeats.length && !redoSteps.includes('shotMoments'))
    log.usageError('--beats goes with --redo=shotMoments: it names the beats whose shots are planned again', usage)
// without an id: the projects to pick from in a terminal, else the list of them in the usage error
const projectId = positionals[0] ?? (await pickProject())
if (!validProjectId(projectId))
    log.usageError(
        `"${projectId}" is not a project id - lowercase letters, digits and "-" only (it is the folder name in projects/ and part of the ComfyUI client id)`,
        usage,
    )
if (!projectExists(projectId)) {
    const existing = listProjects()
    log.usageError(noProject('project', projectId, existing), usage)
}
const project = new ProjectStore(projectId)
// before the load: a run that writes works from the state it read, so no other run may save in between
// --dry-run only reads: no lock, nothing saved
// a clip or picture that is not there is said now - before the run is begun, so a typo is no failed run - not after every cached step was replayed (#818). A run that plans again
// (--redo) can make other clips: the render checks them then
if (!redoSteps.length && (only.size || retake)) {
    const wrong = await unknownIds(project.dir, join(project.dir, 'output', 'assets.json'), {
        only: [...only],
        retake: retake?.clip,
        pictures: render.has('images'),
        clips: render.has('videos') || render.has('final'),
    })
    if (wrong) log.usageError(wrong, usage)
}
if (!args.gallery && !args['dry-run']) lockProject(project.dir, `project ${project.id}`)
await project.load()
if (args.trial && !args['dry-run']) writeMake(project.dir, {...readMake(project.dir), trialClip: [...only][0]!})
if (!args['dry-run']) keepTimingsIn(project.dir)
// everything this run prints, also into the project (the terminal may show less of it) - not for a run that only reads
if (!args.gallery && !args['dry-run']) {
    keepLogIn(join(project.dir, 'logs', `${versionStamp()}.log`))
    beginRun(project.dir, 'index.ts')
}
if (args.gallery) {
    const {file, counts} = await writeGallery(project.dir, project.id, project.data)
    log.step(
        'Gallery',
        `${file} ${styles.muted(
            Object.entries(counts)
                .map(([tab, n]) => `${tab}: ${n}`)
                .join(' · '),
        )}`,
    )
    process.exit(0)
}
// a dry run only says what would be redone (see dryRun below)
if (replanBeats.length) {
    const known = new Set((project.data.beats ?? []).map(b => b.id))
    const unknown = replanBeats.filter(id => !known.has(id))
    if (unknown.length)
        log.usageError(
            known.size
                ? `--beats: no beat "${unknown.join(', ')}" - the beats are ${[...known].join(', ')}`
                : '--beats: the project has no beats yet - plan it first',
            usage,
        )
}
// the steps named, but with --beats not shotMoments as a whole: just the shot plans of those beats go
const redoWhole = replanBeats.length ? redoSteps.filter(step => step !== 'shotMoments') : redoSteps

const readInput = (name: string) => readInputFile(project.input(name))

/////////// GET LYRICS, STORY IDEA, STYLE AND CONFIG
log.section(`FEVERSLOP TS · ${project.id}`)
const config = await loadProjectConfig(project.dir)
// a continuing clip with context frames is rendered longer at its head - the clips are planned that much shorter (maxClipFor)
const maxClipSec = maxClipFor(MAX_CLIP_SEC, config.contextFrames, config.continuity)
const continuityChange = continuityImpact(project.data, config)
const timelineOutdated = continuityChange.recut
// --beats keeps the other beats' shots: a run that plans every shot again anyway (a changed setting or input, --redo of a step
// before the shots) is stopped before it changes anything, with the reason - it would not do what was asked (#762)
if (replanBeats.length && project.data.shotMoments) {
    const reasons = await redoReasons({project, config, readInput, redoWhole, timelineOutdated})
    const sweeping = reasons.filter(([, steps]) => project.redoneBy(steps).includes('shotMoments')).map(([why]) => why)
    if (sweeping.length)
        log.usageError(
            `--beats cannot keep the other beats: ${sweeping.join(', ')} - that plans the shots of every beat again. ` +
                'Undo that change (e.g. set "continuity" in config.json back to what the project was planned with), or plan every beat again without --beats.',
            usage,
        )
}
if (!args['dry-run']) {
    for (const step of redoWhole) project.invalidate(step)
    if (timelineOutdated) {
        log.step('Changed clip limit', styles.muted('an existing clip exceeds the new limit - cutting the song again'))
        project.invalidate('timeline')
    }
    if (replanBeats.length && project.data.shotMoments) {
        dropBeatPlans(project.data, replanBeats)
        log.step('Redo', `${styles.name('shotMoments')} ${styles.muted(`of ${replanBeats.join(', ')}`)}`)
    }
}
const settings = await loadSettings({
    projectModel: config.llm.model,
    llmUrl: args['llm-url'],
    llmApiKey: args['llm-key'],
    llmModel: args['llm-model'],
    llmParallel: args['llm-parallel'],
    comfy: args.comfy,
})
configureLlm(settings.llm)
configureThinking(config.llm.thinking)
// your own picture as the anchor: its description first - the clips and its sheet are planned from it (lib/own-picture.ts)
if (args['picture-anchor'] && !args['dry-run']) {
    if (!existsSync(args['picture-anchor'])) log.usageError(`--picture-anchor: no file ${args['picture-anchor']}`, usage)
    await takeOwnDescription(project.data, () => project.save(), [...only][0]!, {
        text: args['picture-description'] ? await Bun.file(args['picture-description']).text() : undefined,
        describeFrom: args['describe-picture'] ? args['picture-anchor'] : undefined,
    })
}
// where a setting comes from: (settings), (project), (env), (flag), (default)
// the model itself is checked on the first LLM call - a fully cached project needs no server
log.step(
    'LLM',
    settings.llm.url
        ? `${settings.llm.url} ${sourceNote(settings.sources.llmUrl)} · ${settings.llm.model ? `${styles.name(settings.llm.model)} ${sourceNote(settings.sources.llmModel)}` : styles.muted('the only model on the server')}`
        : styles.muted('none configured - fine while every step is cached, else run: bun run setup llm'),
)
// a picture set at init without a description gets one now - the story is told around it (#1252)
if (!args['dry-run']) await describeInitCast(project.dir)
if (args['dry-run']) {
    await dryRun({project, config, readInput, redoWhole, timelineOutdated, settings, args, render, refresh, only, replanBeats})
    process.exit(0)
}
const language = languageName(config.lyricsLanguage)!
// --render=song always writes wav (see Renderer.renderSong); a hand-supplied song can be wav, mp3 or flac
const generatedSongFile = project.input('song.wav')

////////// WRITING & GENERATING THE SONG - only with --render=song
const idea = await readInput('idea.txt')
const musicStyleInput = await readInput('music-style.txt')
const lyricsBeforeSong = await readInput('lyrics.txt')
// the style written for the song in this run
let songStyleWritten: string | undefined
const ownSong = render.has('song') ? ownSongOf(project.dir) : undefined
if (ownSong) log.warn(`${ownSong} is your own song - it is kept. To have one generated, move it out of input/ and run --render=song again`)
else if (render.has('song')) {
    // lyrics of your own are set to music as they are - an idea is only needed to have the LLM write them
    if (!idea && !lyricsBeforeSong) throw new Error('--render=song needs a song idea in input/idea.txt or lyrics of your own in input/lyrics.txt')

    // A hand-edit (or a deletion) of idea.txt/music-style.txt/lyrics.txt or a new singerVoice since the last run needs a
    // new style this run already - read-only, so the fingerprints it compares against are only recorded once, by the main
    // syncInputs() call further down, once this run's final lyrics.txt content is known.
    // the inputs that redo the style are listed in lib/inputs.ts, compared as syncInputs compares them (#1150)
    if (project.changedInputs(await projectInputs(project.dir, config)).some(c => c.steps.includes('songStyle'))) project.invalidate('songStyle')

    // LYRICS - generated once from idea.txt; once lyrics.txt exists it's a plain input like story-idea.txt, never
    // auto-rewritten - delete it (or hand-correct it) to get it touched again.
    const lyricsExisted = existsSync(project.input('lyrics.txt'))
    if (!lyricsExisted) {
        log.section('1 · WRITING THE LYRICS')
        const generatedLyrics = await ask(
            songLyricsPrompt(idea, language, config.songDuration === -1 ? undefined : config.songDuration, config.singerVoice, musicStyleInput),
        )
        log.box('Lyrics', generatedLyrics)
        await Bun.write(project.input('lyrics.txt'), generatedLyrics)
        project.invalidate('songStyle') // fresh lyrics need a style written to match them
    }
    const songLyrics = await readInput('lyrics.txt')

    // STYLE - redone whenever the lyrics or music-style.txt changed since the style currently cached was written
    const styleWasCached = project.data.songStyle !== undefined
    const songStyle = await project.step('songStyle', '1a · WRITING THE MUSICAL STYLE', () =>
        ask(songStylePrompt(songLyrics, musicStyleInput, language, config.singerVoice)),
    )
    log.box('Style', songStyle)
    songStyleWritten = songStyle
    if (!existsSync(project.input('music-style.txt'))) await Bun.write(project.input('music-style.txt'), songStyle)

    // AUDIO - only rendered again if the lyrics or the style actually changed this run, or there is none yet
    if (lyricsExisted && styleWasCached && existsSync(generatedSongFile)) {
        log.step('Song', styles.muted('input/song.wav is up to date - delete lyrics.txt, edit music-style.txt, or --redo=songStyle, to generate a new one'))
    } else {
        log.section('1b · GENERATING THE SONG AUDIO')
        if (existsSync(generatedSongFile)) {
            archiveFiles(project.dir, `song-${versionStamp()}`, ['input/song.wav'])
            log.step('Redo', styles.muted('song.wav - the lyrics or style changed'))
        }
        using songRenderer = new Renderer(project.id, project.dir, config, settings.comfy)
        await songRenderer.renderSong({style: songStyle, lyrics: songLyrics}, generatedSongFile)
    }
}

// the song a user supplies by hand can be song.wav, song.mp3 or song.flac in input/ - a generated one (above) is always wav
const songFile = songFileOf(project.dir)

// re-read: the song block above may have just written lyrics.txt/music-style.txt for the first time
const lyrics = withoutNoteLines(await readInput('lyrics.txt'))
const storyIdea = await readInput('story-idea.txt')
// the look chosen (#1277, config.json "look") with the free text of input/style.txt on top
const look = await lookOf(config.look)
const style = lookStyle(look, await readInput('style.txt'))
if (look && !testedOn(look, config.videoWorkflow))
    log.warn(`the look "${look.name}" has not been tested on ${config.videoWorkflow} - bun run looks tested ${look.id} ${config.videoWorkflow} once it holds`)
// No style.txt: the look brief chooses the look from the story, live action unless the story asks otherwise (#1225).
const lyricSections = projectLyricSections(
    lyrics,
    project.data.music?.sections.map(s => s.label),
)
log.step('Lyrics', lyrics ? styles.muted(`${lyricSections.length} sections: ${lyricSections.map(s => s.label).join(' · ')}`) : styles.muted('(none)'))
log.step('Story idea', storyIdea || styles.muted('(none)'))
log.step('Style', style || styles.muted('(none - the look is designed from the story)'))
log.step('Max clip length', `${maxClipSec}s`)
log.step(
    'Mode',
    config.singers.length
        ? `performance - ${config.singers[0] === 'auto' ? 'the LLM picks the singer' : `${config.singers.join(', ')} sing${config.singers.length > 1 ? '' : 's'}`} (${language})`
        : `clip - the song is the soundtrack${config.alignLyrics ? ', lyrics aligned' : ''} ${styles.muted('(set "singers" in config.json to let characters sing)')}`,
)
if (config.alignLyrics && sungLines(lyricSections).length === 0)
    throw new Error('Aligning the lyrics needs sung lines in input/lyrics.txt - without lyrics, remove "singers" from config.json (clip mode)')
if (!lyrics && !storyIdea) throw new Error('Neither lyrics nor a story idea given - add input/lyrics.txt or input/story-idea.txt')
// a run that renders clips stops for direction not taken yet - at the start, not after the planning (#801): the clips would be
// rendered without it. A run that only plans builds the prompts without it and says so
if (render.has('videos') && project.data.shotMoments) {
    const open = directionNotTaken({id: project.id, dir: project.dir, kind: 'music'}, project.data)
    if (open.length)
        throw new Error(
            `Direction needs review before clips are rendered: preview and take ${open.length === 1 ? 'this instruction' : `these ${open.length} instructions`} on the Direction page (bun run direction ${project.id} --preview, then --take), or remove ${open.length === 1 ? 'it' : 'them'}:\n${open.map(line => `  - ${line}`).join('\n')}`,
        )
}

// an edited input redoes the steps built on it - the inputs and the steps they redo are listed in lib/inputs.ts
const trackedInputs = await projectInputs(project.dir, config)
const changedContinuityBeats = continuityImpact(project.data, config).beats
const fullReplan = project.redoneBy(project.changedInputs(trackedInputs).flatMap(({steps}) => steps)).includes('shotMoments')
if (changedContinuityBeats.length && !fullReplan) {
    prepareContinuityReplan(project.data, changedContinuityBeats)
    log.step('Changed continuity', styles.muted(`replanning the blocking and shots of ${changedContinuityBeats.join(', ')}`))
}
await project.syncInputs(trackedInputs)
// the style was written from these inputs in this run: the sync above took it for the old one and dropped it, and the next
// --render=song would have rendered the song again
if (songStyleWritten !== undefined) {
    project.data.songStyle = songStyleWritten
    await project.save()
}
// the song alone is a run of its own: it is listened to before anything is planned from it
if (render.size === 1 && render.has('song') && !exportFormats.length) {
    log.info(`${styles.label('▸ Stopped')} ${styles.muted('after the song - listen to it, the next run plans from it')}`)
    log.next(`bun index.ts ${projectId}`)
    process.exit(0)
}
// the sections are named after the lyrics tags; a stem file that is gone is separated again - the same rules as the dry run's
if (sectionsChanged(project.data.music, lyricSections)) project.invalidate('music')
for (const step of lostStems(project)) project.invalidate(step)

// the song heard: its sections and energy, the stems, the lyrics aligned to the vocals (lib/pipeline/song.ts)
const {music, stems, lyricsTiming} = await hearSong({project, config, songFile, lyrics, lyricSections, language, idea})

////////// CRAFT A STORY FOR THE LYRICS
const storyBase = await reviewed(
    project,
    args.review,
    'story',
    () =>
        project.step('story', '3 · CRAFTING THE STORY', async () =>
            ask(storyPrompt(lyrics, storyIdea + (await initCastNote(project.dir, await libraryDir())), config.singerVoice)),
        ),
    story => log.box('Story', story),
)
if (storyBase === 'NO STORY') throw new Error('Neither lyrics nor a story idea given')

////////// SUMMARIZE THE STORY
const storySummary = await project.step('summary', '4 · SUMMARIZING THE STORY', () => ask(summaryPrompt(storyBase)))
log.box('Summary', storySummary)
stopAfter(until, 'story', project.file, `bun index.ts ${projectId}`)

////////// EXTRACT LOCATIONS AND CHARACTERS
const cast = await reviewed(
    project,
    args.review,
    'cast',
    () =>
        project.step('cast', '5 · EXTRACTING CHARACTERS & LOCATIONS', async () => {
            const extracted = await askJson<{
                characters: (Omit<Character, 'id' | 'propCarried'> & {propStem?: string; propCarried?: boolean})[]
                locations: Omit<Location, 'id'>[]
            }>(castPrompt(storyBase, config.singerVoice))
            // a player of the band left without a layer of the song (#1085): where others have one, those who carry something are asked once more
            const {players, candidates} = stemQuestion(extracted.characters)
            if (candidates.length)
                try {
                    const layers = await askLayers(players, candidates)
                    extracted.characters = withStems(extracted.characters, layers, candidates)
                    // who was asked is kept, also when the answer is "none": the cast page shows the question only to those who were not
                    project.data.castLayersAsked = candidates.map(c => c.name)
                    const given = extracted.characters.filter(c => candidates.some(a => a.name === c.name) && c.propStem)
                    if (given.length) log.step('Layers', styles.muted(given.map(c => `${c.name}: ${c.propStem}`).join(', ')))
                } catch (error) {
                    log.warn(`the layer of the song of ${candidates.map(c => c.name).join(', ')} could not be asked: ${messageOf(error)}`)
                }
            // whether a prop is carried or stands, asked once more by itself (lib/cast-standing.ts): the long answer got a drum kit carried
            const holders = holdersOf(extracted.characters)
            if (holders.length)
                try {
                    const before = extracted.characters
                    extracted.characters = withStanding(
                        extracted.characters,
                        await askStanding(
                            holders,
                            extracted.locations.map(l => l.name),
                        ),
                    )
                    const changed = extracted.characters.filter((c, n) => (c.propCarried === false) !== (before[n]!.propCarried === false))
                    if (changed.length)
                        log.step(
                            'Props',
                            styles.muted(changed.map(c => `${c.name}: ${c.prop} ${c.propCarried === false ? 'stands' : 'is carried'}`).join(', ')),
                        )
                } catch (error) {
                    log.warn(`whether the props of ${holders.map(c => c.name).join(', ')} are carried could not be asked: ${messageOf(error)}`)
                }
            const stemNames = new Set<string>(STEM_NAMES)
            const takenCharacters = new Set<string>()
            const takenLocations = new Set<string>()
            const uniqueId = (base: string, taken: Set<string>) => {
                let id = base
                for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
                taken.add(id)
                return id
            }
            const locations = extracted.locations.map(l => ({...l, id: uniqueId(toSlug(l.name), takenLocations)}))
            // the place a prop stands in, by the name the answer gives it - the only place when there is just one
            const placeOf = (name: string | undefined) =>
                locations.find(l => l.name === name || l.id === toSlug(name ?? ''))?.id ?? (locations.length === 1 ? locations[0]!.id : undefined)
            return {
                // "A B" and "A-B" give the same slug: a second one gets its own id instead of overwriting the first one's look
                characters: extracted.characters.map(c => ({
                    id: uniqueId(toSlug(c.name), takenCharacters),
                    name: c.name,
                    role: c.role,
                    ...(c.isGroup === true ? {isGroup: true} : {}),
                    ...(c.isGroup === true && c.alike === true ? {alike: true} : {}),
                    // only when it is not hands - a project planned before keeps hands for everybody
                    ...(c.hands?.trim() && c.hands.trim().toLowerCase() !== 'hands' ? {hands: c.hands.trim()} : {}),
                    ...(c.prop ? {prop: c.prop} : {}),
                    ...(c.prop && c.propStem && stemNames.has(c.propStem) ? {propStem: c.propStem as PropStem} : {}),
                    ...(c.prop && c.propCarried === false
                        ? {
                              propCarried: false as const,
                              ...(c.propInHand ? {propInHand: c.propInHand} : {}),
                              ...(placeOf(c.propPlace) ? {propPlace: placeOf(c.propPlace)} : {}),
                          }
                        : {}),
                })),
                locations,
            }
        }),
    cast => {
        log.step('Characters', styles.muted(`(${cast.characters.length})`))
        for (const c of cast.characters)
            log.line(
                `   ${styles.name(c.id)} ${styles.muted('—')} ${c.role}${c.prop ? styles.muted(` · ${c.prop}${c.propStem ? ` (${c.propStem})` : ''}${c.propCarried === false ? ` - stands in ${c.propPlace ?? '?'}${c.propInHand ? `, in hand: ${c.propInHand}` : ''}` : ''}`) : ''}`,
            )
        log.step('Locations', styles.muted(`(${cast.locations.length})`))
        for (const l of cast.locations) log.line(`   ${styles.name(l.id)}`)
    },
)

// the people and places set at init (#1252) must be in the cast - the story was told around them
{
    const missing = missingFromCast(readInitCast(project.dir), cast)
    if (missing.length) throw missingError(missing, `bun index.ts ${projectId} --redo=story tells it again`)
}

////////// CASTING - who plays each role and which picture each place has: the project's own or a library asset
// (casting.json, written once here and then only read - lib/casting.ts). A library asset is copied into the project, so
// the project stays complete without the library; its texts stand in for the look and description steps below.
const casting = await castFromLibrary({
    dir: project.dir,
    cast,
    library: await libraryDir(),
    copies: project.data.castingCopies,
    again: kind =>
        `its look and description were the library's: bun index.ts ${projectId} --redo=${kind === 'character' ? 'characterLooks' : 'locationLooks'} makes them anew`,
})
const castLibrary = casting.assets
const casted = (kind: AssetKind, id: string) => castLibrary.get(copyKey(kind, id))
{
    if (Object.keys(casting.copies).length) project.data.castingCopies = casting.copies
    else delete project.data.castingCopies
    if (casting.changed) await project.save()
    // the picture fits the role? the prop the role has is named in the asset's description
    for (const entry of casting.entries.filter(e => e.kind === 'character')) {
        const role = cast.characters.find(c => c.id === entry.id)!
        const shown = config.propPictures ? undefined : pictureProp(role)
        const asset = casted('character', entry.id)
        if (shown && asset && propMissing(asset.description, shown))
            log.warn(`${entry.id}: library:${entry.libraryId} does not name the role's prop "${shown}" - the clips may show the picture's prop, or none`)
    }
}

////////// THE PROPS AS THINGS OF THEIR OWN - config.propPictures: each character's prop gets a picture, laid into the clips its owner
// is in (#944). Built by code from the cast's prop words, no question to the language model
const props =
    config.propPictures && cast.characters.some(c => c.prop) ? await project.step('props', '5d · NAMING THE PROPS', async () => castProps(cast.characters)) : {}
for (const [owner, prop] of Object.entries(props))
    log.step(prop.id, styles.muted(`${prop.description} - of ${cast.characters.find(c => c.id === owner)?.name ?? owner}`))

////////// DETECTING INSTRUMENT ACTIVITY - band scenes only: needs stems and at least one character with a propStem
const neededStems = [...new Set(cast.characters.map(c => c.propStem).filter((s): s is PropStem => Boolean(s)))]
const neededInstrumentStems = neededStems.filter((s): s is 'guitar' | 'piano' => s === 'guitar' || s === 'piano')

// guitar/piano come with the stems since every song is separated into six - a project separated before has only the four
// htdemucs_ft ones, and a second, narrower htdemucs_6s pass gets just those two, on top of (never overwriting) the others
const instrumentStems =
    stems && neededInstrumentStems.length && neededInstrumentStems.some(name => !stems[name])
        ? await project.step('instrumentStems', '5a · SEPARATING GUITAR/PIANO', async () => {
              log.step('Separating', styles.muted(`${songFile} with demucs htdemucs_6s (${neededInstrumentStems.join(', ')} only)`))
              return separateInstrumentStems(songFile, project.dir, neededInstrumentStems)
          })
        : undefined
if (instrumentStems) log.step('Stems', styles.muted(Object.values(instrumentStems).join(' · ')))

const allStems = {...stems, ...instrumentStems}
// every stem's absolute path, plus a "song" fallback (the whole, unseparated song) for the clip-mode anchor
// track lib/compose.ts falls back to when stemsAvailable is false (see buildClipRequests below)
const stemFiles: Record<string, string> = {
    ...Object.fromEntries(Object.entries(allStems).map(([stem, file]) => [stem, join(project.dir, file)])),
    song: songFile,
}
const propActivity =
    stems && neededStems.length
        ? await project.step('propActivity', '5c · DETECTING INSTRUMENT ACTIVITY', async () => {
              // the stems are decoded side by side - local ffmpeg runs, in the order of the stems in project.json
              const measured = neededStems.flatMap(stemName => {
                  const stemFile = allStems[stemName]
                  if (!stemFile) return []
                  log.step('Analyzing', styles.muted(stemFile))
                  return [[stemName, stemActivity(join(project.dir, stemFile), music.bpm)] as const]
              })
              const result: NonNullable<typeof project.data.propActivity> = {}
              for (const [stemName, activity] of measured) result[stemName] = await activity
              // a player on a near-silent melodic layer is never heard - every shot of them is flagged later (#1261)
              const db: Partial<Record<PropStem, number>> = {}
              for (const stemName of ['other', 'piano', 'guitar'] as const)
                  if (allStems[stemName]) db[stemName] = meanDb(await stemFramePower(join(project.dir, allStems[stemName]!)))
              for (const c of cast.characters.filter(c => c.propStem)) {
                  const louder = silentStem(c.propStem!, db)
                  if (louder)
                      log.warn(
                          `${c.name}'s ${c.prop} is bound to the ${c.propStem} layer, which is near silent (${db[c.propStem!]!.toFixed(0)} dB) while ${louder} is heard (${db[louder]!.toFixed(0)} dB) - the instrument may be in ${louder}: change its layer on the cast page, or propStem in project.json, then --redo=propActivity`,
                      )
              }
              return result
          })
        : undefined
if (propActivity)
    for (const [stemName, ranges] of Object.entries(propActivity))
        log.step(
            'Activity',
            styles.muted(`${stemName}: ${ranges!.length} range(s), ${ranges!.reduce((sum, r) => sum + r.end - r.start, 0).toFixed(0)} s active`),
        )
else if (neededStems.length)
    log.warn(
        `${neededStems.length} character(s) have an audible instrument prop, but stems weren't separated (set "alignLyrics": true in config.json) - instruments will be shown playing throughout`,
    )

////////// CHOOSING THE SINGERS - performance mode only
const singing = config.singers.length
    ? await project.step('singing', '5b · CHOOSING THE SINGERS', () => chooseSingers(config.singers, {cast, config, lyricSections, lyrics, storySummary}))
    : undefined
if (singing) {
    const nameOf = (id: string) => cast.characters.find(c => c.id === id)?.name ?? id
    log.step('Singers', singing.singers.map(id => styles.name(nameOf(id))).join(', '))
    if (singing.singers.length > 1) {
        for (const line of singing.lines)
            log.line(
                `   ${styles.muted(
                    line.singers
                        .map(nameOf)
                        .join(line.parts ? ' / ' : ' + ')
                        .padEnd(24),
                )} ${line.text}`,
            )
    }
}

stopAfter(until, 'cast', project.file, `bun index.ts ${projectId}`)

// the beats of the story along the song, the members of a group, the clips of the song (lib/pipeline/beats.ts)
const {beats: plannedBeats, timeline} = await planBeats({
    project,
    config,
    args,
    maxClipSec,
    music,
    lyrics,
    lyricSections,
    lyricsTiming,
    propActivity,
    singing,
    storyBase,
    cast,
})
// the user's own choice of the beats with the band on screen (bun run beat-choice, #1414) over the planner's
const beats = withBeatChoices(plannedBeats, readBeatChoices(project.dir))

// only the characters and places the beats use get a look, a description, a layout and a picture - the story invents more (#1286);
// a singer is on screen while singing, also where a beat forgot them
const shown = {
    characters: [...new Set([...beats.flatMap(b => b.characterIds), ...(singing?.singers ?? [])])],
    locations: [...new Set(beats.map(b => b.locationId))],
}

// the look of the whole, of the cast and of the places (lib/pipeline/look.ts)
const {lookBrief, characterLooks, characterDescriptions, locationLooks, locationDescriptions, locationAnchors, locationLayouts} = await planLook({
    project,
    args,
    style,
    peopleRules: peopleRules(look),
    storySummary,
    cast,
    castLibrary,
    propPictures: config.propPictures,
    singers: singing?.singers ?? [],
    shown,
})
if (finishCastingTexts(casting.copies)) await project.save()

// the user's own pictures set at init become their anchors (#1252)
await takeInitPictures(project.dir, config.sequenceSheets, pictureAsset)

/**
 * The pictures the requests expect, with the Krea 2 prompt to generate each one - a group character (memberCounts[c.id] > 1)
 * gets one job per member instead of one shared job, see groupMemberId. Only the characters and places the beats show.
 */
function pictureJobs(
    memberCounts: Record<string, number>,
    lookVariants: Record<string, string[]>,
    descriptionVariants: Record<string, string[]>,
): PictureJob[] {
    return [
        ...cast.locations
            .filter(l => shown.locations.includes(l.id))
            .map(l => ({
                kind: 'location' as const,
                id: l.id,
                file: pictureAsset('location', l.id),
                name: l.name,
                prompt: locationLooks[l.id] ?? '',
                description: locationDescriptions[l.id] ?? '',
            })),
        ...cast.characters
            .filter(c => shown.characters.includes(c.id))
            .flatMap(c => {
                const count = memberCounts[c.id] ?? 1
                const looks = lookVariants[c.id] ?? [characterLooks[c.id] ?? '']
                const descriptions = descriptionVariants[c.id] ?? [characterDescriptions[c.id] ?? '']
                return Array.from({length: count}, (_, i) => {
                    const id = count > 1 ? groupMemberId(c.id, i) : c.id
                    return {
                        kind: 'character' as const,
                        id,
                        file: pictureAsset('character', id),
                        name: c.name,
                        prompt: looks[i] ?? looks[0] ?? '',
                        description: descriptions[i] ?? descriptions[0] ?? '',
                        ...(c.hands && c.hands.trim().toLowerCase() !== 'hands' ? {hands: c.hands.trim()} : {}),
                    }
                })
            }),
        // config.propPictures: one plain picture per prop, no sheet (#944)
        ...Object.values(props).map(prop => propPictureJob(prop, lookBrief)),
    ]
}

// the members of a group: how many the beats show at once, each with a look of their own (lib/pipeline/beats.ts)
const {memberCounts, characterLookVariants, characterDescriptionVariants} = await planMembers({
    project,
    config,
    cast,
    beats,
    lookBrief,
    characterLooks,
    characterDescriptions,
})

if (until === 'look') {
    // the casting photos: every character and place the beats show, as the look describes them, before the shots - a group with
    // each member the beats show at once
    const lookPictures = pictureJobs(memberCounts, characterLookVariants, characterDescriptionVariants)
    // a plan with clips has its own list, with the group members: it stays until the shots are planned again
    if (!existsSync(clipRequestsDir(project.dir)) || !readdirSync(clipRequestsDir(project.dir)).some(f => f.endsWith('.json'))) {
        mkdirSync(join(project.dir, 'output'), {recursive: true})
        await Bun.write(join(project.dir, 'output', 'assets.json'), JSON.stringify(lookPictures, null, 2))
    }
    if (render.has('images')) {
        using renderer = new Renderer(project.id, project.dir, config, settings.comfy)
        log.section('8e · RENDERING THE CAST AND THE PLACES')
        await startRenderer(renderer, settings, {refresh, again: args.again, retake, pictureAnchor: args['picture-anchor']})
        await renderPictures(renderer, lookPictures, {
            dir: project.dir,
            config,
            servers: serverNames(settings),
            render,
            only,
            args,
            look: lookBrief,
        })
    } else
        log.step('Pictures', `${lookPictures.length} ${styles.muted(`- render them before the shots: bun index.ts ${projectId} --until=look --render=images`)}`)
}
stopAfter(until, 'look', project.file, `bun index.ts ${projectId}`)

// the activity the shots are cut and planned by, measured as they are planned (#1115): a project with a plan of its shots - or of
// some, kept while the others are planned again - keeps the activity they were cut by, so its cuts and its plan stay together
const plannedShots = project.data.shotMoments !== undefined || project.data.partials?.shotMoments !== undefined
const shotActivity =
    propActivity && (project.data.shotActivity !== undefined || !plannedShots)
        ? await project.step('shotActivity', '5e · MEASURING THE ACTIVITY FOR THE SHOTS', async () => {
              // the stems the props were measured from are decoded once a run (stemFramePower): this costs no second decode
              const measured = (Object.keys(propActivity) as (keyof typeof propActivity)[]).map(stemName => {
                  const stemFile = allStems[stemName]
                  return [stemName, stemFile ? stemActivity(join(project.dir, stemFile), music.bpm) : propActivity[stemName]] as const
              })
              const result: NonNullable<typeof project.data.shotActivity> = {}
              for (const [stemName, activity] of measured) result[stemName] = await activity
              // the pauses set by hand (#1406) are cut out here: the shots and the clips read this, the story beats do not
              return withoutRests(result, parseRests(await readInput(RESTS_FILE)))
          })
        : propActivity

// the shots: the story matched to the clips, blocked and planned beat by beat, the direction kept (lib/pipeline/plan-shots.ts)
const {clipSlots, mapping, locationView, directedPlan, shotViews} = await planShots({
    project,
    config,
    args,
    render,
    music,
    timeline,
    lyricsTiming,
    lyrics,
    propActivity: shotActivity,
    singing,
    beats,
    cast,
    characterDescriptions,
    locationDescriptions,
    locationLayouts,
    lookBrief,
})

// the requests: one per clip, built from the plan on every run, written to output/ (lib/pipeline/requests.ts)
const {clips, outputDir, pictures} = await buildRequests({
    project,
    config,
    args,
    language,
    songFile,
    music,
    stems,
    stemFiles,
    lyricsTiming,
    propActivity: shotActivity,
    singing,
    cast,
    lookBrief,
    characterDescriptions,
    locationDescriptions,
    locationAnchors,
    locationLayouts,
    beats,
    characterDescriptionVariants,
    timeline,
    clipSlots,
    mapping,
    locationView,
    directedPlan,
    shotViews,
    pictures: pictureJobs(memberCounts, characterLookVariants, characterDescriptionVariants),
})

// a short prompt per clip for a wan2gp server, when the project names a wan2gp template (lib/pipeline/wan2gp-prompts.ts, #1214)
await planWan2gpPrompts(project, config, clips, outputDir)

// the pictures and clips asked for, the final video, the timeline for an editor (lib/pipeline/render-music.ts)
await renderAndAssemble({
    project,
    config,
    settings,
    args,
    render,
    refresh,
    only,
    retake,
    clips,
    pictures,
    stemFiles,
    songFile,
    exportFormats,
})

log.section('✔ DONE')
log.step('Clips', `${clips.length} H3 requests covering ${formatTime(clips.at(-1)?.end ?? 0)} of ${formatTime(music.durationSec)}`)
log.step('Timeline', join(outputDir, 'timeline.json'))
log.step('Requests', clipRequestsIn(outputDir))
log.step('Audio', join(outputDir, 'audio'))
log.step('Pictures needed', `${pictures.length} - see ${join(outputDir, 'assets.json')}`)
// what this run did: the steps it generated, its LLM calls and renders, its warnings
log.step(
    'Generated',
    project.generated.size ? [...project.generated].map(styles.name).join(', ') : styles.muted('nothing - every step was taken from project.json'),
)
const measured = runTimings()
const llmCalls = measured.filter(t => t.kind === 'llm')
if (llmCalls.length) {
    const tokens = llmCalls.reduce((sum, t) => sum + (t.completionTokens ?? 0), 0)
    const retried = llmCalls.filter(t => t.outcome).length
    log.step(
        'LLM',
        `${llmCalls.length} call(s), ${formatDuration(llmCalls.reduce((sum, t) => sum + t.seconds, 0) * 1000)}${tokens ? `, ${tokens} tokens written` : ''}${retried ? styles.muted(` · ${retried} cut off, empty or failed and asked again`) : ''}`,
    )
}
for (const kind of ['picture', 'clip', 'song'] as const) {
    const renders = measured.filter(t => t.kind === kind && !t.outcome)
    if (renders.length) log.step('Rendered', `${renders.length} ${kind}(s), ${formatDuration(renders.reduce((sum, t) => sum + t.seconds, 0) * 1000)}`)
}
// the same warning several times (one per clip, one per beat) is one line with its count
const warned = new Map<string, number>()
for (const message of runWarnings()) warned.set(message, (warned.get(message) ?? 0) + 1)
if (warned.size) {
    log.step('Warnings', `${runWarnings().length}${warned.size > 8 ? styles.muted(` - the first 8 of ${warned.size} different ones, all in the log`) : ''}`)
    for (const [message, count] of [...warned].slice(0, 8))
        log.line(styles.warning(`   ${count > 1 ? `${count}× ` : ''}${message.length > 160 ? `${message.slice(0, 157)}…` : message}`))
}
log.step('Log', runLogFile() ?? '')
// the next step, as bun run status says it - so that following only the "Next" lines leads to a video (#828)
{
    const {next} = await projectStatus(project.id, {store: project, config, settings}).catch(() => ({next: undefined}))
    if (next?.command) log.next(next.command)
}

// No project id given: the projects, most recently changed first, to pick one with the arrow keys - without a
// terminal (scripts, CI) nobody can pick, so the usage error lists them instead
async function pickProject(): Promise<string> {
    const projects = listProjects()
    if (!projects.length) return log.usageError(noProject('project', undefined, []), usage)
    if (!process.stdin.isTTY || !process.stdout.isTTY) return log.usageError(noProject('project', undefined, projects), usage)
    const picked = await clack.select({message: 'Which project?', options: projects.map(id => ({value: id, label: id}))})
    if (clack.isCancel(picked)) {
        log.cancel('No project selected')
        process.exit(0)
    }
    return picked
}
