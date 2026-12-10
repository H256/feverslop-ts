import {DELIVERIES} from '../../shared/deliveries.ts'
import {LOOKS} from '../../shared/looks.ts'
import {renameHeld} from '../previous-output.ts'
// The render settings of a project - config.json - as the workspace's Settings page and `bun run config` have them (#576): what can be
// chosen and how, what the project has now, and what a change would do: whether the loader takes it, and which rendered clips and
// pictures it makes stale. Nothing is rendered or planned by a change; the next run finds what is stale, as ever.
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {continuityImpact} from '../inputs.ts'
import {readJson} from './preproduction/base.ts'
import type {Project} from '../project.ts'
import {loadProjectConfig, qaRetriesNote, workflowDir} from '../config.ts'
import {type Finish, finishOf, MILD_FINISH} from '../finish.ts'
import {withProjectLock} from '../lock.ts'
import {readEditorFreshness, type EditorTarget} from './project.ts'
import type {ConfigChange, ConfigImpact, ConfigResult, ConfigView, SettingView} from '../../shared/workspace.ts'
import {kindOf} from './kinds.ts'
import {THINKING_LEVELS, THINKING_STEPS} from '../settings.ts'
import {shownOf} from '../text.ts'

export type {ConfigChange, ConfigImpact, ConfigResult, ConfigView, SettingView} from '../../shared/workspace.ts'

type WorkflowKind = 'video' | 'film' | 'image' | 'sequence' | 'other'
/** The workflow files by what they render, read from the options type of each file - a copy of a workflow is found as the original is. */
export function workflowsByKind(): Record<WorkflowKind, string[]> {
    const types: Record<string, WorkflowKind> = {
        VideoWorkflowOptions: 'video',
        FilmVideoWorkflowOptions: 'film',
        ImageWorkflowOptions: 'image',
        SequenceWorkflowOptions: 'sequence',
    }
    const found: Record<WorkflowKind, string[]> = {video: [], film: [], image: [], sequence: [], other: []}
    // by name, not by file name: h3-ref2video comes before h3-ref2video-2pass (the '-' sorts before the '.' of '.ts')
    for (const name of readdirSync(workflowDir)
        .filter(f => f.endsWith('.ts'))
        .map(f => f.slice(0, -3))
        .sort()) {
        const type = /\bopts: (\w+)/.exec(readFileSync(join(workflowDir, `${name}.ts`), 'utf8'))?.[1]
        found[(type && types[type]) || 'other'].push(name)
    }
    return found
}

type Definition = Omit<SettingView, 'value' | 'default' | 'own' | 'choices'> & {
    for: 'both' | 'music' | 'film'
    choices?: (target: EditorTarget) => {value: unknown; label: string}[]
}
const inKind = (kind: WorkflowKind | ((target: EditorTarget) => WorkflowKind)) => (target: EditorTarget) => {
    const names = workflowsByKind()[typeof kind === 'function' ? kind(target) : kind]
    return names.map(name => ({value: name, label: name}))
}
const yesNo = [
    {value: true, label: 'on'},
    {value: false, label: 'off'},
]

/** What can be set, in the order the page shows it. Anything else in config.json (singers, the language, ...) is edited where it belongs, or by hand. */
const DEFINITIONS: Definition[] = [
    {
        key: 'videoWorkflow',
        label: 'Video workflow',
        group: 'Workflows',
        control: 'select',
        for: 'both',
        choices: inKind(t => (t.kind === 'film' ? 'film' : 'video')),
        note: 'Renders the clips. Another one makes every rendered clip stale - the workflow is part of what a clip is made from.',
    },
    {
        key: 'imageWorkflow',
        label: 'Image workflow',
        group: 'Workflows',
        control: 'select',
        for: 'both',
        choices: inKind('image'),
        note: 'Renders the pictures of the characters and places. Another one makes the rendered pictures stale.',
    },
    {
        key: 'sequenceSheets',
        label: 'Reference sheets',
        group: 'Workflows',
        control: 'select',
        for: 'both',
        choices: () => yesNo,
        note: 'Every character and place gets a multi-view sheet from a short turnaround video, not one flat picture. Off saves render time while you iterate.',
    },
    {
        key: 'renderEngine',
        label: 'Render engine',
        group: 'Workflows',
        control: 'select',
        for: 'music',
        choices: () => [
            {value: 'comfy', label: 'ComfyUI'},
            {value: 'wan2gp', label: 'wan2gp (GPUs under 24 GB)'},
        ],
        note: 'The one engine this project renders on: only servers of that engine get its jobs - clips of the two look too different to mix. wan2gp renders the clips in a short form of their prompts and its pictures and sheets on its own templates (docs/wan2gp.md). A change makes every rendered clip stale.',
    },
    {
        key: 'videoWorkflowWan2gp',
        label: 'Clip template on wan2gp',
        group: 'Workflows',
        control: 'text',
        for: 'music',
        note: 'The wan2gp template a clip renders with when the render engine is wan2gp (docs/wan2gp.md).',
    },
    {
        key: 'imageWorkflowWan2gp',
        label: 'Picture template on wan2gp',
        group: 'Workflows',
        control: 'text',
        for: 'music',
        note: 'The wan2gp gen_image template the pictures render with when the render engine is wan2gp. Also the anchor of a reference sheet.',
    },
    {
        key: 'sequenceWorkflowWan2gp',
        label: 'Sheet template on wan2gp',
        group: 'Workflows',
        control: 'text',
        for: 'music',
        note: 'The wan2gp gen_video template (FL2VA, first frame) the turnaround video of a reference sheet renders with when the render engine is wan2gp.',
    },
    {
        key: 'sequenceWorkflow',
        label: 'Sheet workflow',
        group: 'Workflows',
        control: 'select',
        for: 'music',
        choices: inKind('sequence'),
        note: 'Renders the turnaround video of a reference sheet.',
    },
    {
        key: 'videoResolution',
        label: 'Video size',
        group: 'Size',
        control: 'text',
        for: 'both',
        auto: {value: -1, label: 'Workflow default'},
        note: 'Megapixels like 1.2 or a fixed size like 1280x720; empty for the size the workflow has. A two-pass workflow takes it as the final size.',
    },
    {
        key: 'imageResolution',
        label: 'Picture size',
        group: 'Size',
        control: 'text',
        for: 'both',
        auto: {value: -1, label: 'Workflow default'},
        note: 'As the video size, for the pictures: megapixels or WIDTHxHEIGHT; empty for the size the workflow has.',
    },
    {
        key: 'videoAspect',
        label: 'Aspect ratio',
        group: 'Size',
        control: 'text',
        for: 'both',
        note: "The clips' ratio: 16:9, 9:16 for portrait, 12:5 for scope.",
    },
    {
        key: 'videoSteps',
        label: 'Sampling steps',
        group: 'Sampling',
        control: 'number',
        for: 'music',
        auto: {value: -1, label: 'Workflow default'},
        note: 'Empty: the workflow has its own (8 with the turbo LoRA, 20 of the base model, 4 of the PRISM two-pass). The one pass of a single-pass workflow, or pass 1 of a two-pass one. A change makes the rendered clips stale.',
    },
    {
        key: 'videoRefineSteps',
        label: 'Refine steps (pass 2)',
        group: 'Sampling',
        control: 'number',
        for: 'music',
        auto: {value: -1, label: 'Workflow default'},
        note: 'Empty: the workflow has its own (2 with PRISM, 4 with the base model). Only a two-pass workflow has a pass 2. More steps draw more skin detail - too many make it harsh.',
    },
    {
        key: 'continuity',
        label: 'Continuity',
        group: 'Continuing clips',
        control: 'select',
        for: 'both',
        choices: target =>
            target.kind === 'film'
                ? [
                      {value: 'never', label: 'never: every clip is its own cut'},
                      {value: 'auto', label: 'auto: where the shot planning marked a take that goes on'},
                      {value: 'scene', label: 'scene: every clip of a scene but its first'},
                  ]
                : [
                      {value: 'never', label: 'never: every clip is its own cut'},
                      {value: 'auto', label: 'auto: the beats the story planning marked continuous'},
                      {value: 'always', label: 'always: every clip of a beat but its first'},
                  ],
        note: 'Which clips go on from the last frame of the clip before, without a cut. The drift of a clip is carried on and grows - see "Continuous scenes". In a music video another one redoes the blocking.',
    },
    {
        key: 'contextFrames',
        label: 'Context frames',
        group: 'Continuing clips',
        control: 'number',
        for: 'both',
        note: 'A clip that goes on from the one before starts on this many of its last frames: 0 = off, else 5 + 17·k - 22 or 39. Needs a continuity other than "never".',
    },
    {
        key: 'pinStartFrame',
        label: 'Pin the first frame',
        group: 'Continuing clips',
        control: 'select',
        for: 'music',
        choices: () => yesNo,
        note: 'A continuing clip is pinned to the last frame of the clip before it, not only given it as a picture.',
    },
    {
        key: 'clipPrompt',
        label: 'Clip prompt',
        group: 'Sampling',
        control: 'select',
        for: 'music',
        choices: () => [
            {value: 'full', label: 'full: as the planner wrote it'},
            {value: 'compact', label: 'compact: every movement told once'},
        ],
        note: 'How a clip prompt is worded. Compact leaves a movement to the action of the shot instead of telling it again per person, and writes the shot sentence in its natural order. To render the two against each other: a change makes every rendered clip stale.',
    },
    {
        key: 'strikingHand',
        label: 'Striking hand',
        group: 'Sampling',
        control: 'select',
        for: 'music',
        choices: () => [
            {value: 'hidden', label: 'hidden: guitar and bass from the chest up'},
            {value: 'shown', label: 'shown: the whole pose'},
        ],
        note: "A guitar or bass player in a medium or close shot. The video model moves the striking hand in even strokes, never in the song's rhythm (triplets, a gallop): hidden keeps it out of the frame, the body moving with the beat. Each shot can differ in its shot panel. A change makes the clips with such shots stale.",
    },
    {
        key: 'propPictures',
        label: 'Prop pictures',
        group: 'Sampling',
        control: 'select',
        for: 'music',
        choices: () => yesNo,
        note: "A character's prop - a guitar, a drum kit - gets a picture of its own, laid into every clip its owner is in, so it stays the same thing from shot to shot. The characters and the places are then drawn without their props. Each prop picture is one more reference: a clip with three of them took about twice the render time. A change in a planned project draws the looks again and plans anew what is built on them.",
    },
    {
        key: 'seed',
        label: 'Seed',
        group: 'Seed and retries',
        control: 'number',
        for: 'both',
        auto: {value: -1, label: 'Random every render'},
        note: 'Empty: a new random seed with every render. A whole number from 0 is fixed: every clip gets a seed of its own from it, and rendering again gives the same clip. The retries below need a random seed.',
    },
    {
        key: 'leakRetries',
        label: 'Backdrop retries',
        group: 'Seed and retries',
        control: 'number',
        for: 'both',
        note: 'A clip that came out as the reference pictures lined up on their grey backdrop is rendered again with another seed, up to this often. 0 = off. Each retry is a whole render.',
    },
    {
        key: 'qaRetries',
        label: 'Black or frozen retries',
        group: 'Seed and retries',
        control: 'number',
        for: 'both',
        note: 'A clip with black frames or a picture that stands still is rendered again with a derived seed, and the better take kept. 0 = off. Each retry is a whole render.',
    },
    {
        key: 'performerCheck',
        label: 'Check the performer',
        group: 'Seed and retries',
        control: 'select',
        for: 'music',
        choices: () => yesNo,
        note: "The model that reads pictures looks at each rendered clip: a face that is not the character's, a mouth shut while its line is sung. With retries set, such a clip is rendered again and the better take kept. Calls per shot and sung line.",
    },
    {
        key: 'ghostReframe',
        label: 'Reframe a ghosted shot',
        group: 'Seed and retries',
        control: 'select',
        for: 'music',
        choices: () => yesNo,
        note: 'When the best take of a clip still shows a doubled or see-through face (Check the performer), its shot gets a direct edit: one size wider, the camera pushing in slowly. The next run renders it so; Undo in the shot panel takes it back.',
    },
    {
        key: 'delivery',
        label: 'Delivery',
        group: 'Delivery and look',
        control: 'select',
        for: 'music',
        choices: () => [
            {value: '', label: 'none - the plan as written'},
            {value: 'auto', label: 'chosen by the planner'},
            ...DELIVERIES.map(d => ({value: d.id, label: `${d.name} - ${d.about}`})),
        ],
        note: 'How the video tells its story, as rules the code applies to the planned shots: cameras, shots without a face, how often a singer is on screen, the shortest shot. The next plan run applies it; clips it changes turn stale.',
    },
    {
        key: 'look',
        label: 'Look',
        group: 'Delivery and look',
        control: 'select',
        for: 'music',
        choices: () => [{value: '', label: 'none - input/style.txt alone'}, ...LOOKS.map(l => ({value: l.id, label: l.name}))],
        note: 'How the picture looks. Changed here, the next plan run plans again from the look; the Look page changes it and keeps what is planned.',
    },
    {
        key: 'llm.model',
        label: 'Language model',
        group: 'Language model',
        control: 'text',
        for: 'both',
        note: 'A model id of the LLM server for the plan runs of this project - empty: the one of the settings (bun run setup llm). The same as --llm-model for every run; only the model, the server stays.',
    },
    // how much the model thinks in the steps that cost the most tokens (#1258) - "default" keeps what each call asks for
    ...THINKING_STEPS.map((step): Definition => ({
        key: `llm.thinking.${step}`,
        label: step === 'other' ? 'Thinking: all other steps' : `Thinking: ${step}`,
        group: 'Language model',
        control: 'select',
        for: 'both',
        choices: () => THINKING_LEVELS.map(level => ({value: level, label: level})),
        note:
            step === 'shotMoments'
                ? 'How much the model thinks while it writes the shots - by far the most tokens of a plan. default is off since it was about nine times faster on a 35B model and judged as good or better (#1250).'
                : step === 'beats' || step === 'blocking'
                  ? 'How much the model thinks in this step. default is off: about eight times faster on a 27B model, judged as good or better (#1250).'
                  : step === 'other'
                    ? 'How much the model thinks in all other steps. default: what each step asks for - off for the character looks and descriptions and the location descriptions and layouts (about nine times faster on a 27B model, #1250). Models with only on and off (Qwen 3.5/3.6) treat any effort level as on.'
                    : 'How much the model thinks in this step. off: fastest; default: what the step asks for. Models with only on and off (Qwen 3.5/3.6) treat any effort level as on.',
    })),
    {
        key: 'finalFps',
        label: 'Final frame rate',
        group: 'Final video',
        control: 'number',
        for: 'both',
        note: '24 = off. 48 or 60 add a second final video with more frames, by interpolation (a ComfyUI job per clip).',
    },
    {
        key: 'interpolationModel',
        label: 'Interpolation model',
        group: 'Final video',
        control: 'text',
        for: 'both',
        note: "A file in ComfyUI's models/frame_interpolation/ (RIFE or FILM).",
    },
    {
        key: 'finish',
        label: 'Finish',
        group: 'Finish',
        control: 'select',
        for: 'both',
        choices: () => [
            {value: false, label: 'off'},
            {value: true, label: 'on'},
        ],
        note: 'A grade, sharpen and grain of the final video, written next to it as <name>-finished.mp4 - the video itself stays as it is. Off forgets the values below.',
    },
    {
        key: 'finish.blackLevel',
        label: 'Black level',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.005,
        for: 'both',
        note: 'Of the range taken as black, 0-1: the clips come out a little milky, this makes their darks dark again.',
    },
    {
        key: 'finish.whiteLevel',
        label: 'White level',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.005,
        for: 'both',
        note: 'Of the range taken as white, 0-1, above the black level.',
    },
    {
        key: 'finish.contrast',
        label: 'Contrast',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.01,
        for: 'both',
        note: '1 = unchanged.',
    },
    {
        key: 'finish.saturation',
        label: 'Saturation',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.01,
        for: 'both',
        note: '1 = unchanged.',
    },
    {
        key: 'finish.sharpen',
        label: 'Sharpen',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.05,
        for: 'both',
        note: 'A contrast-adaptive sharpen, 0-1: 0 = off.',
    },
    {
        key: 'finish.colorMatch',
        label: 'Colour match',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.05,
        for: 'both',
        note: 'Every clip this part of the way (0-1) to one reference in black, white and mean colour, so the cuts do not jump. 0 = off.',
    },
    {
        key: 'finish.colorReference',
        label: 'Colour reference',
        group: 'Finish',
        needs: 'finish',
        control: 'text',
        for: 'both',
        note: 'The clip the others are matched to, like slot-014 - empty: the median of all clips. Only with a colour match.',
    },
    {
        key: 'finish.grain',
        label: 'Film grain',
        group: 'Finish',
        needs: 'finish',
        control: 'number',
        step: 0.5,
        for: 'both',
        note: 'Over everything, last, 0-100: 0 = off, about 3 is light.',
    },
    {
        key: 'lipsyncScale',
        label: 'Size of the preview',
        group: 'Lip-sync preview',
        control: 'number',
        step: 0.005,
        for: 'music',
        note: 'The Timing page can render the whole song as a close-up of a dummy singer, to judge the lyric timing before the real renders. This is the factor on the pixels of the video size: 0.125 is about a third of the width and height. Only the size is smaller - the workflow and its steps are the ones above. A change makes the previews made so far outdated.',
    },
    {
        key: 'lipsyncDummies',
        label: 'Dummy singers',
        group: 'Lip-sync preview',
        control: 'select',
        for: 'music',
        choices: () => [
            {value: 1, label: '1: one dummy sings everything'},
            {value: 2, label: '2: a second dummy sings the lines of the second singer, with a cut at each change'},
        ],
        note: 'Who sings in the preview. The singers are the ones of the Singers page; with one dummy the cuts are those of the song only.',
    },
    {
        key: 'lipsyncDummy',
        multiline: true,
        label: 'First dummy',
        group: 'Lip-sync preview',
        control: 'text',
        for: 'music',
        note: 'What the dummy looks like, as one line of text: the subject of the preview prompt. No picture goes in - the video model makes the face up.',
    },
    {
        key: 'lipsyncDummy2',
        multiline: true,
        label: 'Second dummy',
        group: 'Lip-sync preview',
        control: 'text',
        for: 'music',
        note: 'The same for the second dummy; only used with two dummies.',
    },
]
const definitionsOf = (target: EditorTarget) => DEFINITIONS.filter(d => d.for === 'both' || d.for === target.kind)

const configFile = (target: EditorTarget) => join(target.dir, 'config.json')
/** What config.json says - only what the user wrote. */
function ownSettings(target: EditorTarget): Record<string, unknown> {
    if (!existsSync(configFile(target))) return {}
    const raw: unknown = JSON.parse(readFileSync(configFile(target), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config.json must be a JSON object like {"seed": 42}')
    return raw as Record<string, unknown>
}

/** The loader's answer for these settings, as it would be for the file: checked in a folder of its own, so a wrong value is never written. */
async function loadWith(target: EditorTarget, settings: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), 'project-config-'))
    try {
        writeFileSync(join(dir, 'config.json'), JSON.stringify(settings))
        return await kindOf(target).config(dir)
    } finally {
        rmSync(dir, {recursive: true, force: true})
    }
}
const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^.*?config\.json: /, '')
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export async function readConfig(target: EditorTarget): Promise<ConfigView> {
    const own = ownSettings(target)
    const config = (await loadWith(target, own)) as unknown as Record<string, unknown>
    const base = kindOf(target).defaults as Record<string, unknown>
    return {
        settings: definitionsOf(target).map(({for: _, choices, ...definition}): SettingView => {
            // the finish: on or off, and each of its fields on its own - config.json has them in one object
            if (definition.key === 'finish' || finishField(definition.key)) {
                return {
                    ...definition,
                    value: settingIn(own, definition.key, base),
                    default: settingIn({}, definition.key, base),
                    own: ownFinish(own, definition.key),
                    ...(choices ? {choices: choices(target)} : {}),
                }
            }
            // the language model: the one field of config.json's llm object a project can set
            if (definition.key.startsWith('llm.'))
                return {
                    ...definition,
                    value: settingIn(own, definition.key) ?? (definition.key === LLM_MODEL ? undefined : 'default'),
                    default: definition.key === LLM_MODEL ? undefined : 'default',
                    own: settingIn(own, definition.key) !== undefined,
                    ...(choices ? {choices: choices(target)} : {}),
                }
            const value = config[definition.key]
            const offered = choices?.(target)
            return {
                ...definition,
                value,
                default: base[definition.key],
                own: definition.key in own,
                // what the project has is always among the choices - a workflow of its own, a custom finish
                ...(offered
                    ? {
                          choices: offered.some(c => same(c.value, value))
                              ? offered
                              : [...offered, {value, label: typeof value === 'object' ? `custom: ${JSON.stringify(value)}` : shownOf(value)}],
                      }
                    : {}),
            }
        }),
    }
}

/** The settings with the change put in: `null` takes a key out, to its default. */
function applied(own: Record<string, unknown>, change: ConfigChange): Record<string, unknown> {
    const next = {...own}
    for (const [key, value] of Object.entries(change)) {
        if (value === null) delete next[key]
        else next[key] = value
    }
    return next
}

/**
 * The project's language model and thinking, config.json's {"llm": {"model": …, "thinking": {…}}}: `llm.model` and
 * `llm.thinking.<step>` folded into that object. Empty, null or "default" takes a field out - the settings' model, the call's
 * own thinking then - and an llm object with nothing left in it goes.
 */
const LLM_MODEL = 'llm.model'
export function foldLlm(own: Record<string, unknown>, change: ConfigChange): ConfigChange {
    const keys = Object.keys(change).filter(key => key.startsWith('llm.'))
    if (!keys.length) return change
    const was = (own.llm ?? {}) as {model?: string; thinking?: Record<string, string>}
    const llm = {...was, thinking: {...was.thinking}}
    for (const key of keys) {
        const value = change[key]
        const gone = value === null || value === 'default' || (typeof value === 'string' && !value.trim())
        if (key === LLM_MODEL) {
            if (gone) delete llm.model
            else llm.model = String(value).trim()
        } else {
            const step = key.slice('llm.thinking.'.length)
            if (gone) delete llm.thinking[step]
            else llm.thinking[step] = String(value)
        }
    }
    const rest = Object.fromEntries(Object.entries(change).filter(([key]) => !key.startsWith('llm.')))
    const {thinking, ...model} = llm
    const next = {...model, ...(Object.keys(thinking).length ? {thinking} : {})}
    return {...rest, llm: Object.keys(next).length ? next : null}
}

/** `finish.grain` -> `grain`: a field of the finish object, set on its own. */
const finishField = (key: string) => (key.startsWith('finish.') ? (key.slice(7) as keyof Finish) : undefined)

/**
 * A change as config.json takes it: the finish's fields (`finish.grain`) folded into its object. A field set turns the
 * finish on, one at its default is taken out of the object, and an object with nothing in it is the plain `true`. Off
 * writes no finish at all - the default.
 */
export function foldFinish(own: Record<string, unknown>, change: ConfigChange): ConfigChange {
    const fields = Object.keys(change).filter(key => finishField(key))
    if (!fields.length) return change
    const rest = Object.fromEntries(Object.entries(change).filter(([key]) => key !== 'finish' && !finishField(key)))
    const given = change.finish
    const was = own.finish ?? false
    const object: Record<string, unknown> =
        given && typeof given === 'object' ? {...given} : was && typeof was === 'object' ? {...(was as Record<string, unknown>)} : {}
    for (const key of fields) {
        const field = finishField(key)!
        const value = change[key]
        if (value === null || JSON.stringify(value) === JSON.stringify(MILD_FINISH[field])) delete object[field]
        else object[field] = value
    }
    const on = 'finish' in change ? given !== null && given !== false : true
    if (!on) return {...rest, finish: null}
    return {...rest, finish: Object.keys(object).length ? object : true}
}

/** What a setting is in these settings of config.json (`base`: the defaults) - a finish field as the finish has it. */
function settingIn(settings: Record<string, unknown>, key: string, base?: Record<string, unknown>): unknown {
    if (key.startsWith('llm.'))
        return key
            .split('.')
            .slice(1)
            .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], settings.llm)
    const field = finishField(key)
    if (key !== 'finish' && !field) return settings[key]
    const finish = finishOf((settings.finish ?? base?.finish ?? false) as boolean | Partial<Finish>)
    return field ? (finish ?? MILD_FINISH)[field] : !!finish
}
/** Whether config.json has this finish setting written: the finish at all, or this field of its object. */
const ownFinish = (own: Record<string, unknown>, key: string) => {
    const field = finishField(key)
    return field ? typeof own.finish === 'object' && own.finish !== null && field in own.finish : 'finish' in own
}

const NOTHING = {clips: [] as string[], pictures: [] as string[]}

function settingsWith(own: Record<string, unknown>, change: ConfigChange) {
    const trimmed = Object.fromEntries(Object.entries(change).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]))
    return applied(own, foldLlm(own, foldFinish(own, trimmed)))
}

/** What a change would do, without doing it: whether the loader takes it, which keys change, and what goes stale. */
export async function previewConfig(target: EditorTarget, change: ConfigChange): Promise<ConfigImpact> {
    const known = definitionsOf(target).map(d => d.key)
    const unknown = Object.keys(change).filter(key => !known.includes(key))
    const own = ownSettings(target)
    const next = settingsWith(own, change)
    const changed = Object.keys(change).filter(key => known.includes(key) && !same(settingIn(own, key), settingIn(next, key)))
    // a finish written whole another way (an object for `true`): still a change of the file
    if ('finish' in change && !changed.includes('finish') && !same(own.finish, next.finish)) changed.push('finish')
    if (unknown.length) {
        return {
            problems: [`${unknown.join(', ')}: not a setting here - the settings are ${known.join(', ')}; anything else in config.json is edited by hand`],
            changed,
            stale: NOTHING,
            rendered: {clips: 0, pictures: 0},
            notes: [],
        }
    }
    let config
    try {
        config = await loadWith(target, next)
    } catch (e) {
        return {problems: [problemOf(e)], changed, stale: NOTHING, rendered: {clips: 0, pictures: 0}, notes: []}
    }
    const [before, after] = await Promise.all([readEditorFreshness(target), readEditorFreshness(target, config)])
    const goes = (was: Record<string, string>, now: Record<string, string>) => Object.keys(now).filter(id => now[id] === 'stale' && was[id] !== 'stale')
    let planningNote: string | undefined
    if (target.kind === 'music' && changed.some(key => key === 'continuity' || key === 'contextFrames') && 'fightClips' in config) {
        const data = readJson<Project>(join(target.dir, 'project.json')) ?? {}
        const before = continuityImpact(data, await loadProjectConfig(target.dir))
        const after = continuityImpact(data, config)
        if (after.recut && !before.recut) planningNote = 'The next run cuts the song again and replans every beat because a clip exceeds the new limit.'
        else if (!after.recut && after.beats.length && (before.recut || !same(before.beats, after.beats))) {
            const count = after.beats.length
            planningNote = `The next run keeps the cut and replans the blocking and shots of ${count} ${count === 1 ? 'beat' : 'beats'}.`
        }
    }
    const notes = [
        planningNote,
        qaRetriesNote(config.qaRetries),
        config.contextFrames > 0 && config.continuity === 'never'
            ? `contextFrames ${config.contextFrames} does nothing while continuity is "never" - no clip goes on from the one before`
            : undefined,
        config.seed !== -1 && (config.leakRetries > 0 || config.qaRetries > 0)
            ? 'a fixed seed: rendering a clip again gives the same clip, so the retries change nothing - empty the seed for a random one'
            : undefined,
    ].filter((note): note is string => !!note)
    return {
        problems: [],
        changed,
        stale: {clips: goes(before.clips, after.clips), pictures: goes(before.pictures, after.pictures)},
        rendered: {clips: Object.keys(before.clips).length, pictures: Object.keys(before.pictures).length},
        notes,
    }
}

/** Writes a change that is whole and takes. Under the project's lock: no run is going on, and none starts meanwhile. */
export async function writeConfig(target: EditorTarget, change: ConfigChange): Promise<ConfigResult> {
    return withProjectLock(target.dir, target.id, async () => {
        const impact = await previewConfig(target, change)
        if (impact.problems.length || !impact.changed.length) return {...impact, written: false}
        const own = ownSettings(target)
        const text = `${JSON.stringify(settingsWith(own, change), null, 2)}\n`
        // whole or not at all: a file a run is reading is never half written
        const temporary = `${configFile(target)}.tmp`
        writeFileSync(temporary, text)
        renameHeld(temporary, configFile(target))
        return {...impact, written: true}
    })
}
