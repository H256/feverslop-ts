import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {loadProjectConfig, type ProjectConfig} from './config.ts'
import {continuityImpact, lostStems, projectInputs, songFileOf, stepUsed} from './inputs.ts'
import {clipEstimate, pictureEstimate, type RenderState, renderState} from './render-state.ts'
import {styles} from './log.ts'
import {ProjectStore, STEP_NAMES, unplannedBeats} from './project.ts'
import {loadSettings, type Settings} from './settings.ts'
import {type LoadedFilmConfig, loadFilmConfig} from './film/config.ts'
import {filmInputs, filmMode, filmStepUsed} from './film/inputs.ts'
import {filmRenderConfig} from './film/pictures.ts'
import {filmRenderState} from './film/render.ts'
import {FILM_STEP_NAMES, FilmStore} from './film/store.ts'
import {type Preproduction, preproductionOf} from './editor/preproduction.ts'
import {directionReview} from './direction/service.ts'

// Where a project stands - for bun run status and the workspace. Read-only: no lock, no LLM, no ComfyUI; the render estimate comes
// from the measured timings.

export type StepState = 'done' | 'redo' | 'missing' | 'unused'
// page: the workspace page that does it (the Direction page), where the next step is not a run
export type Next = {command: string; why: string; estimate?: string; page?: 'direction'}
// what is printed, of a music video's project or of a film
export type Status = {
    id: string
    dir: string
    changed: {name: string; steps: string[]}[]
    notes: [string, string][] // more lines under the changed inputs: label, text
    steps: {step: string; state: StepState}[]
    render: RenderState<{id: string}>
    next: Next
    preproduction: Preproduction // the stage the plan is at, a casting not taken over yet, a story proposal waiting
    json: Record<string, unknown> // the parts of --json that differ between the two
}

/**
 * What the preproduction adds to the next command and the notes: a casting.json the project does not have yet comes first - its
 * plan run takes it over and plans again what was planned from the old texts (the run itself names that only once).
 */
export function withPreproduction(next: Next, pre: Preproduction, kind: 'music' | 'film', id: string): {next: Next; notes: [string, string][]} {
    const notes: [string, string][] = []
    const stageNames = {story: kind === 'film' ? 'the screenplay' : 'the story', cast: 'the cast', look: 'the look', plan: 'the shot plan'}
    if (pre.stage !== 'plan')
        notes.push([
            'Stage',
            pre.stage
                ? `planned up to ${stageNames[pre.stage]}${pre.next ? styles.muted(` - next: ${stageNames[pre.next]} (${kind === 'film' ? 'bun film.ts' : 'bun index.ts'} ${id}${pre.next !== 'plan' ? ` --until=${pre.next}` : ''})`) : ''}`
                : styles.muted('nothing planned yet'),
        ])
    for (const change of pre.casting.changes) notes.push(['Casting', `${change} ${styles.muted('- casting.json, not taken over yet')}`])
    if (pre.storyProposal)
        notes.push([
            kind === 'film' ? 'Screenplay' : 'Story',
            `${styles.muted(`a ${kind === 'film' ? 'screenplay' : 'story'} told anew for the cast waits:`)} bun run story ${id}${kind === 'film' ? ' --film' : ''} --take ${styles.muted('or --drop')}`,
        ])
    if (!pre.nextCommand) return {next, notes}
    return {
        notes,
        next: {
            command: pre.nextCommand,
            why: `casting.json changed: ${pre.casting.changes.join(', ')}${pre.casting.redo.length ? ` - planned again: ${pre.casting.redo.join(', ')}` : ''}`,
        },
    }
}

/**
 * What a direction waiting for its review adds (#782): a run would stop at it before it builds a clip, so it is the next step once
 * nothing is left to plan - the rules to rebind or remove named in the notes. With steps to plan, those come first: they change the
 * shots the rules are bound to.
 */
export function withDirection(
    next: Next,
    review: ReturnType<typeof directionReview>,
    toPlan: string[],
    kind: 'music' | 'film',
    id: string,
): {next: Next; notes: [string, string][]} {
    if (!review?.pending) return {next, notes: []}
    const notes = review.unresolved.map(line => ['Direction', `${line} ${styles.muted('- rebind or remove')}`] as [string, string])
    if (toPlan.length) return {next, notes: [...notes, ['Direction', styles.muted('rules wait for their review - after the plan run')]]}
    const open = review.unresolved.length
    return {
        notes,
        next: {
            command: `bun run direction ${id}${kind === 'film' ? ' --film' : ''} --preview`,
            why: open
                ? `direction needs review: ${open === 1 ? 'a rule' : `${open} rules`} to rebind or remove, then preview and take`
                : 'direction needs review: preview and take the rules',
            page: 'direction',
        },
    }
}

// steps whose name reads as something else: "music" analyses the song that is there (bpm, downbeats), it makes none (#883)
const STEP_LABELS: Record<string, string> = {music: 'beat analysis'}

/** The next command, with what it costs where that is known: plan, pictures, clips, final video - the first that is not done. */
export async function nextOf(
    run: string,
    toPlan: string[],
    render: RenderState<{id: string; frames: number}>,
    estimates: {
        pictures: (count: number) => Promise<string>
        clips: (clips: {frames: number}[]) => Promise<string>
    },
    finalName: string,
): Promise<Next> {
    const {missingPictures, clips, missingClips, staleClips, finalState} = render
    if (toPlan.length || !clips.length)
        return {
            command: run,
            why: toPlan.length ? `${toPlan.length} step(s) to generate: ${toPlan.map(step => STEP_LABELS[step] ?? step).join(', ')}` : 'no clip requests yet',
        }
    if (missingPictures.length)
        return {
            command: `${run} --render=images`,
            why: `${missingPictures.length} picture(s) missing`,
            estimate: await estimates.pictures(missingPictures.length),
        }
    // not one clip rendered yet: one first, to see it before the GPU time of all of them goes (#828) - as the help advises
    if (missingClips.length === clips.length && clips.length > 1 && !staleClips.length)
        return {
            command: `${run} --render=videos --only=${clips[0]!.id}`,
            why: `no clip rendered yet - one first, to look at it before all ${clips.length}`,
            estimate: await estimates.clips([clips[0]!]),
        }
    if (missingClips.length || staleClips.length) {
        return {
            command: `${run} --render=videos${staleClips.length ? ' --refresh=clips' : ''}`,
            why: [missingClips.length ? `${missingClips.length} clip(s) missing` : '', staleClips.length ? `${staleClips.length} stale` : '']
                .filter(Boolean)
                .join(', '),
            estimate: await estimates.clips([...missingClips, ...staleClips]),
        }
    }
    // a made-over final video is one to publish: nothing asks for another to be assembled (#832)
    if (finalState === 'variant') return {command: '', why: `everything is done - the ${finalName} is a made-over one (bun run refinish)`}
    if (finalState !== 'current')
        return {command: `${run} --render=final`, why: finalState === 'missing' ? `no ${finalName} yet` : `clips are newer than the ${finalName}`}
    return {command: '', why: 'everything is done'}
}

/** A song still to be made is the first step, ahead of whatever else is next (#1089): every plan run hears the song, so none can start before. */
export function withSongToMake(next: Next, songToMake: boolean, id: string): Next {
    return songToMake ? {command: `bun index.ts ${id} --render=song`, why: 'no song yet - generate it first, to listen to before anything is planned'} : next
}

/**
 * What a run that ends hands its status (#1159): the project and the settings it has loaded - and its inputs it has just recorded
 * (syncInputs), so none has changed. Without it the status reads them itself (bun run status).
 */
export type EndOfRun<S, C> = {store: S; config: C; settings: Settings}

export async function projectStatus(id: string, run?: EndOfRun<ProjectStore, ProjectConfig>): Promise<Status> {
    const project = run?.store ?? new ProjectStore(id)
    if (!run) await project.load()
    const config = run?.config ?? (await loadProjectConfig(project.dir))
    const data = project.data

    // what the next run will redo: changed inputs and settings, and stems whose files are gone - along the dependencies
    const changed = run ? [] : project.changedInputs(await projectInputs(project.dir, config)).filter(({steps}) => steps.length)
    const lost = lostStems(project)
    const continuity = run ? {recut: false, beats: []} : continuityImpact(data, config)
    const redo = new Set(project.redoneBy([...changed.flatMap(c => c.steps), ...lost, ...(continuity.recut ? ['timeline' as const] : [])]))
    if (continuity.beats.length) redo.add('blocking')
    const unplanned = [...new Set([...unplannedBeats(data), ...continuity.beats])]
    if (unplanned.length) redo.add('shotMoments')
    const steps = STEP_NAMES.map(step => ({
        step,
        state: (!stepUsed(step, project.dir, data, config) ? 'unused' : redo.has(step) ? 'redo' : data[step] !== undefined ? 'done' : 'missing') as StepState,
    }))

    // renders, from the requests of the last plan run
    const render = await renderState(project.dir, project.id, config)

    const settings = run?.settings ?? (await loadSettings({projectModel: config.llm.model}))
    const servers = settings.comfy.map(s => s.name)
    // the song's style is written by --render=song only, never by a plan run: listing it as a step to generate sent a project
    // with a finished song.wav round in circles - the run generated nothing and the same "next" came back
    const toPlan = steps.filter(s => (s.state === 'redo' || s.state === 'missing') && s.step !== 'songStyle').map(s => s.step)
    const next = await nextOf(
        `bun index.ts ${project.id}`,
        toPlan,
        render,
        {
            pictures: count => pictureEstimate(count, config, servers),
            clips: clips => clipEstimate(clips, config, servers),
        },
        'final video',
    )
    const preproduction = await preproductionOf({id: project.id, kind: 'music', dir: project.dir})
    const withPre = withPreproduction(next, preproduction, 'music', project.id)
    const direction = withDirection(
        withPre.next,
        safeReview({id: project.id, dir: project.dir, kind: 'music'}),
        withPre.next === next ? toPlan : ['casting'],
        'music',
        project.id,
    )
    // a song still to be made: nothing is planned before it is heard, so it is the first step - one render, to listen to (#1089)
    const songToMake =
        !existsSync(songFileOf(project.dir)) && (existsSync(join(project.dir, 'input', 'idea.txt')) || existsSync(join(project.dir, 'input', 'lyrics.txt')))
    return {
        id: project.id,
        dir: project.dir,
        changed,
        steps,
        render,
        next: withSongToMake(direction.next, songToMake, project.id),
        preproduction,
        notes: [
            ...withPre.notes,
            ...direction.notes,
            ...lost.map(
                step => ['Gone', `${styles.name(step)} ${styles.muted('- a stem file is missing, the next run separates them again')}`] as [string, string],
            ),
            ...(unplanned.length
                ? [
                      ['Unplanned', `${unplanned.map(styles.name).join(', ')} ${styles.muted('- no shot plan, the next run plans just these')}`] as [
                          string,
                          string,
                      ],
                  ]
                : []),
        ],
        json: {project: project.id},
    }
}

export async function filmStatus(id: string, run?: EndOfRun<FilmStore, LoadedFilmConfig>): Promise<Status> {
    const film = run?.store ?? new FilmStore(id)
    if (!run) await film.load()
    const config = run?.config ?? (await loadFilmConfig(film.dir))
    const mode = await filmMode(film.dir)

    const changed = run ? [] : film.changedInputs(await filmInputs(film.dir, config))
    const redo = new Set(film.redoneBy(changed.flatMap(c => c.steps)))
    const steps = FILM_STEP_NAMES.map(step => ({
        step,
        state: (!filmStepUsed(step, mode, film.data, config)
            ? 'unused'
            : redo.has(step)
              ? 'redo'
              : film.data[step] !== undefined
                ? 'done'
                : 'missing') as StepState,
    }))
    const renderConfig = filmRenderConfig(config)
    const render = await filmRenderState(film.dir, film.id, renderConfig)

    const settings = run?.settings ?? (await loadSettings({projectModel: config.llm.model}))
    const servers = settings.comfy.map(s => s.name)
    // the subtitles are translated when the film is assembled, not by a plan run
    const toPlan = steps.filter(s => (s.state === 'redo' || s.state === 'missing') && s.step !== 'subtitles').map(s => s.step)
    const next = await nextOf(
        `bun film.ts ${film.id}`,
        toPlan,
        render,
        {
            pictures: count => pictureEstimate(count, renderConfig, servers),
            clips: clips => clipEstimate(clips, renderConfig, servers),
        },
        'film',
    )
    const preproduction = await preproductionOf({id: film.id, kind: 'film', dir: film.dir})
    const withPre = withPreproduction(next, preproduction, 'film', film.id)
    const direction = withDirection(
        withPre.next,
        safeReview({id: film.id, dir: film.dir, kind: 'film'}),
        withPre.next === next ? toPlan : ['casting'],
        'film',
        film.id,
    )
    return {
        id: film.id,
        dir: film.dir,
        changed,
        steps,
        render,
        next: direction.next,
        preproduction,
        notes: [['Mode', styles.muted(mode === 'screenplay' ? 'a screenplay of your own' : 'developed from an idea')], ...withPre.notes, ...direction.notes],
        json: {film: film.id},
    }
}

/** The review of the direction, or nothing when direction.json cannot be read - the status of a project never fails on it. */
function safeReview(target: Parameters<typeof directionReview>[0]) {
    try {
        return directionReview(target)
    } catch {
        return undefined
    }
}
