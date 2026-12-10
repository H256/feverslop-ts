import {DELIVERIES, deliveryOf} from '../shared/deliveries.ts'
import {existsSync} from 'node:fs'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'
import type {Aspect, Resolution} from '../comfy/helpers.ts'
import {log, warnUnknownKeys} from './log.ts'
import {FPS} from './frames.ts'
import {multiplierFor} from './interpolate.ts'
import {type Finish, finishOf, finishProblem, MILD_FINISH} from './finish.ts'
import {postworkProblem} from './postwork/config.ts'
import {shownOf} from './text.ts'
import {type RenderEngine, THINKING_LEVELS, THINKING_STEPS, type Thinking} from './settings.ts'

// projects/<id>/config.json - documented in docs/comfyui.md
export type RenderConfig = {
    seed: number // -1 = random per render
    imageResolution: Resolution // -1 = workflow, 1.1 = megapixels, "1920x1088" = fixed
    videoResolution: Resolution
    videoAspect: Aspect // the clips' aspect ratio, "16:9" (default), "9:16", "2:1", "2:3", ...
    // sampling steps of a clip: -1 = the workflow's own (8 with the turbo LoRA, 20 of the base model, 4 + 2 of the PRISM two-pass).
    // videoSteps is the one pass of a single-pass workflow or pass 1 of a two-pass one, videoRefineSteps pass 2 of a two-pass one
    videoSteps: number
    videoRefineSteps: number
    imageWorkflow: string // file name in comfy/workflows/, without .ts
    videoWorkflow: string
    // the one engine a project renders on (#1213): only the servers of that engine get its jobs - clips of the two engines look too
    // different to mix in one video. 'wan2gp': the clips go to wan2gp servers in their wan2gp form (#1214), with videoWorkflowWan2gp
    renderEngine: RenderEngine
    // the clip's form on a wan2gp server (#1204): a Deepy template of that wan2gp, as it names it. Taken literally, nothing resolves it
    videoWorkflowWan2gp?: string
    // a picture's form on a wan2gp server (#1211): a gen_image template, prompt, seed and size as on ComfyUI
    imageWorkflowWan2gp?: string
    // a reference sheet's turnaround video on a wan2gp server (#1211): a gen_video FL2VA template, the anchor as its first frame
    sequenceWorkflowWan2gp?: string
    songAudio: boolean // final video: the original song replaces the clips' own audio
    songWorkflow: string // file name in comfy/workflows/, without .ts - used by --render=song
    songDuration: number // seconds - the maximum length of a generated song, it is cut off there; -1 = the workflow's own default
    // every character and location gets a multi-angle reference sheet (turnaround video -> sampled frames ->
    // composited grid) instead of one flat hero image - see lib/sequenceSheet.ts. Off falls back to the plain
    // hero image (the old renderPicture path) - useful to cut render cost while iterating on a project.
    sequenceSheets: boolean
    sequenceWorkflow: string // file name in comfy/workflows/, without .ts
    // a continuing clip (config.continuity) is also pinned to the last frame of the clip before it as its first frame
    // (MiniMaxH3AddGuide), not only given it as a reference picture
    pinStartFrame: boolean
    // a continuing clip starts on this many of the last frames of the clip before (0 = off, else 5 + 17·k: 22, 39) instead
    // of its one last frame: rendered that much longer, the motion goes on, the head is cut off again (lib/render.ts)
    contextFrames: number
    // the clips of a fight beat (a "hit" with a crowd of creatures in it) are cut into one-bar pieces with one shot each,
    // and a piece has only the people of its shot as references - see splitFightSlots in lib/music.ts. Off by default
    fightClips: boolean
    // seconds: a clip whose singing starts (or stops) more than this after its start (before its end) is cut there, so the
    // silence is a clip of its own and no lip movement starts early - see splitAtVocalGaps in lib/music.ts. 0 = off
    vocalGap: number
    // a clip that came out as the reference pictures lined up on their grey backdrop (see lib/leak.ts) is rendered again,
    // with another seed, up to this many times. 0 = off: the check costs a little, a render again costs a whole clip
    leakRetries: number
    // a rendered clip with black frames or a picture that stands still for seconds (lib/clip-qa.ts) is rendered again with
    // another, derived seed, and the better take kept - up to this many times. 0 = off: every retry costs a whole clip
    qaRetries: number
    // a rendered clip is also looked at by the vision model (lib/clip-content.ts): a person drawn twice, a keyboard turned round with
    // its player behind it. A fault is found like a black stretch - with qaRetries the clip is rendered again. Off by default: a call
    // per clip, and the LLM server has to answer while the clips render
    contentCheck: boolean
    // the performer of a rendered clip is looked at by the vision model too (lib/checks/performer.ts, #1272): a face that is not
    // the character's, a mouth shut while its line is sung. A fault is rendered again like a black stretch, with qaRetries - of two
    // takes the one with fewer faults wins, then the face closer to the picture. Off by default: calls per shot and sung line
    performerCheck: boolean
    // a shot whose best take is still a ghost double (#1461; performerCheck finds it, #1199) gets a direct edit by the code: one
    // size wider and a slow push-in instead of a held camera - the next run renders it so. Off by default: a new seed may do
    ghostReframe: boolean
    // the frame rate of a second final video, <id>-<fps>fps.mp4 next to the 24 fps one: the clips get more frames by
    // frame interpolation (lib/interpolate.ts, a ComfyUI job per clip). 24 (default) = off
    finalFps: number
    interpolationModel: string // a file in ComfyUI's models/frame_interpolation/ (RIFE 4.25/4.26 or FILM)
    // a light grade and sharpen of the final video(s), written as <name>-finished.mp4 next to them (lib/finish.ts):
    // false (default) = off, true = the mild one, an object = the mild one with its fields replaced
    finish: boolean | Partial<Finish>
    // --preview: the factor on the pixels (0.25 = half the width and height) and the sampling steps of a workflow with the turbo LoRA.
    // A two-pass workflow renders only its first pass, whatever these say
    preview: {scale: number; steps: number}
}

export type SingerVoice = 'auto' | 'female' | 'male' | 'mixed'

export type PlanConfig = {
    singers: string[] // [] = clip mode, ["auto"] = the LLM picks, or character names / ids
    // voice of the song: "auto" = whatever the story gives, "female"/"male" = everybody who sings is a woman/man,
    // "mixed" = a duet of one woman and one man
    singerVoice: SingerVoice
    lyricsLanguage: string // ISO 639-1 code, for Whisper and the <d>[Language] tag
    alignLyrics: boolean // stems + transcript + real lyric timing - default: on when someone sings
    // clips of one beat that run on without a cut start on the previous clip's last frame: "auto" = the beats the story
    // planning marked as one continuous take, "always" = every clip but the first of each beat, "never" (default) = every
    // clip is its own cut. Off by default: a continuing clip starts on whatever the clip before it drifted to, and the
    // drift (doubled people, displaced wall patches) is carried on and grows - see README "Continuous scenes"
    continuity: 'auto' | 'always' | 'never'
    // which view of the location's reference sheet a clip gets as its place picture: "auto" (default, see below), -1 = the whole sheet (all its views
    // side by side - the video model shows that back as a grid, with the sheet's empty cell as a black patch, in the
    // first seconds of a clip), 0-4 = that one view of it, from the frames the sheet was composed of
    // (assets/sequence/locations/<id>/frames/frame_0N.png): 0 front, 1 right, 2 behind, 3 left, 4 wide; "auto" = the
    // shot planning chooses the view of every shot (step shotViews) and a clip gets the one of its first shot - from
    // the text of the plan and the names of the views, deliberately not from the pictures (no vision model needed)
    locationView: number | 'auto'
    // how a clip prompt is worded (#824): "full" = as before; "compact" = every movement told once - a person's entry keeps where
    // they are and how they are framed, the movement is in the shot's action only - and the shot sentence in its natural order
    // ("A medium shot of <Subject 2> in <Subject 1>, three-quarter angle from behind"). A switch to render the two against each
    // other: it changes every clip prompt, so the rendered clips turn stale
    clipPrompt: 'full' | 'compact'
    // a guitar or bass player in a medium or close shot (#1411): "hidden" = seen from the chest up, the striking hand out of the
    // frame - the video model moves it in even strokes, never in the song's rhythm (triplets, a gallop); "shown" = the whole pose.
    // Each shot can differ: bun run shot-choice
    strikingHand: 'hidden' | 'shown'
    // a character's prop (a guitar, a drum kit) gets a picture of its own, laid into every clip its owner is in, so it stays the same
    // thing from shot to shot (#944). Off by default: three more reference pictures took about twice the render time in the A/B
    propPictures: boolean
    // how the picture looks, an id of shared/looks.ts or of your own (bun run looks) - '' = none: input/style.txt alone (#1277)
    look: string
    // how the video tells its story, an id of shared/deliveries.ts: rules applied to the planned shots by code. "auto" = the
    // planner proposes one with its reason, '' = none, the plan as the planner wrote it (#1277)
    delivery: string
}

// The lip-sync preview (#1016): the whole song as a close-up of a dummy singer, to judge the lyric timing before the real renders
export type LipsyncConfig = {
    // the factor on the pixels of videoResolution, like preview.scale (0.125 = a third of the width and height of the clips)
    lipsyncScale: number
    // 1 = one dummy sings everything, 2 = a second one sings the lines of the second singer (the clip cuts at each change)
    lipsyncDummies: 1 | 2
    // what the dummy looks like, as the subject of the preview prompt - no picture goes in, the model makes one up
    lipsyncDummy: string
    lipsyncDummy2: string
}
export const LIPSYNC_DUMMY = 'a plain adult man in his thirties with a neutral expression, short dark hair and a plain grey t-shirt'
export const LIPSYNC_DUMMY2 = 'a plain adult woman in her thirties with a neutral expression, long blond hair and a plain white t-shirt'

// a project may use another model than the settings - never another server or key
// thinking: per planning step, how much the model thinks (#1258)
export type LlmConfig = {llm: {model?: string; thinking?: Thinking}}

export type ProjectConfig = RenderConfig & PlanConfig & LlmConfig & LipsyncConfig

export const defaults: Omit<ProjectConfig, 'alignLyrics'> = {
    seed: -1,
    imageResolution: -1,
    videoResolution: -1,
    videoAspect: '16:9',
    videoSteps: -1,
    videoRefineSteps: -1,
    imageWorkflow: 'krea2-image',
    videoWorkflow: 'h3-ref2video-prism-2pass',
    renderEngine: 'comfy',
    videoWorkflowWan2gp: 'gen_video_with_refs/MiniMax H3 Ref2VA Pruned PDD 8 Steps',
    imageWorkflowWan2gp: 'gen_image/Krea 2 Turbo (8 Steps)',
    sequenceWorkflowWan2gp: 'gen_video/MiniMax H3 FL2VA Pruned PDD 8 Steps',
    songAudio: true,
    songWorkflow: 'yue2-song',
    songDuration: -1,
    sequenceSheets: true,
    sequenceWorkflow: 'h3-sequence-to-sheet-prism',
    pinStartFrame: true,
    contextFrames: 0,
    fightClips: false,
    vocalGap: 1.5,
    leakRetries: 0,
    qaRetries: 0,
    contentCheck: false,
    performerCheck: false,
    ghostReframe: false,
    finalFps: 24,
    interpolationModel: 'rife_v4.26_heavy.safetensors',
    finish: false,
    preview: {scale: 0.25, steps: 4},
    singers: [],
    singerVoice: 'auto',
    lyricsLanguage: 'en',
    continuity: 'never',
    locationView: 'auto',
    clipPrompt: 'full',
    strikingHand: 'hidden',
    propPictures: false,
    look: '',
    delivery: '',
    lipsyncScale: 0.125,
    lipsyncDummies: 1,
    lipsyncDummy: LIPSYNC_DUMMY,
    lipsyncDummy2: LIPSYNC_DUMMY2,
    llm: {},
}
export const workflowDir = join(import.meta.dir, '..', 'comfy', 'workflows')
/** Resolves a workflow only when the resulting file stays directly inside comfy/workflows. */
export function workflowPath(name: unknown): string | undefined {
    if (typeof name !== 'string' || !name || /[\\/\0]/.test(name)) return undefined
    const file = resolve(workflowDir, `${name}.ts`)
    const rel = relative(workflowDir, file)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
    return file
}

// What is wrong with a render setting, or undefined - the film's config checks these the same way
export const invalidJsonProblem = (error: unknown) =>
    `is not valid JSON (${error instanceof Error ? error.message : String(error)}) - fix it, or delete the file to use the defaults`
export const seedProblem = (value: unknown): string | undefined =>
    Number.isInteger(value) && (value as number) >= -1 ? undefined : `seed must be -1 or a whole number >= 0, got ${JSON.stringify(value)}`
export const resolutionProblem = (key: string, value: unknown): string | undefined =>
    value === -1 || (typeof value === 'number' && value > 0) || /^\d+x\d+$/.test(String(value))
        ? undefined
        : `${key} must be -1, megapixels like 1.1 or "WIDTHxHEIGHT", got ${JSON.stringify(value)}`
export const workflowProblem = (key: string, name: unknown): string | undefined => {
    const file = workflowPath(name)
    return file && existsSync(file) ? undefined : `${key}: no workflow comfy/workflows/${shownOf(name)}.ts`
}
export function llmProblem(llm: unknown): string | undefined {
    if (!llm || typeof llm !== 'object' || Array.isArray(llm)) return `llm must be an object like {"model": "…"}, got ${JSON.stringify(llm)}`
    const keys = Object.keys(llm).filter(key => key !== 'model' && key !== 'thinking')
    if (keys.length)
        return `llm: a project can only set "model" and "thinking" - the server and API key are in the settings (bun run setup llm), got ${keys.join(', ')}`
    const {model, thinking} = llm as {model?: unknown; thinking?: unknown}
    if (thinking !== undefined) {
        if (!thinking || typeof thinking !== 'object' || Array.isArray(thinking))
            return `llm.thinking must be an object like {"shotMoments": "off"}, got ${JSON.stringify(thinking)}`
        for (const [step, level] of Object.entries(thinking)) {
            if (!(THINKING_STEPS as readonly string[]).includes(step)) return `llm.thinking: no step "${step}" - one of ${THINKING_STEPS.join(', ')}`
            if (!(THINKING_LEVELS as readonly unknown[]).includes(level))
                return `llm.thinking.${step} must be one of ${THINKING_LEVELS.join(', ')}, got ${JSON.stringify(level)}`
        }
    }
    return model !== undefined && (typeof model !== 'string' || !model.trim())
        ? `llm.model must be a model id of the LLM server, got ${JSON.stringify(model)}`
        : undefined
}
export const aspectProblem = (value: unknown): string | undefined =>
    /^[1-9]\d*:[1-9]\d*$/.test(String(value)) ? undefined : `videoAspect must be an aspect ratio like "16:9", "9:16" or "2:3", got ${JSON.stringify(value)}`
export const stepsProblem = (key: string, value: unknown): string | undefined =>
    value === -1 || (Number.isInteger(value) && (value as number) >= 1)
        ? undefined
        : `${key} must be -1 (the workflow's own) or a whole number of steps from 1, got ${JSON.stringify(value)}`
export const contextFramesProblem = (value: unknown): string | undefined =>
    Number.isInteger(value) && (value as number) >= 0 && (value === 0 || (value as number) % 17 === 5)
        ? undefined
        : `contextFrames must be 0 (off) or 5 + 17·k frames - 22 or 39 - got ${JSON.stringify(value)}`
export const leakRetriesProblem = (value: unknown): string | undefined =>
    Number.isInteger(value) && (value as number) >= 0 ? undefined : `leakRetries must be a whole number, 0 or more, got ${JSON.stringify(value)}`
export const qaRetriesProblem = (value: unknown): string | undefined =>
    Number.isInteger(value) && (value as number) >= 0 ? undefined : `qaRetries must be a whole number, 0 or more, got ${JSON.stringify(value)}`
/** Not capped - only said: each retry is a whole render of the clip. */
export const qaRetriesNote = (value: number): string | undefined =>
    value > 2
        ? `qaRetries ${value}: a clip can be rendered up to ${value + 1} times - 1 or 2 is usually enough, as a black or standing take is rare`
        : undefined
export const finalFpsProblem = (value: unknown): string | undefined =>
    Number.isInteger(value) && (value as number) >= FPS && (value === FPS || multiplierFor(value as number))
        ? undefined
        : `finalFps must be ${FPS} (off) or a frame rate frame interpolation reaches from ${FPS}, e.g. 48 or 60, got ${JSON.stringify(value)}`
export const interpolationModelProblem = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim()
        ? undefined
        : `interpolationModel must be a file name in ComfyUI's models/frame_interpolation/, got ${JSON.stringify(value)}`
export const previewProblem = (value: unknown): string | undefined => {
    const preview = value as {scale?: unknown; steps?: unknown} | null
    return preview &&
        typeof preview === 'object' &&
        typeof preview.scale === 'number' &&
        preview.scale > 0 &&
        preview.scale <= 1 &&
        Number.isInteger(preview.steps) &&
        (preview.steps as number) >= 1
        ? undefined
        : `preview must be like {"scale": 0.25, "steps": 4} - scale above 0 up to 1, steps a whole number from 1, got ${JSON.stringify(value)}`
}
export const lipsyncScaleProblem = (value: unknown): string | undefined =>
    typeof value === 'number' && value > 0 && value <= 1
        ? undefined
        : `lipsyncScale must be a factor on the pixels above 0 up to 1, like 0.125, got ${JSON.stringify(value)}`
export const lipsyncDummiesProblem = (value: unknown): string | undefined =>
    value === 1 || value === 2
        ? undefined
        : `lipsyncDummies must be 1 (one dummy sings everything) or 2 (a second one for the second singer), got ${JSON.stringify(value)}`
export const lipsyncDummyProblem = (key: string, value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value)
        ? undefined
        : `${key} must be one line of text describing the dummy, got ${JSON.stringify(value)}`
export function finishSettingProblem(value: unknown): string | undefined {
    if (typeof value !== 'boolean') {
        if (!value || typeof value !== 'object' || Array.isArray(value))
            return `finish must be true, false or an object like {"sharpen": 0.3}, got ${JSON.stringify(value)}`
        const known = [...Object.keys(MILD_FINISH), 'look', 'lut', 'exposure', 'temperature', 'vignette']
        const unknown = Object.keys(value).filter(k => !known.includes(k))
        if (unknown.length) return `finish: unknown field(s) ${unknown.join(', ')} - known are ${known.join(', ')}`
    }
    const finishing = finishOf(value as boolean | Partial<Finish>)
    const wrong = finishing && finishProblem(finishing)
    return wrong ? `finish: ${wrong}` : undefined
}

export async function loadProjectConfig(projectDir: string): Promise<ProjectConfig> {
    const file = join(projectDir, 'config.json')
    const fail = (message: string): never => {
        throw new Error(`${file}: ${message}`)
    }
    let raw: Partial<ProjectConfig> = {}
    if (existsSync(file)) {
        try {
            raw = await Bun.file(file).json()
        } catch (e) {
            fail(invalidJsonProblem(e))
        }
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object like {"seed": 42}')
    const merged = {...defaults, ...raw}
    const config: ProjectConfig = {...merged, alignLyrics: raw.alignLyrics ?? (Array.isArray(merged.singers) && merged.singers.length > 0)}

    // the keys of `config` can't be the allowed ones - a typo'd key from `raw` is in there too
    // "postwork": the steps on the finished video (lib/postwork/), read by their own commands - only checked here
    warnUnknownKeys(raw, [...Object.keys(defaults), 'alignLyrics', 'postwork'], file)
    const postworkWrong = (raw as {postwork?: unknown}).postwork === undefined ? undefined : postworkProblem((raw as {postwork?: unknown}).postwork)
    if (postworkWrong) fail(postworkWrong)

    const seedWrong = seedProblem(config.seed)
    if (seedWrong) fail(seedWrong)
    const previewWrong = previewProblem(config.preview)
    if (previewWrong) fail(previewWrong)
    for (const key of ['imageResolution', 'videoResolution'] as const) {
        const wrong = resolutionProblem(key, config[key])
        if (wrong) fail(wrong)
    }
    const aspectWrong = aspectProblem(config.videoAspect)
    if (aspectWrong) fail(aspectWrong)
    for (const key of ['videoSteps', 'videoRefineSteps'] as const) {
        const wrong = stepsProblem(key, config[key])
        if (wrong) fail(wrong)
    }
    if (typeof config.songAudio !== 'boolean') fail(`songAudio must be true or false, got ${JSON.stringify(config.songAudio)}`)
    const contextWrong = contextFramesProblem(config.contextFrames)
    if (contextWrong) fail(contextWrong)
    if (typeof config.pinStartFrame !== 'boolean') fail(`pinStartFrame must be true or false, got ${JSON.stringify(config.pinStartFrame)}`)
    if (typeof config.vocalGap !== 'number' || config.vocalGap < 0)
        fail(`vocalGap must be 0 (off) or a number of seconds like 1.5, got ${JSON.stringify(config.vocalGap)}`)
    if (typeof config.fightClips !== 'boolean') fail(`fightClips must be true or false, got ${JSON.stringify(config.fightClips)}`)
    for (const problem of [finalFpsProblem(config.finalFps), finishSettingProblem(config.finish), interpolationModelProblem(config.interpolationModel)])
        if (problem) fail(problem)
    for (const problem of [
        lipsyncScaleProblem(config.lipsyncScale),
        lipsyncDummiesProblem(config.lipsyncDummies),
        lipsyncDummyProblem('lipsyncDummy', config.lipsyncDummy),
        lipsyncDummyProblem('lipsyncDummy2', config.lipsyncDummy2),
    ])
        if (problem) fail(problem)
    const leakWrong = leakRetriesProblem(config.leakRetries)
    if (leakWrong) fail(leakWrong)
    const qaWrong = qaRetriesProblem(config.qaRetries)
    if (qaWrong) fail(qaWrong)
    const qaNote = qaRetriesNote(config.qaRetries)
    if (qaNote) log.warn(`${file}: ${qaNote}`)
    for (const key of ['contentCheck', 'performerCheck', 'ghostReframe'] as const)
        if (typeof config[key] !== 'boolean') fail(`${key} must be true or false, got ${JSON.stringify(config[key])}`)
    if (typeof config.look !== 'string' || (config.look && !/^[a-z0-9][a-z0-9-]{0,40}$/.test(config.look)))
        fail(`look must be the id of a look or "", got ${JSON.stringify(config.look)}`)
    if (config.delivery !== '' && config.delivery !== 'auto' && !deliveryOf(config.delivery))
        fail(`delivery must be "", "auto" or one of ${DELIVERIES.map(d => d.id).join(', ')}, got ${JSON.stringify(config.delivery)}`)
    if (typeof config.sequenceSheets !== 'boolean') fail(`sequenceSheets must be true or false, got ${JSON.stringify(config.sequenceSheets)}`)
    if (config.renderEngine !== 'comfy' && config.renderEngine !== 'wan2gp')
        fail(`renderEngine must be "comfy" or "wan2gp", got ${JSON.stringify(config.renderEngine)}`)
    for (const key of ['videoWorkflowWan2gp', 'imageWorkflowWan2gp', 'sequenceWorkflowWan2gp'] as const)
        if (typeof config[key] !== 'string' || (config.renderEngine === 'wan2gp' && !/^[\w-]+\/\S/.test(config[key])))
            fail(`${key} must be a wan2gp template as "<task>/<name>" (e.g. "${defaults[key]}"), got ${JSON.stringify(config[key])}`)
    for (const key of ['imageWorkflow', 'videoWorkflow', 'songWorkflow', 'sequenceWorkflow'] as const) {
        const wrong = workflowProblem(key, config[key])
        if (wrong) fail(wrong)
    }
    if (!Number.isFinite(config.songDuration) || (config.songDuration !== -1 && config.songDuration <= 0)) {
        fail(`songDuration must be -1 (the workflow's own default) or a positive number of seconds, got ${JSON.stringify(config.songDuration)}`)
    }

    if (!Array.isArray(config.singers) || config.singers.some(s => typeof s !== 'string' || !s.trim())) {
        fail(`singers must be a list of character names, e.g. ["auto"] or ["Thorin"], got ${JSON.stringify(config.singers)}`)
    }
    if (config.singers.includes('auto') && config.singers.length > 1)
        fail(`singers: "auto" can't be combined with names, got ${JSON.stringify(config.singers)}`)
    if (!['auto', 'female', 'male', 'mixed'].includes(config.singerVoice))
        fail(`singerVoice must be "auto", "female", "male" or "mixed", got ${JSON.stringify(config.singerVoice)}`)
    if (typeof config.lyricsLanguage !== 'string' || !languageName(config.lyricsLanguage)) {
        fail(`lyricsLanguage must be a language code like "en" or "de", got ${JSON.stringify(config.lyricsLanguage)}`)
    }
    if (config.locationView !== 'auto' && (!Number.isInteger(config.locationView) || config.locationView < -1 || config.locationView > 4))
        fail(`locationView must be -1 (the whole sheet), the number of a view, 0 to 4, or "auto", got ${JSON.stringify(config.locationView)}`)
    if (config.clipPrompt !== 'full' && config.clipPrompt !== 'compact')
        fail(`clipPrompt must be "full" or "compact", got ${JSON.stringify(config.clipPrompt)}`)
    if (config.strikingHand !== 'hidden' && config.strikingHand !== 'shown')
        fail(`strikingHand must be "hidden" or "shown", got ${JSON.stringify(config.strikingHand)}`)
    if (typeof config.propPictures !== 'boolean') fail(`propPictures must be true or false, got ${JSON.stringify(config.propPictures)}`)
    if (!['auto', 'always', 'never'].includes(config.continuity))
        fail(`continuity must be "auto", "always" or "never", got ${JSON.stringify(config.continuity)}`)
    if (typeof config.alignLyrics !== 'boolean') fail(`alignLyrics must be true or false, got ${JSON.stringify(config.alignLyrics)}`)
    if (config.singers.length && !config.alignLyrics) fail('singers need the lyrics timing - remove "alignLyrics": false')

    const llmWrong = llmProblem(config.llm)
    if (llmWrong) fail(llmWrong)
    return config
}

// "en" -> "English", undefined for codes that aren't a language
export function languageName(code: string) {
    try {
        const name = new Intl.DisplayNames(['en'], {type: 'language', fallback: 'none'}).of(code)
        return name && name.toLowerCase() !== code.toLowerCase() ? name : undefined
    } catch {
        return undefined
    }
}
