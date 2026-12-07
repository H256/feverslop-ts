import {type BeatChoices, readBeatChoices} from '../beat-choices.ts'
import {readShotChoices} from '../shot-choices.ts'
import {deliveredPlans} from '../delivery.ts'
import {clipVersions} from '../archive.ts'
import {offStyle} from '../style-check.ts'
import {boundedMemo} from './memo.ts'
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs'
import {isAbsolute, join, relative} from 'node:path'
import {probeVideo} from '../assemble.ts'
import {readTransitions} from '../transitions.ts'
import {boundaryFrameAsset, type ClipRequest} from '../compose.ts'
import {loadProjectConfig, type ProjectConfig} from '../config.ts'
import {FPS, secondsAt, round} from '../frames.ts'
import type {Project} from '../project.ts'
import {freshness} from '../provenance.ts'
import {plainText} from '../refs.ts'
import {clipFingerprint, pictureFingerprint, type PictureJob} from '../render.ts'
import {finalStateOf, projectFinalState, readClipRequests, readPictureJobs} from '../render-state.ts'
import {lastRun, runState} from '../run-record.ts'
import {explainFailure} from './progress.ts'
import {asBeatShots} from '../shot-plan.ts'
import type {FilmClipRequest} from '../film/compose.ts'
import {loadFilmConfig, type LoadedFilmConfig} from '../film/config.ts'
import {filmRenderConfig, placeViewFrame} from '../film/pictures.ts'
import {filmClipFingerprint, filmClipFreshness, filmClipSpans} from '../film/render.ts'
import type {FilmProject} from '../film/types.ts'
import {speakingSeconds, splitLongShot} from '../film/coverage.ts'
import {withExtraViews} from '../film/views.ts'
import {filmStage, musicStage, nextStage} from '../stages.ts'
import {clipRequestFile, clipRequestsDir} from '../previous-output.ts'
import {EXPORT_FILES} from '../timeline-export.ts'
import {INTRO_EXTENSIONS, MARKER_PRESETS, POSTWORK_DEFAULTS} from '../postwork/config.ts'
import {loadPostwork} from '../postwork/store.ts'
import {finishView} from './finish.ts'
import {finalParts, POSTWORK_ENDINGS} from '../postwork/video.ts'
import {applyDirectionOverlay} from '../direction/service.ts'
import {clipCheckMarks, type ClipCheckMark} from '../clip-checks.ts'
import {allPlanFindings} from '../checks/run.ts'
import {checkMarks, readChecks} from '../checks/store.ts'

// What the workspace shows of one music video or film, in one shape for both: read from the project folder at every request,
// nothing kept. The fast part (/api/project) only looks at which files are there; whether they are stale means hashing every
// reference picture, so that comes separately (/api/freshness) and fills in once the page is up.

export type EditorKind = 'music' | 'film'
// a sung or spoken line: seconds from the clip's start
// a film: the views of its place the clip can be given, and the one it has

export type EditorTarget = {id: string; dir: string; kind: EditorKind}

/** The modification time of a file: part of its address, so that the page shows a file that changed - nothing else depends on it. */
const versionOf = (file: string) => Math.round(statSync(file).mtimeMs)
const media = (dir: string, file: string) => (existsSync(join(dir, file)) ? {file, v: versionOf(join(dir, file))} : undefined)

const readJson = <T>(file: string): T | undefined => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : undefined)

type VideoInfo = Awaited<ReturnType<typeof probeVideo>>
type Sidecar = {
    pinned?: boolean
    source?: string
    seconds?: number
    workflow?: string
    size?: string
    seed?: number
    renderedFrames?: number
    frameStart?: number
}
/**
 * The rendered video of a clip. `frameStart`: where the clip starts in the song now - a video rendered from another frame was made
 * for another part of the song (the timeline was cut again) and gets `moved`, the seconds it is off (#769): played here, its lips
 * do not match the song.
 */
const videoOf = (dir: string, id: string, frameStart?: number): EditorClip['video'] => {
    const file = `videos/${id}.mp4`
    const found = media(dir, file)
    if (!found) return undefined
    const {
        workflow,
        size,
        seed,
        renderedFrames,
        frameStart: renderedFrom,
        pinned,
        source,
        seconds,
    } = (() => {
        try {
            return readJson<Sidecar>(join(dir, `${file}.json`)) ?? {}
        } catch {
            return {} // a run is just writing it
        }
    })()
    const moved = frameStart !== undefined && typeof renderedFrom === 'number' && renderedFrom !== frameStart ? round(secondsAt(renderedFrom - frameStart)) : 0
    return {
        ...found,
        workflow,
        size,
        seed,
        renderedFrames,
        ...(moved ? {moved} : {}),
        ...(pinned === true || source === 'user' ? {pinned: true} : {}),
        // how long its render took, kept since #1275
        ...(typeof seconds === 'number' ? {took: seconds} : {}),
    }
}

const pictureOf =
    (dir: string) =>
    (p: {id: string; label: string; file: string; kind: string; name: string; subject: string; description: string}): EditorPicture => {
        const found = media(dir, p.file)
        return {
            id: p.id,
            label: p.label,
            file: p.file,
            kind: p.kind,
            name: p.name,
            subject: p.subject,
            description: p.description,
            exists: !!found,
            ...(found ? {v: found.v} : {}),
        }
    }

const picturesOf = (dir: string, jobs: PictureJob[]) =>
    jobs.map(p => {
        const found = media(dir, p.file)
        return {id: p.id, kind: p.kind, name: p.name, file: p.file, exists: !!found, ...(found ? {v: found.v} : {})}
    })

/** Runs of clips of one section or scene, as they follow each other on the timeline. */
export function groupsOf(clips: EditorClip[], label: (id: string) => string): EditorGroup[] {
    const groups: EditorGroup[] = []
    for (const clip of clips) {
        const last = groups.at(-1)
        if (last?.id === clip.group) last.end = clip.end
        else groups.push({id: clip.group, label: label(clip.group), start: clip.start, end: clip.end})
    }
    return groups
}

const probed = boundedMemo<Promise<VideoInfo | undefined>>(500)
/** What a video is, asked of ffprobe once per version of the file. */
const probedVideo = (file: string, v: number) => {
    const key = `${file}:${v}`
    return probed(key, () => probeVideo(file).catch(() => undefined))
}

/**
 * <id>.mp4, <id>-48fps.mp4, <id>-finished.mp4, <id>-48fps-finished.mp4, <id>-preview.mp4, <id>-finished-labeled.mp4: what name a
 * video has says what it is. Partial try-outs do not lie on the timeline.
 */
export function finalLabel(id: string, name: string): {label: string; preview: boolean; order: number; postwork: boolean} | undefined {
    const parts = finalParts(id, name)
    if (!parts) return undefined
    const {variant, preview, fps, finished, endings} = parts
    const base = preview
        ? 'Preview video'
        : [variant ? (variant === 'original' ? 'Refinish' : `Refinish ${variant}`) : 'Final', fps ? `${fps} fps` : '', finished ? 'finished' : '']
              .filter(Boolean)
              .join(' ')
    const label = endings.length ? `${base} + ${endings.map(ending => POSTWORK_ENDINGS[ending]).join(' + ')}` : base
    // a step's video right after the one it was made from
    return {label, preview, postwork: endings.length > 0, order: (preview ? 20000 : variant ? 10000 : 0) + fps * 20 + (finished ? 10 : 0) + endings.length}
}

/** input/intro.<ext> of the project, as the intro takes it when no file is set. */
const introFoundIn = (dir: string): {introFound?: string} => {
    const found = INTRO_EXTENSIONS.map(ext => `input/intro.${ext}`).find(name => existsSync(join(dir, name)))
    return found ? {introFound: found} : {}
}

/** The timelines for a video editor written so far: --export's of a music video, the EDL of a film. */
const editsIn = (dir: string): PostworkView['edits'] =>
    (
        [
            ['mlt', EXPORT_FILES.mlt],
            ['openshot', EXPORT_FILES.openshot],
            ['edl', 'output/timeline.edl'],
        ] as const
    ).flatMap(([format, file]) => (existsSync(join(dir, file)) ? [{format, file, changed: Math.round(statSync(join(dir, file)).mtimeMs)}] : []))

/** The settings of the post-work steps for their forms. Settings that cannot be read are said, and the defaults offered. */
async function postworkOf(dir: string): Promise<PostworkView> {
    const found = {markers: MARKER_PRESETS, ...introFoundIn(dir), edits: editsIn(dir)}
    try {
        return {...(await loadPostwork(dir)), ...found, finish: await finishView(dir)}
    } catch (e) {
        return {...POSTWORK_DEFAULTS, ...found, problem: (e as Error).message}
    }
}

async function finalsOf(dir: string, id: string, clips: {id: string}[]): Promise<EditorFinal[]> {
    const found = readdirSync(dir)
        .flatMap(name => {
            const about = finalLabel(id, name)
            return about && statSync(join(dir, name)).isFile() ? [{name, ...about}] : []
        })
        .sort((a, b) => a.order - b.order)
    return Promise.all(
        found.map(async ({name, label, preview, postwork}) => {
            const {file, v} = media(dir, name)!
            const info = await probedVideo(join(dir, name), v)
            const youtube = join(dir, name.replace(/\.mp4$/, '.youtube.txt'))
            return {
                file,
                v,
                label,
                preview,
                state: finalStateOf(dir, join(dir, name), clips),
                ...(info ? {width: info.width, height: info.height, fps: info.fps} : {}),
                ...(postwork ? {postwork} : {}),
                ...(existsSync(youtube) ? {youtube: readFileSync(youtube, 'utf8')} : {}),
            }
        }),
    )
}

const previewVideoOf = (dir: string, id: string) => media(dir, `${id}-preview.mp4`)

const finalOf = (dir: string, id: string, clips: {id: string}[]): EditorProject['final'] => {
    const state = projectFinalState(dir, id, join(dir, `${id}.mp4`), clips)
    return {state, ...(media(dir, `${id}.mp4`) ?? {})}
}

const lastRunOf = (dir: string): EditorProject['lastRun'] => {
    const run = lastRun(dir)
    if (!run) return undefined
    const failures = run.failures ?? (run.error ? [run.error] : [])
    // one explanation of each kind: forty clips out of memory are one thing to do
    const explained = [...new Map(failures.flatMap(failure => explainFailure(failure) ?? []).map(found => [found.text, found])).values()]
    return {state: runState(run), command: run.command, startedAt: run.startedAt, failures, explained}
}

// what the checks of rendered clips found: the backdrop scan (output/leak-scan.json), the texture chains and a film's joins (lib/clip-checks.ts)
type Scan = {clips?: Record<string, {video: number; from: number; to: number; samples: number}>; checks?: (clip: string) => ClipCheckMark[]}

/** What is known against a clip, read from what is on disk - nothing here starts a scan or asks a model. */
function marksOf(
    dir: string,
    clip: {id: string; startsFrom?: string; dropped?: string[]; droppedProps?: string[]},
    run: EditorProject['lastRun'],
    scan: Scan,
): EditorMark[] {
    const marks: EditorMark[] = []
    const video = join(dir, 'videos', `${clip.id}.mp4`)
    const rendered = existsSync(video)
    if (run?.state === 'failed') for (const failure of run.failures) if (failure.includes(`clip ${clip.id}:`)) marks.push({kind: 'failed', text: failure})
    // found in this very file - a scan of an older version says nothing about this one
    const found = scan.clips?.[clip.id]
    if (found && rendered && found.video === Math.round(statSync(video).mtimeMs))
        marks.push({kind: 'backdrop', text: `Grey studio backdrop, ${found.from.toFixed(1)} - ${found.to.toFixed(1)} s`})
    const leaks = join(dir, 'old', 'leaks')
    const attempts = existsSync(leaks) ? readdirSync(leaks).filter(f => f.startsWith(`${clip.id}-seed-`)).length : 0
    if (attempts)
        marks.push({
            kind: 'backdrop-attempt',
            text: `${attempts} earlier attempt${attempts > 1 ? 's' : ''} had a grey backdrop and ${attempts > 1 ? 'were' : 'was'} rendered again`,
        })
    if (clip.startsFrom && rendered) {
        const frame = join(dir, boundaryFrameAsset(clip.startsFrom, 'lf'))
        if (existsSync(frame) && statSync(frame).mtimeMs > statSync(video).mtimeMs)
            marks.push({kind: 'older-start', text: `Starts on an older version of the last frame of ${clip.startsFrom}`})
    }
    if (clip.dropped?.length || clip.droppedProps?.length)
        marks.push({kind: 'dropped', text: `No picture for lack of room: ${[...(clip.dropped ?? []), ...(clip.droppedProps ?? [])].join(', ')}`})
    marks.push(...(scan.checks?.(clip.id) ?? []))
    return marks
}

const readScan = (dir: string): Scan => {
    const checks = clipCheckMarks(dir)
    try {
        return {...readJson<Scan>(join(dir, 'output', 'leak-scan.json')), checks}
    } catch {
        return {checks}
    }
}

/** A clip's choice of the view of its place and its references: a small file per clip, only there when something was chosen. */
export const overrideFile = (dir: string, clipId: string) => join(dir, 'clip-overrides', `${clipId}.json`)
const overrideOf = (dir: string, clipId: string): EditorOverride | undefined => {
    try {
        return readJson<EditorOverride>(overrideFile(dir, clipId))
    } catch {
        return undefined
    }
}

const previewOf = (dir: string, clipId: string): EditorClip['preview'] => {
    const found = media(dir, `previews/${clipId}.mp4`)
    if (!found) return undefined
    try {
        return {...found, approximate: readJson<{approximate?: boolean}>(join(dir, `previews/${clipId}.mp4.json`))?.approximate}
    } catch {
        return found
    }
}

const refinedVariantsOf = (dir: string) => {
    const folder = join(dir, 'videos', 'refined')
    return existsSync(folder)
        ? readdirSync(folder)
              .filter(name => statSync(join(folder, name)).isDirectory())
              .sort()
        : []
}
const refinedOf = (dir: string, clipId: string, variants: string[]): EditorClip['refined'] =>
    variants.flatMap(variant => {
        const found = media(dir, `videos/refined/${variant}/${clipId}.mp4`)
        if (!found) return []
        const record = (() => {
            try {
                return readJson<{size?: string; seed?: number; denoise?: number}>(join(dir, `${found.file}.json`)) ?? {}
            } catch {
                return {}
            }
        })()
        return [{variant, ...found, size: record.size, seed: record.seed, denoise: record.denoise}]
    })

const withNext = (clips: EditorClip[]) =>
    clips.map(clip => {
        const next = clips.find(c => c.startsFrom === clip.id)?.id
        return next ? {...clip, next} : clip
    })

/** The file the song is in, relative to the project - only inside it: the page is served nothing else. */
function songFileOf(dir: string, song: string | undefined) {
    if (!song) return undefined
    const inside = relative(dir, song.replace(/\\/g, '/')).replace(/\\/g, '/')
    return inside.startsWith('..') || isAbsolute(inside) ? undefined : media(dir, inside)
}

/** The beats along the timeline (#761): the runs of clips of one beat, its summary, whether its shots are planned. */
function beatsOf(clips: EditorClip[], requests: ClipRequest[], data: Project, plain: (text: string) => string, choices: BeatChoices = {}): EditorBeat[] {
    const beats: EditorBeat[] = []
    clips.forEach((clip, i) => {
        const id = requests[i]!.beatId
        const last = beats.at(-1)
        if (last?.id === id) {
            last.end = clip.end
            last.clips.push(clip.id)
            return
        }
        const beat = data.beats?.find(b => b.id === id)
        beats.push({
            id,
            label: beat?.summary ? plain(beat.summary) : '',
            start: clip.start,
            end: clip.end,
            planned: data.shotMoments?.[id] !== undefined,
            clips: [clip.id],
            characters: beat?.characterIds ?? [],
            ...(choices[id]?.performance !== undefined
                ? {performance: choices[id].performance, chosen: true}
                : beat?.performance !== undefined
                  ? {performance: beat.performance}
                  : {}),
        })
    })
    return beats
}

async function musicProject({id, dir}: EditorTarget): Promise<EditorProject> {
    const requests = await readClipRequests<ClipRequest>(dir)
    const overlaid = applyDirectionOverlay({id, dir, kind: 'music'}, readJson<Project>(join(dir, 'project.json')) ?? {}, {allowPending: true})
    const config = await loadProjectConfig(dir)
    // the shots as the delivery made them (#1277), as the clip prompts were built from them
    const data =
        config.delivery && overlaid.shotMoments
            ? {
                  ...overlaid,
                  shotMoments: deliveredPlans(
                      dir,
                      config.delivery,
                      Object.fromEntries(Object.entries(overlaid.shotMoments).map(([k, v]) => [k, asBeatShots(v)])),
                  ),
              }
            : overlaid
    const timeline = readJson<{song?: string; bpm?: number; durationSec?: number}>(join(dir, 'output', 'timeline.json')) ?? {}
    const characters = data.cast?.characters ?? []
    const plain = (text: string) => plainText(text, characters)
    const nameOf = (characterId: string) => characters.find(c => c.id === characterId)?.name ?? characterId
    // who plays a guitar or bass: a shot with one of them has the striking-hand choice (#1411)
    const strummers = new Set(characters.filter(c => c.propStem === 'guitar' || c.propStem === 'bass').map(c => c.id))
    const shotChoices = readShotChoices(dir)
    // the clips of a beat follow each other: the shots of its clips before this one come first
    const shotsDone = new Map<string, number>()
    const run = lastRunOf(dir)
    const scan = readScan(dir)
    const variants = refinedVariantsOf(dir)
    const {transitions} = readTransitions(dir)
    // the plan and render checks (#1272): the code's are made here, the model's are read from output/checks.json
    const checked = checkMarks(dir, allPlanFindings({requests, data}, readChecks(dir)))
    const clips = requests.map((clip, i): EditorClip => {
        const beat = data.beats?.find(b => b.id === clip.beatId)
        const plan = data.shotMoments?.[clip.beatId] && asBeatShots(data.shotMoments[clip.beatId]!)
        const offset = shotsDone.get(clip.beatId) ?? 0
        shotsDone.set(clip.beatId, offset + clip.shots.length)
        const start = secondsAt(clip.frameStart)
        return {
            id: clip.id,
            frameStart: clip.frameStart,
            frames: clip.frames,
            start,
            end: start + secondsAt(clip.frames),
            group: clip.section,
            context: {label: clip.beatId, text: beat?.summary && plain(beat.summary), staging: plan?.staging && plain(plan.staging)},
            startsFrom: clip.startsFrom,
            prompt: clip.prompt,
            shots: clip.shots.map((shot, n) => {
                const planned = plan?.shots[offset + n]
                return {
                    label: shot.label,
                    at: shot.at,
                    framing: planned?.framing ?? shot.framing,
                    camera: planned?.camera ?? shot.camera,
                    subjects: shot.subjects,
                    ...(planned ? {directionId: `${clip.beatId}:shot${offset + n + 1}`} : {}),
                    ...(planned?.characters?.some(id => strummers.has(id))
                        ? {
                              strikingHand: {
                                  choice: shotChoices[`${clip.beatId}:shot${offset + n + 1}`]?.strikingHand,
                                  project: config.strikingHand,
                              },
                          }
                        : {}),
                    action: planned?.action && plain(planned.action),
                    people: Object.entries(planned?.people ?? {}).map(([person, p]) => ({
                        name: nameOf(person),
                        text: [p.state, p.frame, p.motion].filter(Boolean).join(' · '),
                    })),
                    ...(planned
                        ? {
                              cast: (planned.characters ?? Object.keys(planned.people ?? {})).map(id => {
                                  const p = planned.people?.[id]
                                  return {
                                      id,
                                      name: nameOf(id),
                                      does: [...(p?.singing ? ['sings' as const] : []), ...(p?.playing || p?.plays ? ['plays' as const] : [])],
                                  }
                              }),
                          }
                        : {}),
                }
            }),
            lines: (clip.vocals ?? []).map(v => ({at: v.at, end: v.end, text: v.text, who: v.singers.map(s => s.subject).join(', '), line: v.line})),
            pictures: clip.assets.pictures.map(pictureOf(dir)),
            audio: clip.assets.audio.map(a => ({label: a.label, stem: a.stem, songStart: a.songStart, songEnd: a.songEnd})),
            dropped: clip.dropped ?? [],
            video: videoOf(dir, clip.id, clip.frameStart),
            versions: clipVersions(dir, clip.id).length,
            firstFrame: media(dir, boundaryFrameAsset(clip.id, 'ff')),
            lastFrame: media(dir, boundaryFrameAsset(clip.id, 'lf')),
            marks: [...marksOf(dir, clip, run, scan), ...checked(clip.id)],
            preview: previewOf(dir, clip.id),
            refined: refinedOf(dir, clip.id, variants),
            // how it comes in at the export (#1195): the first clip has nothing to come from
            ...(i > 0 && transitions[clip.id] ? {transition: transitions[clip.id]} : {}),
        }
    })
    const end = clips.at(-1)?.end ?? 0
    return {
        id,
        kind: 'music',
        title: id,
        fps: FPS,
        seconds: Math.max(timeline.durationSec ?? 0, end),
        bpm: timeline.bpm,
        // with "songAudio": false the final video has the clips' own sound, and so has this
        ...(config.songAudio ? {song: songFileOf(dir, timeline.song)} : {}),
        groups: groupsOf(clips, group => group),
        beats: beatsOf(clips, requests, data, plain, readBeatChoices(dir)),
        clips: withNext(clips),
        pictures: picturesOf(dir, await readPictureJobs(join(dir, 'output', 'assets.json'))),
        final: finalOf(dir, id, requests),
        previewVideo: previewVideoOf(dir, id),
        refinedVariants: variants,
        finals: existsSync(dir) ? await finalsOf(dir, id, requests) : [],
        lastRun: run,
        command: `bun index.ts ${id}`,
        plan: {stage: musicStage(data), next: nextStage(musicStage(data))},
        sings: !!data.singing,
        postwork: await postworkOf(dir),
        timed: !!data.lyricsTiming,
    }
}

/** Requests have no source-shot IDs. Only offer ordinal links where packing is provably one-to-one. */
export function filmDirectionScenes(data: FilmProject, requests: {sceneId: string; shots: unknown[]}[]): Set<string> {
    const counts = new Map<string, number>()
    for (const request of requests) counts.set(request.sceneId, (counts.get(request.sceneId) ?? 0) + request.shots.length)
    return new Set(
        (data.coverage ?? [])
            .filter(coverage => {
                const scene = data.screenplay?.scenes.find(s => s.id === coverage.sceneId)
                if (!scene || counts.get(coverage.sceneId) !== coverage.shots.length) return false
                try {
                    return coverage.shots.every(
                        shot =>
                            splitLongShot(scene, {
                                ...shot,
                                seconds: round(Math.max(shot.seconds, speakingSeconds(scene, shot.lines))),
                            }).length === 1,
                    )
                } catch {
                    return false // An incomplete or changed screenplay cannot establish a safe source binding.
                }
            })
            .map(coverage => coverage.sceneId),
    )
}

async function filmProject({id, dir}: EditorTarget): Promise<EditorProject> {
    const requests = await readClipRequests<FilmClipRequest>(dir)
    const data = applyDirectionOverlay({id, dir, kind: 'film'}, readJson<FilmProject>(join(dir, 'project.json')) ?? {}, {allowPending: true})
    const directionScenes = filmDirectionScenes(data, requests)
    const characters = data.cast?.characters ?? []
    const nameOf = (characterId: string) => characters.find(c => c.id === characterId)?.name ?? characterId
    // whose lines a film shot speaks: its lines index the dialogue of the scene, and the cue is a name or an alias of the cast
    const speakersOf = (scene: {elements: {type: string; speaker?: string}[]} | undefined, lines: number[]) => {
        const dialogue = scene?.elements.filter(e => e.type === 'dialogue') ?? []
        const key = (name: string) => name.trim().toLowerCase()
        return new Set(
            lines.flatMap(n => {
                const cue = dialogue[n]?.speaker
                const who = cue === undefined ? undefined : characters.find(c => [c.name, ...(c.aliases ?? [])].some(a => key(a) === key(cue)))
                return who ? [who.id] : []
            }),
        )
    }
    const sceneOf = (sceneId: string) => data.screenplay?.scenes.find(s => s.id === sceneId)
    const sceneLabel = (sceneId: string) => {
        const scene = sceneOf(sceneId)
        return scene ? `${sceneId} · ${scene.location}` : sceneId
    }
    const shotsDone = new Map<string, number>()
    const run = lastRunOf(dir)
    const scan = readScan(dir)
    const variants = refinedVariantsOf(dir)
    const viewsOf = (clip: FilmClipRequest): EditorViews | undefined => {
        const location = clip.assets.pictures.find(p => p.kind === 'location')
        if (!location) return undefined
        const known = data.locationViews?.[location.id] ?? data.sheetViews?.[location.id]?.views
        if (!known?.length) return undefined
        const options = withExtraViews(dir, {[location.id]: known})[location.id]!.map((view, n) => {
            const file = 'file' in view ? view.file : placeViewFrame(location.id, n + 1)
            return {n: n + 1, name: view.name, shows: view.shows, file, v: media(dir, file)?.v}
        })
        return {locationId: location.id, chosen: options.find(o => o.file === location.file)?.n, options}
    }
    // on the timeline a clip is where the film has it: the final video and the clips have to agree
    const fitted = (clipId: string) => (overrideOf(dir, clipId) ? data.clipFits?.[clipId]?.shots : undefined)
    const spans = filmClipSpans(dir, requests)
    const clips = requests.map((clip, n): EditorClip => {
        const coverage = data.coverage?.find(c => c.sceneId === clip.sceneId)
        const offset = shotsDone.get(clip.sceneId) ?? 0
        shotsDone.set(clip.sceneId, offset + clip.shots.length)
        const start = secondsAt(spans[n]!.start)
        const seconds = secondsAt(spans[n]!.frames)
        const scene = sceneOf(clip.sceneId)
        return {
            id: clip.id,
            frameStart: clip.frameStart,
            frames: clip.frames,
            start,
            end: start + seconds,
            group: clip.sceneId,
            context: {label: clip.sceneId, text: scene && `${scene.setting} ${scene.location} - ${scene.time}`, staging: coverage?.staging},
            startsFrom: clip.startsFrom,
            prompt: clip.prompt,
            shots: clip.shots.map((shot, n) => {
                const planned = coverage?.shots[offset + n]
                // a clip fitted to the user's choice (lib/film/fit.ts) shows the shots it is rendered from, while the choice is there
                const fit = fitted(clip.id)?.[n]
                const people = fit
                    ? Object.entries(planned?.people ?? {})
                          .filter(([person]) => person in fit.people)
                          .map(([person, p]) => [person, {...p, ...fit.people[person]}] as const)
                    : Object.entries(planned?.people ?? {})
                return {
                    label: shot.label,
                    at: shot.at,
                    framing: planned?.framing ?? shot.framing,
                    camera: fit?.camera ?? planned?.camera ?? shot.camera,
                    subjects: shot.subjects,
                    ...(planned && directionScenes.has(clip.sceneId) ? {directionId: `${clip.sceneId}:shot${offset + n + 1}`} : {}),
                    action: fit?.action ?? planned?.action,
                    people: people.map(([person, p]) => ({name: nameOf(person), text: [p.state, p.frame, p.motion].filter(Boolean).join(' · ')})),
                    ...(planned
                        ? {
                              cast: planned.characters.map(id => ({
                                  id,
                                  name: nameOf(id),
                                  does: speakersOf(scene, planned.lines).has(id) ? ['speaks' as const] : [],
                              })),
                          }
                        : {}),
                }
            }),
            // a line only knows the start of its shot: it lasts until the next one, or to the end of the clip
            lines: clip.dialogue.map((line, n) => ({at: line.at, end: clip.dialogue[n + 1]?.at ?? seconds, text: line.text, who: line.speaker})),
            pictures: clip.assets.pictures.map(pictureOf(dir)),
            audio: [],
            dropped: [],
            video: videoOf(dir, clip.id),
            firstFrame: media(dir, boundaryFrameAsset(clip.id, 'ff')),
            lastFrame: media(dir, boundaryFrameAsset(clip.id, 'lf')),
            marks: marksOf(dir, clip, run, scan),
            views: viewsOf(clip),
            override: overrideOf(dir, clip.id),
            preview: previewOf(dir, clip.id),
            refined: refinedOf(dir, clip.id, variants),
        }
    })
    return {
        id,
        kind: 'film',
        title: data.screenplay?.title ?? data.brief?.title ?? id,
        fps: FPS,
        seconds: clips.at(-1)?.end ?? 0,
        groups: groupsOf(clips, sceneLabel),
        clips: withNext(clips),
        pictures: picturesOf(dir, await readPictureJobs(join(dir, 'assets.json'))),
        final: finalOf(dir, id, requests),
        previewVideo: previewVideoOf(dir, id),
        refinedVariants: variants,
        finals: existsSync(dir) ? await finalsOf(dir, id, requests) : [],
        lastRun: run,
        command: `bun film.ts ${id}`,
        plan: {stage: filmStage(data), next: nextStage(filmStage(data))},
        postwork: await postworkOf(dir),
    }
}

export const readEditorProject = (target: EditorTarget) => (target.kind === 'film' ? filmProject(target) : musicProject(target))

/** Which rendered clips and pictures were made from another request than the plan has now. Hashes every reference picture a clip has, once. */
/** What is stale now - or under `settings` instead of the project's own (what a change of config.json would make stale). */
export async function readEditorFreshness({dir, kind}: EditorTarget, settings?: ProjectConfig | LoadedFilmConfig): Promise<EditorFreshness> {
    const rendered = (file: string) => existsSync(join(dir, file))
    if (kind === 'film') {
        const config = filmRenderConfig((settings as LoadedFilmConfig) ?? (await loadFilmConfig(dir)))
        const clips = await readClipRequests<FilmClipRequest>(dir)
        const pictures = await readPictureJobs(join(dir, 'assets.json'))
        return {
            offStyle: [...offStyle(dir, pictures, readJson<{lookBrief?: string}>(join(dir, 'project.json'))?.lookBrief, config.sequenceSheets)],
            clips: Object.fromEntries(clips.filter(c => rendered(`videos/${c.id}.mp4`)).map(c => [c.id, filmClipFreshness(c, dir, config)])),
            pictures: Object.fromEntries(
                pictures.filter(p => rendered(p.file)).map(p => [p.id, freshness(join(dir, p.file), pictureFingerprint(p, dir, config))]),
            ),
        }
    }
    const config = (settings as ProjectConfig) ?? (await loadProjectConfig(dir))
    const clips = await readClipRequests<ClipRequest>(dir)
    const pictures = await readPictureJobs(join(dir, 'output', 'assets.json'))
    return {
        clips: Object.fromEntries(
            clips.filter(c => rendered(`videos/${c.id}.mp4`)).map(c => [c.id, freshness(join(dir, 'videos', `${c.id}.mp4`), clipFingerprint(c, dir, config))]),
        ),
        // a preview is the plan's when it was made from the request there is now - one from before its record had it is "pinned": not known (#1117)
        previews: Object.fromEntries(
            clips
                .filter(c => rendered(`previews/${c.id}.mp4`))
                .map(c => [c.id, freshness(join(dir, 'previews', `${c.id}.mp4`), clipFingerprint(c, dir, config))]),
        ),
        pictures: Object.fromEntries(pictures.filter(p => rendered(p.file)).map(p => [p.id, freshness(join(dir, p.file), pictureFingerprint(p, dir, config))])),
        offStyle: [...offStyle(dir, pictures, readJson<{lookBrief?: string}>(join(dir, 'project.json'))?.lookBrief, config.sequenceSheets)],
    }
}

/** The id of the request a clip is rendered from now - a version with another one was made from another plan. */
export async function clipRequestId({dir, kind}: EditorTarget, clipId: string): Promise<string | undefined> {
    const request = readJson<ClipRequest & FilmClipRequest>(clipRequestFile(dir, clipId))
    if (!request) return undefined
    return kind === 'film'
        ? filmClipFingerprint(request, dir, filmRenderConfig(await loadFilmConfig(dir)))
        : clipFingerprint(request, dir, await loadProjectConfig(dir))
}

/**
 * Which projects are takes of one thing, from their ids alone: everything from a date on (schwarzer-flur-261026-sing-c), else a letter or number at the end (witch-test-3, -b).
 * A wrong guess only folds or unfolds a card.
 */
export function projectGroup(id: string): string {
    const dated = /^(.+?)-\d{6,}(?:-.*)?$/.exec(id)
    if (dated) return dated[1]!
    return id.replace(/-(?:\d{1,2}|[a-z]|v\d+)$/, '') || id
}

export type {ProjectListing as EditorListing} from '../../shared/workspace.ts'
import type {ProjectListing as EditorListing} from '../../shared/workspace.ts'
import type {
    EditorPicture,
    EditorMark,
    EditorViews,
    EditorOverride,
    EditorClip,
    EditorBeat,
    EditorGroup,
    EditorProject,
    EditorFinal,
    EditorFreshness,
    PostworkView,
} from '../../shared/workspace.ts'
export type {
    EditorPerson,
    EditorShot,
    EditorLine,
    EditorPicture,
    EditorMark,
    EditorViews,
    EditorOverride,
    EditorClip,
    EditorGroup,
    EditorProject,
    EditorFinal,
    EditorFreshness,
} from '../../shared/workspace.ts'

const countOf = (folder: string, pattern: RegExp) => (existsSync(folder) ? readdirSync(folder).filter(f => pattern.test(f)).length : 0)

/** One project on the start page, from what lies in its folder: no hashing, so that many of them stay quick. */
export function readListing({id, dir, kind}: EditorTarget): EditorListing {
    const clipsDir = clipRequestsDir(dir)
    const ids = existsSync(clipsDir)
        ? readdirSync(clipsDir)
              .filter(f => f.endsWith('.json'))
              .map(f => f.slice(0, -5))
              .sort()
        : []
    const project = join(dir, 'project.json')
    // a film's title is in it; a project without clips is read for how far its plan is - one with clips is planned
    const data =
        kind === 'film' || !ids.length
            ? (() => {
                  try {
                      return readJson<Project & FilmProject>(project)
                  } catch {
                      return undefined // a run is just writing it
                  }
              })()
            : undefined
    const title = kind === 'film' ? (data?.screenplay?.title ?? data?.brief?.title ?? id) : id
    const stage = !ids.length && data ? (kind === 'film' ? filmStage(data) : musicStage(data)) : undefined
    const thumb = ids.map(c => media(dir, boundaryFrameAsset(c, 'ff'))).find(Boolean)
    return {
        id,
        kind,
        title,
        group: `${kind}/${projectGroup(id)}`,
        clips: ids.length,
        rendered: ids.filter(c => existsSync(join(dir, 'videos', `${c}.mp4`))).length,
        pictures:
            countOf(join(dir, 'assets', 'characters'), /\.png$/) +
            countOf(join(dir, 'assets', 'locations'), /\.png$/) +
            countOf(join(dir, 'assets', 'props'), /\.png$/),
        final: projectFinalState(
            dir,
            id,
            join(dir, `${id}.mp4`),
            ids.map(c => ({id: c})),
        ),
        lastRun: lastRunOf(dir),
        changed: Math.round(statSync(existsSync(project) ? project : dir).mtimeMs),
        ...newestFinal(dir, id),
        thumb,
        ...(stage ? {stage} : {}),
    }
}

/** The newest finished video of a project (#832): any <id>….mp4 next to project.json but a preview - the video to show for it. */
function newestFinal(dir: string, id: string): {newest?: string} {
    const finals = readdirSync(dir).filter(f => f.startsWith(id) && f.endsWith('.mp4') && !/preview/.test(f))
    const newest = finals.map(f => [f, statSync(join(dir, f)).mtimeMs] as const).sort((a, b) => b[1] - a[1])[0]?.[0]
    return newest ? {newest} : {}
}

/** What the waveform lane shows: the song, or for a film the finished video - none before that. */
export const waveformSource = (project: EditorProject) => project.song?.file ?? project.final.file
