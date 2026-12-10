import {usageArgs} from './command-schema.ts'
import {creditsCommand, descriptionCommand, finishCommand, introCommand, labelCommand, publicationCommand} from './postwork/commands.ts'
import {refinishCommand} from './refinish-command.ts'
import {timingCommand} from './timing-command.ts'
import {lipsyncCommand} from './lipsync-command.ts'
import {filmCommand, planCommand} from './pipeline-commands.ts'
import {helpDetails} from './cli-help.ts'
import {activeJobs, cancelJobs} from './comfy-cancel.ts'
import {configureOutput, failRun, formatDuration, log, printBanner, runLogFile, runResult, runWarnings, setOutput, styles} from './log.ts'

// Shared options are consumed before each tool's own parser. Never inspect values after `--`.
type CommandSpec = {
    args: string
    description: string
    /** --json makes the output machine-readable; 'consumed': and it is taken out before the tool's own parser, which has none */
    json?: true | 'consumed'
    /** the logo at the start - true for the plain one, a string for one with the tool's name under it */
    banner?: boolean | string
    /** how it is started, when not `bun run <command>` */
    invocation?: string
    /** a run that keeps what it completed: the hint after a failure says to run it again */
    resumable?: true
}
const commands: Record<string, CommandSpec> = {
    plan: {
        invocation: 'bun index.ts',
        resumable: true,
        args: usageArgs(planCommand),
        description: 'Plan and render a music video; existing steps are reused.',
        json: true,
    },
    film: {
        args: usageArgs(filmCommand),
        description: 'Plan and render a film.',
        json: true,
        resumable: true,
    },
    setup: {
        args: '[llm|llm-model|vision|render|show] [llm --url= [--key=] [--model=] [--parallel=] | vision --url= [--model=] | --off | render --add=URL [--name=] [--token=] [--engine=wan2gp] | --remove=NAME | show --json]',
        description: 'Configure servers - asked, or by options - or show the effective settings.',
        banner: true,
        json: true,
    },
    init: {
        args: '[project-id] [--song=<file> | --idea=<text|file>] [--lyrics=<text|file>] [--story-idea=<text|file>] [--style=<text|file>] [--music-style=<text|file>] [--singers=auto|<name>,<name>] [--language=en]',
        description: 'Create a music-video project: by questions, or - with --song or --idea - by options, asking nothing.',
        banner: true,
    },
    'film:init': {
        args: '[film-id] [--idea=<text|file> | --screenplay=<file|text>] [--style=<text|file>] [--length=<seconds>] [--language=<code|auto>]',
        description: 'Create a film project: by questions, or - with --idea or --screenplay - by options, asking nothing.',
        banner: true,
    },
    example: {args: '[--no-render]', description: 'Create an example project and optionally generate its song.'},
    'replace-character': {
        args: '<project-id> [--character=<id>] [--member=<n>] [--picture=<file>] [--description=vision|keep|<text>] [--render-sheet] [--dry-run]',
        description: "Replace a character's picture and description - asked, or all given as options.",
    },
    'film:replace-character': {
        args: '[film-id] [--character=<id>] [--picture=<file>] [--description=vision|keep|<text>] [--render-sheet] [--dry-run]',
        description: "Replace a film character's picture and description - asked, or all given as options.",
    },
    story: {
        args: '<project-id> [--film] [--out=story.txt | --set=story.txt | --set-brief=brief.txt | --adapt [--add="Name: role"] [--remove=<id>] | --take | --drop | --rename="Old Name=New Name"]',
        description:
            'Print the story (a film: its screenplay), replace it, or have it told anew for the cast as a proposal (alias: adapt-story) - a film for a role added or taken out. What was planned from it goes.',
    },
    cast: {
        args: '<project-id> [--film] [--json | --set=cast.json | --stems]',
        description:
            'Print the cast, or change names, roles and props and who is in it. What was planned from it goes; a music video keeps the looks of whoever stays. --stems: give a band member the layer of the song for his instrument, where it is missing - the looks stay.',
        json: true,
    },
    look: {
        args: '<project-id> [--film] [--json | --set=look.json | --again=<id>,location:<id> | --style=<tags> | --look=<id>|none | --save-as=<name>]',
        description: 'Print the look of the whole and of every character and place, change texts, or have single ones written anew.',
        json: true,
    },
    rests: {
        args: '<project-id> [--json | --add=<stem>:<from>-<to> | --remove=<n>]',
        description: 'Print, add or remove the instrument pauses set by hand (input/rests.txt): the next plan run plans the shots with them.',
        json: true,
    },
    config: {
        args: '<project-id> [--film] [--json] [--set=<setting>=<value>]... [--unset=<setting>]...',
        description:
            'Print the render settings of a project (config.json), or change them: workflows, sizes, retries, final frame rate. Says which rendered clips and pictures a change makes stale.',
        json: true,
    },
    singers: {
        args: '<project-id> [--json | --set=singers.json | --line=<n>:<singer>,<singer>]',
        description: 'Print who sings which line, or change it. The beats a changed line is sung in are planned again.',
        json: true,
    },
    timing: {
        args: usageArgs(timingCommand),
        description: 'Print or edit sung words, or prepare and explicitly apply a local phoneme refinement. Changed clip beats need planning again.',
        json: true,
    },
    parts: {
        args: '<project-id> [--json] [--no-vocals] [--min-gap=8]',
        description:
            'Print the stretches of the song without singing, split into parts, and how each instrument plays in them. Measured from the stems, nothing is changed.',
        json: true,
    },
    versions: {
        args: '<project-id> <clip-id|picture-id> [--film] [--pick=<version> | --pin | --unpin]',
        description: 'List the older versions of a clip or picture, or make one the current version again.',
    },
    'beat-choice': {
        args: '<project-id> [<beat-id>] [--performance=band|story|default]',
        description: 'Whether the band plays on screen in a beat of a music video, over what the part of the song says.',
    },
    'shot-choice': {
        args: '<project-id> [<beat-id>:shot<n>] [--striking-hand=hidden|shown|default]',
        description: 'The own choice of a music-video shot: whether a guitar or bass player shows the striking hand.',
    },
    override: {
        args: '<film-id> <clip-id> [--view=<n>] [--order=<picture>,...] [--without=<picture>,...] [--clear]',
        description: 'The own view of its place and choice of references of a film clip, from the next plan run on.',
    },
    wan2gp: {
        args: 'install <wangp-folder> [--repo=<git-url>] | health <wangp-url> | render <wangp-url> --settings=<file.json> [--out=<folder>]',
        description:
            'wan2gp as a render engine: clone or update the bridge plugin (its own repository) in a wan2gp folder of this machine (another machine: its Apps & PlugIn Manager, docs/wan2gp.md), check that a server answers, or render one job of wan2gp settings through it (local inputs uploaded, outputs downloaded).',
    },
    transition: {
        args: '<project-id> [<clip-id> [--type=crossfade|fade-black|fade-white] [--seconds=0.5] [--cut]]',
        description:
            'How a clip of a music video comes in at the export: a cut, or a crossfade or fade from the clip before it, over the frames that clip has past its end. Only the next final video changes.',
    },
    direction: {
        args: '<project-id> [--film] [--json | --set=FILE | --add=TEXT --scope=SCOPE [--character=ID] | --edit=ID --text=TEXT | --remove=ID | --without=CHARACTER --scope=SCOPE | --size=wide|medium|close|extreme --scope=SCOPE | --type=singing|playing|insert --scope=SCOPE | --camera=TEXT --scope=SCOPE | --brief=TEXT --scope=shot:ID | --assist=improve|another --scope=shot:ID | --rewrite=TEXT --scope=shot:ID | --unedit=ID] [--preview] [--take] [--no-rebuild] [--drop | --restore=VERSION] [--show=SHOT]',
        description:
            'Direct a planned project: scoped instructions turned into shot edits by the LLM, or direct edits (a person out of a shot, its size); taking them builds the clip prompts again. Nothing is rendered.',
        json: true,
    },
    casting: {
        args: '<project-id> [--film] [--set=character:<id>=library:<asset>]...',
        description: 'Print casting.json and what the next plan run takes over, with the --redo it needs; change entries.',
    },
    'import-asset': {
        args: '<project-id> [asset-id] [--from=project[:id]|library:id] [--description=source|vision|keep] [--dry-run] | <project-id> prop <library-id> --for=<character-id> [--dry-run]',
        description: "Import a character or location into a project - asked, or all given as options; or a prop of the library for a character's prop.",
    },
    'check-style': {
        args: '<project-id> [--film]',
        description:
            'Check the reference pictures not made from their prompts (library, imported, your own) against the look; the ones that do not match are drawn again with --restyle.',
    },
    'export-asset': {args: '<project-id> <asset-id> [--as=library-id] [--film]', description: 'Export a character, location or prop to the shared library.'},
    'export-song': {
        args: '<project-id> [--as=song-id] [--name=name]',
        description: 'Put the song of a project into the library: audio, lyrics, stems and the timing of every word.',
    },
    'import-song': {args: '<project-id> [song-id]', description: 'Take a song of the library into a project, or list the songs; the plan starts at the story.'},
    library: {
        args: '[--json] | rename <character|location|song> <id> <name> | describe <character|location> <id> <text> | remove <character|location|song> <id>',
        description: 'List the library - characters, places, songs and who uses them - or rename, describe anew or put away one of them.',
        json: true,
    },
    'create-asset': {
        args: '<character|location> <library-id> --anchor=picture [--name=name] [--role=role] [--description=text] [--like=project]',
        description: 'Create a library asset from a reference picture.',
    },
    'film:check-joins': {
        args: '<film-id> [--only=clip-004] [--again]',
        description: 'Check the cuts within a scene with a vision model: posture, clothes and props across the cut. Only reports.',
    },
    'film:gallery': {args: '', description: 'Write films/index.html with the available films.'},
    'film:migrate': {args: '<film-id> <old-film-folder> [--apply]', description: 'Preview or apply migration of compatible rendered clips.'},
    'leak-scan': {args: '<project-id> [--film]', description: 'Check rendered clips for leaked studio backdrops.'},
    runs: {
        args: '<project-id> [--film] [--remove=<queued id>] [--clear] [--json]',
        description: 'The runs waiting in the queue of a project, and the ones that ended; take a queued one out.',
        json: true,
    },
    'texture-chains': {
        args: '<project-id> [--film] [--json]',
        description: 'Measure whether continuing clips get grittier from link to link. Only reads.',
        json: true,
    },
    interpolate: {
        args: '<project-id> --only=slot-001,... --model=file,... [--multiplier=5] [--comfy=URL]',
        description: 'Interpolate the rendered clips of a project.',
    },
    doctor: {
        args: '[--json]',
        description:
            'Check this machine: the settings, the LLM and ComfyUI servers, ffmpeg and uv - what is ready, and what to do about what is not. Only reads.',
        json: true,
    },
    models: {
        args: '[list|pull|remove|stop|token|lora|companion] [<workflow>...] [--defaults|--all] [--comfy=name] [--replace] [--dry-run] [--dir=<folder>] [--json]',
        description:
            'The model files the workflows need, per render server: there, missing or of the wrong size. pull fetches the missing ones, resumable and checked; see docs/comfyui.md.',
    },
    check: {
        args: '<project-id> [--only=slot-001,...] [--plan|--clips] [--ask] [--vision] [--replan] [--no-write] [--json]',
        description:
            'Check the planned shots and the rendered clips of a music video: marks with their reason. --ask and --vision use the language model; --replan plans the marked beats again, once.',
        json: true,
        resumable: true,
    },
    lab: {
        args: '(--preset=<name> | --place=... --action=...) [--person=...] [--say=...] [--sound=...] [--style=...] [--seconds=5] [--seed=] [--final] [--start=pic.png] [--workflows=a,b] [--comfy=a,b] [--per-server] [--dry-run] | --list | --presets | --use=<lab> --project=<id> --shot=<id>',
        description:
            'The Lab: one clip by hand, outside any project, and the same input on several workflows side by side. Writes labs/<name>/ with a compare sheet.',
        json: true,
    },
    looks: {
        args: '[--json] | preview [<look>...] | tested <look> <workflow>',
        description: 'The looks there are, a preview picture per look made on your servers, and which workflows a look holds on.',
        json: true,
    },
    delivery: {
        args: '<project-id> [--set=<delivery>|auto|none] [--json]',
        description:
            'How a music video tells its story: the rules of its delivery, what they change in the planned shots, and a change of it. Applied by the next plan run.',
        json: true,
    },
    make: {
        args: '<project-id> [--stop-at=story,cast,look,shots,trial,render] [--skip=look,finish] [--auto | --ask] [--restart] [--dry-run]',
        description:
            'Make the video: story, cast, look, shots, render and finish one after the other, stopping at the flags (cast and a trial clip by default). Run again to go on.',
        resumable: true,
    },
    status: {
        args: '<project-id> [--json] [--film] [--chains | --types | --filter=not-rendered,with-lines,pinned,flagged [--search=words]]',
        description: 'Show project state and the next command - or its clips as chains, its shots by type, or the clips a filter and a search find.',
        json: true,
    },
    inspect: {args: '<project-id> <clip-id> [--json] [--film]', description: 'Inspect one clip, its references and prompt.', json: 'consumed'},
    stats: {
        args: '[--by=variant,gpu] [--kind=clip|picture|song|interpolation|llm] [--project=id] [--since=7d] [--sort=name|median|p90|n|failed] [--top=N] [--compare] [--baseline="GPU or group"] [--details] [--json]',
        description: 'Compare measured render and LLM performance.',
        json: true,
    },
    'plan-report': {
        args: '[--project=id] [--since=24h] [--json]',
        description: 'What a planning run cost per step: LLM calls, first calls and repeats, tokens, wall and prefill time, decode time at 20 and 10 t/s.',
        json: true,
    },
    lipsync: {
        args: usageArgs(lipsyncCommand),
        description:
            'Render the whole song as a close-up of a dummy singer at a fraction of the size, to judge the lyric timing before the real renders. Needs the timed lyrics.',
        json: true,
    },
    refinish: {
        args: usageArgs(refinishCommand),
        description: 'Make a finished project larger, 48 fps and finished, without rendering it again. Nothing it has is overwritten.',
    },
    finish: {
        args: usageArgs(finishCommand),
        description:
            'Colour and sound of a finished video, with ffmpeg and without rendering a clip: <name>-finished.mp4. What is asked is kept in the project. See docs/postwork.md.',
    },
    'export-resolve': {
        args: '<id> [--film]',
        description: 'Write the cut as an FCPXML timeline for DaVinci Resolve: clips in their places, gaps where one is not rendered.',
    },
    label: {
        args: usageArgs(labelCommand),
        description:
            'Put the AI marker (an EU icon or a PNG of your own) over a finished video: <name>-labeled.mp4 next to it. Optional, see docs/postwork.md.',
    },
    credits: {
        args: usageArgs(creditsCommand),
        description:
            'A title card before a finished video and scrolling credits after it - title, who made it, the AI disclosure, your lines, and the models and hardware it was made with: <name>-credits.mp4. Optional, see docs/postwork.md.',
    },
    description: {
        args: usageArgs(descriptionCommand),
        description:
            'The text for publishing the finished video you choose on YouTube - a teaser of the story, that it is AI-generated, the hardware, models and measured time per phase: <name>.youtube.txt and .json next to it. Nothing is uploaded. See docs/postwork.md.',
    },
    intro: {
        args: usageArgs(introCommand),
        description:
            'Put an intro clip (input/intro.mp4, or a path) in front of a finished video: <name>-intro.mp4 next to it. Optional, see docs/postwork.md.',
    },
    'publish-video': {
        args: usageArgs(publicationCommand),
        description: 'Export a finished master with the AI marker, title card, credits and intro in one encode: <name>-published.mp4.',
    },
    'add-view': {
        args: '<film-id> <location-id> --name=<where the camera is> --shows=<what is seen> [--from=<view>] [--comfy=URL]',
        description: 'Render one more view of a place of a film, from its anchor or another view; one that looks back the other way in two moves.',
    },
    editor: {
        args: '[project-id] [--film] [--port=4173]',
        description: 'Open the workspace in the browser: all projects, the whole video on one timeline, renders, library and casting.',
        banner: 'Editor',
    },
    'client:build': {args: '', description: 'Build the Vue workspace client and install its static files. Stop the preview editor before updating its build.'},
    typecheck: {args: '', description: 'Check project TypeScript types.'},
    'comfy:types': {args: '[--comfy=URL]', description: 'Regenerate typed ComfyUI nodes from the configured server.'},
    'comfy:convert': {
        args: '<workflow-api.json> <name> --kind=image|video|audio|sequence [--force] [--comfy=URL]',
        description: 'Convert a ComfyUI API workflow into TypeScript.',
    },
}

// A deliberate stop - Ctrl+C, or the workspace's stop on a system that sends a signal - cancels the ComfyUI jobs the run waits for
// (#736): they would otherwise keep the server busy and the next run behind them. A second Ctrl+C ends at once. A crash leaves them
// running for the next run to attach to.
let stopping = false
async function stopRun(why: string) {
    if (stopping) process.exit(130)
    stopping = true
    const jobs = activeJobs()
    log.cancel(jobs.length ? `${why} - cancelling ${jobs.length} ComfyUI job(s), Ctrl+C again to leave them` : why)
    for (const {job, outcome} of await cancelJobs(jobs)) {
        if (outcome === 'unreachable') log.warn(`${job.label}: ${job.server.name} did not answer - the job may still run there, the next run attaches to it`)
        else log.step('Cancelled', `${styles.name(job.label)} ${styles.muted(`@${job.server.name}, ${outcome === 'gone' ? 'already done' : outcome}`)}`)
    }
    process.exit(130)
}

export function cli(command: string) {
    const spec = commands[command]!
    const invocation = spec.invocation ?? `bun run ${command}`
    const usage = `${invocation} ${spec.args}`.trim()
    const original = Bun.argv.slice(2)
    const end = original.indexOf('--')
    const options = end < 0 ? original : original.slice(0, end)
    if (options.includes('--help') || options.includes('-h')) {
        log.info(
            `${styles.name(command)} — ${spec.description}\n\nUsage: ${usage}${helpDetails(command)}\n\nCommon options:\n  -h, --help     Show help without starting work\n  -v, --verbose  Show cached and detailed output\n      --debug    Show stack traces for failures\n      --quiet    Hide human output; keep warnings, errors and prompts\n      --banner   Show the large terminal banner\n\nSee docs/cli.md for output modes and recovery.`,
        )
        process.exit(0)
    }
    const common = new Set(['--verbose', '-v', '--debug', '--quiet', '--banner', ...(spec.json === 'consumed' ? ['--json'] : [])])
    const machine = !!spec.json && options.includes('--json')
    const filtered = options.filter(arg => !common.has(arg))
    Bun.argv.splice(2, original.length, ...filtered, ...(end < 0 ? [] : original.slice(end)))
    const hint = `Help: ${invocation} --help${spec.resumable ? '\nCompleted outputs are retained. Correct the reported problem and rerun the same command to reuse completed work.' : ''}`
    // Child pipeline runs launched by init/example inherit the chosen output mode.
    if (options.includes('--quiet')) process.env.FEVERSLOP_QUIET = '1'
    if (options.includes('--verbose') || options.includes('-v')) process.env.FEVERSLOP_VERBOSE = '1'
    if (options.includes('--debug')) process.env.FEVERSLOP_DEBUG = '1'
    configureOutput({quiet: process.env.FEVERSLOP_QUIET === '1', json: machine, debug: process.env.FEVERSLOP_DEBUG === '1', hint})
    setOutput({verbose: process.env.FEVERSLOP_VERBOSE === '1'})
    process.on('unhandledRejection', failRun)
    process.on('uncaughtException', failRun)
    process.on('SIGINT', () => void stopRun('Ctrl+C'))
    process.on('SIGTERM', () => void stopRun('Stopped'))
    if (spec.banner || options.includes('--banner')) printBanner(typeof spec.banner === 'string' ? spec.banner : undefined)
    const context = filtered[0] && !filtered[0].startsWith('-') ? filtered[0] : ''
    const mode = filtered.find(a => /^--(render|dry-run|gallery|apply)(=|$)/.test(a))
    log.info(`${styles.name(command.toUpperCase())}${context ? ` · ${context}` : ''}${mode ? ` · ${mode.slice(2)}` : ''}`)
    const start = Date.now()
    process.on('exit', code => {
        if (code !== 0 || runResult().cancelled) return
        log.success(`${command} · ${formatDuration(Date.now() - start)} · ${runWarnings().length} warning(s)`)
        if (runResult().output) log.info(`Output: ${runResult().output}`)
        if (runResult().next && !runResult().nextShown) log.info(`Next: ${runResult().next}`)
        if (runLogFile()) log.info(`Log: ${runLogFile()}`)
    })
}
