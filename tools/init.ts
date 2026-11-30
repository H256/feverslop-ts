import {cli} from '../lib/cli.ts'
import {log} from '../lib/log.ts'
// Creates a new project: asks for the song (an audio file, or one to generate from a song idea or from lyrics of your
// own), who sings it, lyrics and/or a story idea, the look and the render settings - then shows a summary to change any
// answer in, writes projects/<id>/ and prints the command to run it.
// usage: bun run init [project-id]   (the id only pre-fills the first question)
//        bun run init <project-id> --song=<file> | --idea=<text|file> […]   (asks nothing: lib/init-options.ts, #827)
import * as p from '@clack/prompts'
import {existsSync, readdirSync, rmSync} from 'node:fs'
import type {Resolution} from '../comfy/helpers.ts'
import {type Finish, MILD_FINISH} from '../lib/finish.ts'
import {FPS} from '../lib/frames.ts'
import {defaults, languageName, type ProjectConfig, type SingerVoice, workflowDir} from '../lib/config.ts'
import {styles} from '../lib/log.ts'
import {onlyEngine, projectExists, validProjectId, writeProject} from '../lib/project-setup.ts'
import {readSettingsFile} from '../lib/settings.ts'
import {INIT_USAGE, initOptions} from '../lib/init-options.ts'
import {answer, askInitCast, askResolution, askStyle, askText, initCastLine, projectWorkflows} from '../lib/wizard.ts'
import {type InitCast, setCast} from '../lib/init-cast.ts'
import {libraryDir} from '../lib/library.ts'
import {ProjectStore} from '../lib/project.ts'
import {importSong, librarySongIds, type LibrarySong, readLibrarySong, songsLike} from '../lib/song-library.ts'
import {loadProjectConfig} from '../lib/config.ts'
cli('init')

/** A path as a terminal pastes it: dragged in on Windows it comes in quotes (#1003). */
function unquoted(path: string): string {
    return path.trim().replace(/^(["'])(.*)$/, '$2')
}

/** The project is written before its song is taken over: when that fails, the half-made folder goes (#1003). */
async function importOrRemove(id: string, work: () => Promise<unknown>) {
    try {
        await work()
    } catch (error) {
        rmSync(`projects/${id}`, {recursive: true, force: true})
        throw error
    }
}

// by options, nothing asked (#827): a script, or the workspace, which has no terminal to ask in
{
    const asked = await initOptions(Bun.argv.slice(2)).catch((e: unknown) => log.usageError(e instanceof Error ? e.message : String(e), INIT_USAGE))
    if (asked) {
        // a song of the library: found before anything is written, its language the project's unless one is given (#835)
        const library = await libraryDir()
        const song = asked.librarySong ? await readLibrarySong(library, asked.librarySong) : undefined
        if (asked.librarySong && !song)
            log.usageError(
                `--library-song: no song "${asked.librarySong}" in the library - the songs there: ${librarySongIds(library).join(', ') || 'none'}`,
                INIT_USAGE,
            )
        const config = song ? {lyricsLanguage: song.lyricsLanguage, ...asked.seed.config, alignLyrics: true} : asked.seed.config
        await writeProject(asked.id, {...asked.seed, config})
        if (song) {
            await importOrRemove(asked.id, async () => importSong(library, song, new ProjectStore(asked.id), await loadProjectConfig(`projects/${asked.id}`)))
            log.step(
                'Song',
                `${song.name} ${styles.muted('from the library - the analysis, the stems and the timing are taken over, the plan starts at the story')}`,
            )
        }
        log.output(`projects/${asked.id}/`)
        // the next step, whole: a song to make first, or the plan
        // what the first run costs: a plan is the language model only, a song to make is one render first (#828)
        log.step(
            'First',
            asked.seed.songFile || song
                ? 'the plan - the language model only, nothing is rendered; --dry-run lists its steps'
                : 'the song - one render on ComfyUI, to listen to before anything is planned',
        )
        log.next(asked.seed.songFile || song ? `bun run plan ${asked.id}` : `bun run plan ${asked.id} --render=song`)
        process.exit(0)
    }
}
if (!process.stdin.isTTY || !process.stdout.isTTY)
    log.usageError(
        'No terminal to ask in - say what the project is made from by options, then nothing is asked: bun run init <project-id> --song=<file> --lyrics=<text|file>, or --idea=<text|file> for a song still to be made',
        INIT_USAGE,
    )

log.section('feverslop-ts · new project')

// Every question is a step of its own that writes into the answers - so the summary at the end can ask any one of them
// again (clack has no way back to an earlier prompt). The config is built from the answers only when it is written.
type Answers = {
    id: string
    songSource: 'file' | 'idea' | 'lyrics' | 'library'
    songFile?: string
    librarySong?: LibrarySong // a song of the library, with its lyrics, stems and timing (lib/song-library.ts)
    idea?: string
    ownLyrics?: string // lyrics of your own the song is generated from
    musicStyle?: string
    language: string
    singerVoice: SingerVoice
    lyrics?: string // lyrics to a song you have
    storyIdea?: string
    singerMode: 'none' | 'auto' | 'named'
    singerNames: string[]
    style?: string
    cast: Required<InitCast> // people and places set before the story (#1252)
    songDuration?: number
    videoAspect: string
    preset: 'defaults' | 'quick' | 'quality' | 'custom'
    imageWorkflow: string
    videoWorkflow: string
    imageResolution: Resolution
    videoResolution: Resolution
    continuity: ProjectConfig['continuity']
    contextFrames: number
    finalFps: number
    finish: boolean | Partial<Finish>
}
const a = {
    singerMode: 'none',
    singerNames: [],
    language: defaults.lyricsLanguage,
    singerVoice: defaults.singerVoice,
    videoAspect: defaults.videoAspect,
    preset: 'defaults',
    imageWorkflow: defaults.imageWorkflow,
    videoWorkflow: defaults.videoWorkflow,
    imageResolution: -1,
    videoResolution: -1,
    continuity: defaults.continuity,
    contextFrames: defaults.contextFrames,
    finalFps: defaults.finalFps,
    finish: defaults.finish,
    cast: {characters: [], locations: []},
} as unknown as Answers
const positionalId = Bun.argv[2] && !Bun.argv[2].startsWith('-') ? Bun.argv[2] : undefined
const hasSong = () => a.songSource === 'file' || a.songSource === 'library'
// a song of the library brings its lyrics - a file of your own needs them asked for
const asksLyrics = () => a.songSource === 'file'
// singers lip-sync to the lyrics timing, which needs sung lines - a story idea alone can't provide them
const canSing = () => Boolean(a.ownLyrics || a.idea || a.lyrics || a.librarySong)
const library = await libraryDir()
const librarySongs = (await Promise.all(librarySongIds(library).map(id => readLibrarySong(library, id)))).filter((s): s is LibrarySong => !!s)

// what the workflows in comfy/workflows/ are for - one that isn't listed here is still offered, without a hint
// (declared before the steps: they are asked by a top-level await further down)
const WORKFLOW_HINTS: Record<string, string> = {
    'kroma-image': 'Kroma turbo, half size + 2x refine',
    'krea2-image': 'Krea 2, one pass',
    'h3-image': 'MiniMax H3 Image, 6 steps, no prompt enhancer',
    'h3-ref2video': 'MiniMax H3, one pass with the turbo LoRA - fastest',
    'h3-ref2video-full': 'MiniMax H3 base model, 20 steps - ~2.5x slower, more detail and motion',
    'h3-ref2video-2pass': 'MiniMax H3 in two passes - quarter size, latent x2, short refine',
    'h3-ref2video-cpu-clip': 'one pass, text encoder on the CPU - for less VRAM',
}

// then: the steps asked again after this one changed in the summary - their answers may no longer fit
type Step = {label: () => string; ask: () => Promise<void>; summary: () => string; shown?: () => boolean; then?: string[]}
const steps: Record<string, Step> = {
    id: {
        label: () => 'Project id',
        summary: () => a.id,
        ask: async () => {
            a.id = answer(
                await p.text({
                    message: 'Project id (used as the directory name)',
                    placeholder: 'well-of-youth-gothic-trio',
                    initialValue: a.id ?? positionalId,
                    validate: value => {
                        if (!value) return 'required'
                        if (!validProjectId(value)) return 'lowercase letters, digits and "-" only'
                        if (projectExists(value)) return `projects/${value} already exists`
                    },
                }),
            )
        },
    },
    song: {
        label: () => 'Song',
        summary: () =>
            a.songSource === 'file'
                ? a.songFile!
                : a.songSource === 'library'
                  ? `${a.librarySong!.name} from the library, with its timing`
                  : `${a.songSource === 'idea' ? `from the idea "${short(a.idea)}"` : `from your lyrics "${short(a.ownLyrics)}"`}${a.musicStyle ? `, style hint "${short(a.musicStyle)}"` : ''}`,
        then: ['texts', 'singers', 'length'],
        ask: async () => {
            a.songSource = answer(
                await p.select({
                    message: 'The song',
                    initialValue: a.songSource,
                    options: [
                        ...(librarySongs.length
                            ? [
                                  {
                                      value: 'library' as const,
                                      label: 'A song from the library',
                                      hint: `with its stems and the timing of its lyrics - ${librarySongs.length} there`,
                                  },
                              ]
                            : []),
                        {value: 'file' as const, label: 'I have it as an audio file', hint: 'wav, mp3 or flac'},
                        {value: 'idea' as const, label: 'Generate it from a song idea', hint: 'the LLM writes the lyrics'},
                        {value: 'lyrics' as const, label: 'Generate it from my own lyrics', hint: 'set to music as they are'},
                    ],
                }),
            )
            a.songFile = a.idea = a.ownLyrics = a.musicStyle = a.librarySong = undefined
            if (a.songSource === 'library') {
                const id = answer(
                    await p.select({
                        message: 'Which song?',
                        options: librarySongs.map(s => ({
                            value: s.id,
                            label: s.name,
                            hint: `${Math.round(s.music.durationSec)} s · ${s.lyricsTiming.lines.length} lines, ${s.lyricsTiming.lines.filter(l => l.byHand).length} placed by hand · ${s.lyricsLanguage}`,
                        })),
                    }),
                )
                a.librarySong = librarySongs.find(s => s.id === id)!
                a.language = a.librarySong.lyricsLanguage
                a.lyrics = undefined
                return
            }
            if (hasSong()) {
                a.songFile = answer(
                    await p.text({
                        message: 'Path to the audio file (wav, mp3 or flac)',
                        // dragged into a Windows terminal, a path arrives in quotes
                        validate: value => {
                            if (!value) return 'required'
                            if (!existsSync(unquoted(value))) return 'file not found'
                            if (!/\.(wav|mp3|flac)$/i.test(unquoted(value))) return 'must be .wav, .mp3 or .flac'
                        },
                    }),
                )
                a.songFile = unquoted(a.songFile!)
                return
            }
            log.info(`No song yet - it will be generated with the ${defaults.songWorkflow} workflow`)
            if (a.songSource === 'idea') a.idea = await askText('Song idea', {required: true})
            else {
                log.info(styles.muted('Section tags on their own line - [Verse], [Chorus], [Bridge], ... - and a blank line between sections'))
                a.ownLyrics = await askText('Lyrics', {required: true})
            }
            a.musicStyle = await askText('Musical style hint (genre, mood, instruments - optional, the LLM invents one otherwise)')
        },
    },
    // the language a generated song's lyrics are written and sung in - and for every song the one the lyrics are aligned in
    language: {
        label: () => 'Language',
        summary: () => `${a.language} (${languageName(a.language)})`,
        ask: async () => {
            a.language = answer(
                await p.text({
                    message:
                        a.songSource === 'idea'
                            ? 'Language to write the lyrics in (ISO 639-1 code: en, de, ja, ...)'
                            : 'Language of the lyrics (ISO 639-1 code: en, de, ja, ...)',
                    initialValue: a.language,
                    validate: value => (languageName(value ?? '') ? undefined : `unknown language code "${value}"`),
                }),
            )
            log.info(styles.muted(languageName(a.language)!))
        },
    },
    // who sings: a generated song is sung in that voice (the YuE2 tags), and the story casts its singers to match it
    voice: {
        label: () => 'Voice',
        summary: () => ({auto: 'left open', female: 'a woman', male: 'a man', mixed: 'a duet - a woman and a man'})[a.singerVoice],
        then: ['singers'],
        ask: async () => {
            a.singerVoice = answer(
                await p.select<SingerVoice>({
                    message: hasSong() ? 'Who sings in the song?' : 'Who should sing the song?',
                    initialValue: a.singerVoice,
                    options: [
                        {
                            value: 'auto',
                            label: hasSong() ? 'Leave it open' : 'Leave it to the LLM',
                            hint: hasSong() ? 'the story decides - also for an instrumental' : 'the LLM picks the voice',
                        },
                        {value: 'female', label: 'A woman', hint: 'female vocals'},
                        {value: 'male', label: 'A man', hint: 'male vocals'},
                        {value: 'mixed', label: 'A duet - a woman and a man'},
                    ],
                }),
            )
        },
    },
    // lyrics/story: required when there's already a song (index.ts throws otherwise) - when generating one, the lyrics
    // are there (given, or written by index.ts from the idea), but a story idea on top still helps the story stay close
    // to what you want
    texts: {
        label: () => (asksLyrics() ? 'Lyrics / story' : 'Story idea'),
        summary: () => [a.lyrics && `lyrics "${short(a.lyrics)}"`, a.storyIdea && `story idea "${short(a.storyIdea)}"`].filter(Boolean).join(', ') || 'none',
        then: ['singers'],
        ask: async () => {
            const choice = answer(
                await p.select({
                    message: asksLyrics()
                        ? 'Lyrics and/or a story idea (at least one)'
                        : `A story idea on top of the ${a.idea ? 'generated ' : ''}lyrics? (optional)`,
                    options: asksLyrics()
                        ? [
                              {value: 'lyrics', label: 'Lyrics'},
                              {value: 'story', label: 'Story idea'},
                              {value: 'both', label: 'Both'},
                          ]
                        : [
                              {value: 'story', label: 'Yes, add a story idea'},
                              {value: 'none', label: 'No - let the lyrics carry the story'},
                          ],
                }),
            )
            a.lyrics = choice === 'lyrics' || choice === 'both' ? await askText('Lyrics', {required: true}) : undefined
            a.storyIdea = choice === 'story' || choice === 'both' ? await askText('Story idea', {required: true}) : undefined
        },
    },
    // singers, right after the voice and the lyrics they follow. A voice given makes "the LLM picks" the default: in clip
    // mode the voice only shapes the story, nobody is seen singing.
    singers: {
        label: () => 'Seen singing',
        summary: () =>
            !canSing()
                ? 'nobody - no lyrics (clip mode)'
                : a.singerMode === 'none'
                  ? 'nobody (clip mode)'
                  : a.singerMode === 'auto'
                    ? 'the LLM picks'
                    : a.singerNames.join(', '),
        ask: async () => {
            if (!canSing()) {
                a.singerMode = 'none'
                log.info(
                    'No lyrics, so nobody can sing - the song just plays (clip mode). Add input/lyrics.txt and "singers" in config.json later to change that.',
                )
                return
            }
            const voice = a.singerVoice
            a.singerMode = answer(
                await p.select({
                    message: 'Who is seen singing?',
                    initialValue: voice === 'auto' ? ('none' as const) : ('auto' as const),
                    options: [
                        {
                            value: 'none' as const,
                            label: 'Nobody - the song just plays (clip mode)',
                            hint: voice === 'auto' ? 'default' : 'the voice only shapes the story',
                        },
                        {
                            value: 'auto' as const,
                            label: 'Let the LLM pick the singers',
                            hint: voice === 'mixed' ? 'one woman and one man' : voice === 'auto' ? undefined : `${voice} characters`,
                        },
                        {value: 'named' as const, label: 'Name the singer(s)'},
                    ],
                }),
            )
            if (a.singerMode !== 'named') return
            const names = answer(
                await p.text({
                    message:
                        voice === 'mixed'
                            ? 'The two singers, comma-separated - a woman and a man the story creates'
                            : 'Singer name(s), comma-separated - must match characters the story creates',
                    initialValue: a.singerNames.join(', '),
                    validate: value => {
                        const count = splitNames(value ?? '').length
                        if (!count) return 'required'
                        if (voice === 'mixed' && count !== 2) return 'a duet: exactly two names'
                    },
                }),
            )
            a.singerNames = splitNames(names)
        },
    },
    style: {
        label: () => 'Visual style',
        summary: () => (a.style ? short(a.style) : 'chosen from the story by the first run'),
        ask: async () => {
            a.style = await askStyle()
        },
    },
    cast: {
        label: () => 'Set cast',
        summary: () => initCastLine(a.cast),
        ask: async () => {
            a.cast = await askInitCast(await libraryDir(), a.cast)
        },
    },
    length: {
        label: () => 'Song length',
        shown: () => !hasSong(),
        summary: () => (a.songDuration ? `${a.songDuration} s` : a.preset === 'quick' ? '60 s (quick test)' : 'the workflow default'),
        ask: async () => {
            a.songDuration =
                Number(
                    answer(
                        await p.text({
                            message: "Target song length in seconds (the workflow's own default otherwise)",
                            placeholder: 'default',
                            initialValue: a.songDuration ? String(a.songDuration) : '',
                            validate: value => (!value || (Number.isFinite(Number(value)) && Number(value) > 0) ? undefined : 'a positive number, or empty'),
                        }),
                    ),
                ) || undefined
        },
    },
    // the clips' aspect ratio - characters stay portrait and places landscape, only the clips change
    aspect: {
        label: () => 'Aspect ratio',
        summary: () => a.videoAspect,
        ask: async () => {
            const known = ['16:9', '9:16', '2:1', '2:3']
            const aspect = answer(
                await p.select({
                    message: 'Aspect ratio of the video',
                    initialValue: known.includes(a.videoAspect) ? a.videoAspect : 'other',
                    options: [
                        {value: '16:9', label: '16:9 landscape', hint: 'default'},
                        {value: '9:16', label: '9:16 portrait', hint: 'social media'},
                        {value: '2:1', label: '2:1 wide'},
                        {value: '2:3', label: '2:3 portrait, less tall'},
                        {value: 'other', label: 'Another ratio'},
                    ],
                }),
            )
            a.videoAspect =
                aspect !== 'other'
                    ? aspect
                    : answer(
                          await p.text({
                              message: 'Aspect ratio (WIDTH:HEIGHT)',
                              placeholder: '4:3',
                              validate: v => (v && /^[1-9]\d*:[1-9]\d*$/.test(v) ? undefined : 'e.g. 4:3'),
                          }),
                      )
        },
    },
    // render settings: a preset, or every one of them asked
    render: {
        label: () => 'Render settings',
        summary: () =>
            a.preset === 'custom'
                ? `${a.imageWorkflow} (${resolutionText(a.imageResolution)}), ${a.videoWorkflow} (${resolutionText(a.videoResolution)})${a.continuity === 'never' ? '' : `, continuity ${a.continuity}${a.contextFrames ? ` on ${a.contextFrames} frames` : ''}`}`
                : {defaults: 'defaults', quick: 'quick test', quality: 'quality - two-pass at 2 MP'}[a.preset],
        ask: async () => {
            a.preset = answer(
                await p.select({
                    message: 'Render settings',
                    initialValue: a.preset,
                    options: [
                        {
                            value: 'defaults' as const,
                            label: 'Defaults',
                            hint: `${defaults.imageWorkflow}, ${defaults.videoWorkflow}, the workflows' own resolution`,
                        },
                        {
                            value: 'quick' as const,
                            label: 'Quick test',
                            hint: `flat pictures instead of reference sheets, 0.5 MP clips${hasSong() ? '' : ', a 60 s song unless a length was given'}`,
                        },
                        {value: 'quality' as const, label: 'Quality', hint: 'two-pass clips at 2 MP - slower'},
                        {value: 'custom' as const, label: 'Custom', hint: 'image/video workflow, resolution and continuity, one by one'},
                    ],
                }),
            )
            if (a.preset !== 'custom') return
            a.imageWorkflow = await askWorkflow('Image workflow', 'image')
            a.videoWorkflow = await askWorkflow('Video workflow', 'video')
            a.imageResolution = await askResolution('Image resolution')
            // the two-pass workflow takes videoResolution as its final size, pass 1 renders a quarter of it
            a.videoResolution = await askResolution(
                a.videoWorkflow.endsWith('-2pass') ? 'Video resolution (the final size - pass 1 renders a quarter of it)' : 'Video resolution',
            )
            // clips that run on without a cut: a continuing clip starts on the last frame of the one before, so a take
            // can be longer than one clip - and whatever that clip drifted to is where the next one starts (README
            // "Continuous scenes"), hence off by default
            a.continuity = answer(
                await p.select({
                    message: 'Clips that run on without a cut (continuity)',
                    initialValue: a.continuity,
                    options: [
                        {value: 'never' as const, label: 'Never - every clip is its own cut', hint: 'default'},
                        {value: 'auto' as const, label: 'Where the story marks one unbroken take', hint: 'a long walk, a slow reveal'},
                        {value: 'always' as const, label: "Always - every clip but a beat's first goes on from the one before"},
                    ],
                }),
            )
            if (a.continuity === 'never') {
                a.contextFrames = 0
                return
            }
            log.info(
                styles.muted(
                    'A continuing clip starts on the last frame of the clip before - a drift in it (a double, a sliding wall patch) carries on. Suits shots with real movement, not a held pose.',
                ),
            )
            // one pinned frame carries the pose, the last frames of the clip before also the movement (README
            // "Context frames") - the model takes 5 + 17·k of them, each clip is rendered that much longer at the head
            a.contextFrames = answer(
                await p.select({
                    message: 'A continuing clip starts on',
                    initialValue: a.contextFrames,
                    options: [
                        {value: 0, label: 'The last frame of the clip before', hint: 'default - the pose goes on, the movement starts anew'},
                        {value: 22, label: 'Its last 22 frames', hint: 'the movement goes on - each clip rendered ~1 s longer'},
                        {value: 39, label: 'Its last 39 frames', hint: 'each clip rendered ~1.6 s longer'},
                    ],
                }),
            )
        },
    },
    // a second final video with more frames per second, the clips interpolated shot by shot (README "finalFps")
    fps: {
        label: () => 'Frame rate',
        summary: () => (a.finalFps === FPS ? `${FPS} fps` : `${FPS} fps + a second video at ${a.finalFps} fps`),
        ask: async () => {
            a.finalFps = answer(
                await p.select({
                    message: 'Frame rate of the final video',
                    initialValue: a.finalFps,
                    options: [
                        {value: FPS, label: `${FPS} fps`, hint: 'default - the clips as rendered'},
                        {value: 48, label: '48 fps too', hint: 'a second video, the clips interpolated - one ComfyUI job per clip'},
                        {value: 60, label: '60 fps too', hint: 'a second video, the clips interpolated - one ComfyUI job per clip'},
                    ],
                }),
            )
        },
    },
    // a finished copy next to every final video: color match, grade, sharpen, grain - ffmpeg only, quick (README "Finishing")
    finish: {
        label: () => 'Finishing',
        summary: () => {
            if (!a.finish) return 'none'
            const f = {...MILD_FINISH, ...(a.finish === true ? {} : a.finish)}
            return `finished copy - sharpen ${f.sharpen}, ${f.colorMatch ? `color match ${f.colorMatch}` : 'no color match'}${f.grain ? `, grain ${f.grain}` : ''}`
        },
        ask: async () => {
            const mode = answer(
                await p.select({
                    message: 'Finishing - a polished copy (<id>-finished.mp4) next to the final video; the original stays untouched',
                    initialValue: !a.finish ? 'off' : a.finish === true ? 'mild' : 'custom',
                    options: [
                        {value: 'off', label: 'No finishing', hint: 'default - the video as rendered'},
                        {value: 'mild', label: 'Mild', hint: 'deeper blacks, a touch more contrast and colour, light sharpening'},
                        {value: 'match', label: 'Mild + colour match', hint: 'also evens out the brightness and tint jumps between clips - recommended'},
                        {value: 'custom', label: 'Custom', hint: 'colour match, sharpening and film grain, one by one'},
                    ],
                }),
            )
            if (mode === 'off') a.finish = false
            else if (mode === 'mild') a.finish = true
            else if (mode === 'match') a.finish = {colorMatch: 0.5}
            else {
                const was = {...MILD_FINISH, ...(typeof a.finish === 'object' ? a.finish : {})}
                const number = async (message: string, initialValue: number, max: number) =>
                    Number(
                        answer(
                            await p.text({
                                message,
                                initialValue: String(initialValue),
                                placeholder: String(initialValue),
                                validate: v =>
                                    v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max
                                        ? undefined
                                        : `a number from 0 to ${max}`,
                            }),
                        ),
                    )
                a.finish = {
                    colorMatch: await number(
                        'Colour match, 0-1 (0 = off, 0.5 halves the jumps between clips, 1 removes them - and some of the mood)',
                        was.colorMatch || 0.5,
                        1,
                    ),
                    sharpen: await number('Sharpening (CAS), 0-1 (0 = off, 0.4 = mild)', was.sharpen, 1),
                    grain: await number('Film grain, 0-100 (0 = off, 3 = light)', was.grain, 100),
                }
            }
        },
    },
}
const shown = (key: string) => steps[key]!.shown?.() ?? true

for (const key of Object.keys(steps)) if (shown(key)) await steps[key]!.ask()

// the summary: write, change one answer (and what follows from it), or cancel
while (true) {
    const keys = Object.keys(steps).filter(shown)
    p.note(keys.map(k => `${styles.muted(steps[k]!.label().padEnd(16))}${steps[k]!.summary()}`).join('\n'), 'The new project')
    const next = answer(
        await p.select({
            message: 'Write it?',
            maxItems: 14,
            options: [
                {value: 'write', label: `Write projects/${a.id}/`},
                ...keys.map(k => ({value: k, label: `Change: ${steps[k]!.label()}`})),
                {value: 'cancel', label: 'Cancel - write nothing'},
            ],
        }),
    )
    if (next === 'write') break
    if (next === 'cancel') {
        log.cancel('Cancelled - nothing written')
        process.exit(1)
    }
    await steps[next]!.ask()
    for (const key of steps[next]!.then ?? []) if (shown(key)) await steps[key]!.ask()
}

const config: Partial<ProjectConfig> = {}
if (a.language !== defaults.lyricsLanguage) config.lyricsLanguage = a.language
if (a.singerVoice !== defaults.singerVoice) config.singerVoice = a.singerVoice
if (canSing() && a.singerMode === 'auto') config.singers = ['auto']
if (canSing() && a.singerMode === 'named') config.singers = a.singerNames
if (!hasSong() && a.songDuration) config.songDuration = a.songDuration
if (a.videoAspect !== defaults.videoAspect) config.videoAspect = a.videoAspect as `${number}:${number}`
if (a.finalFps !== defaults.finalFps) config.finalFps = a.finalFps
if (a.finish) config.finish = a.finish
if (a.preset === 'quick') {
    config.sequenceSheets = false
    config.videoResolution = 0.5
    if (!hasSong() && !a.songDuration) config.songDuration = 60
}
if (a.preset === 'quality') config.videoWorkflow = 'h3-ref2video-2pass'
if (a.preset === 'custom') {
    if (a.imageWorkflow !== defaults.imageWorkflow) config.imageWorkflow = a.imageWorkflow
    if (a.videoWorkflow !== defaults.videoWorkflow) config.videoWorkflow = a.videoWorkflow
    // the default resolution of the workflow is not stored - a later change of workflow keeps its own default
    if (a.imageResolution !== -1) config.imageResolution = a.imageResolution
    if (a.videoResolution !== -1) config.videoResolution = a.videoResolution
    if (a.continuity !== defaults.continuity) config.continuity = a.continuity
    if (a.contextFrames !== defaults.contextFrames) config.contextFrames = a.contextFrames
}

// an audio file and lyrics the library already has, timed: offered, so the timing is not made (and fixed by hand) again
if (a.songSource === 'file' && a.lyrics) {
    const [known] = await songsLike(library, a.songFile!, a.lyrics)
    if (
        known &&
        answer(
            await p.confirm({
                message: `The library has this song with these lyrics: "${known.name}" (${known.lyricsTiming.lines.filter(l => l.byHand).length} lines placed by hand). Take its stems and timing?`,
                initialValue: true,
            }),
        )
    ) {
        a.librarySong = known
    }
}
// the timing of a library song is what it is taken for: also used when nobody is seen singing
if (a.librarySong) config.alignLyrics = true
// servers of both engines set up: the project renders on one of them (#1213); with one kind writeProject takes that one
if (!(await onlyEngine()) && (await readSettingsFile()).comfy?.length) {
    config.renderEngine = answer(
        await p.select({
            message: 'Render on which engine? (only its servers get this project - clips of the two look too different to mix)',
            options: [
                {value: 'comfy' as const, label: 'ComfyUI', hint: 'the full workflows'},
                {value: 'wan2gp' as const, label: 'wan2gp', hint: 'for GPUs under 24 GB'},
            ],
        }),
    )
}

const id = a.id
log.info(`Writing ${styles.muted(`projects/${id}/`)}`)
await writeProject(id, {
    songFile: a.librarySong ? undefined : a.songFile,
    idea: a.idea,
    lyrics: a.librarySong ? undefined : (a.ownLyrics ?? a.lyrics),
    storyIdea: a.storyIdea,
    style: a.style,
    musicStyle: a.musicStyle,
    config,
    ...setCast(a.cast),
})
if (a.librarySong) {
    const song = a.librarySong
    await importOrRemove(id, async () => importSong(library, song, new ProjectStore(id), await loadProjectConfig(`projects/${id}`)))
    log.step(
        'Song',
        `${a.librarySong.name} ${styles.muted(`from the library - the analysis, ${Object.keys(a.librarySong.stems).length} stems and the timing are taken over, the plan starts at the story`)}`,
    )
}
log.output(`projects/${id}/`)

// start it right away - the whole run, or only the song to listen to first (a generated song is the cheap step to judge
// before hours of rendering); the command is printed either way, for later
const render = hasSong() ? 'images,videos,final' : 'song,images,videos,final'
const start = answer(
    await p.select({
        message: 'Start it now?',
        initialValue: hasSong() ? 'no' : 'song',
        options: [
            ...(hasSong() ? [] : [{value: 'song', label: 'Only generate the song now', hint: 'listen to it first'}]),
            {value: 'all', label: 'Start the whole run now', hint: `--render=${render}`},
            {value: 'no', label: 'Not now'},
        ],
    }),
)
if (start === 'no') {
    log.next(`bun run plan ${id} --render=${render}`)
    process.exit(0)
}
const run = start === 'song' ? 'song' : render
log.success(`Created - running bun run plan ${id} --render=${run}`)
const result = Bun.spawnSync(['bun', 'index.ts', id, `--render=${run}`], {stdio: ['inherit', 'inherit', 'inherit']})
if (result.exitCode === 0 && start === 'song')
    log.info(`\nSong ready - listen to projects/${id}/input/song.wav, then continue with:\n\n  bun run plan ${id} --render=images,videos,final\n`)
if (result.exitCode !== 0) log.info(`\nThe run stopped - start it again with:\n\n  bun run plan ${id} --render=${run}\n`)
process.exit(result.exitCode ?? 1)

/** The first line of a text, cut to a few words - for the summary. */
function short(text: string | undefined) {
    const first =
        (text ?? '')
            .split('\n')
            .find(l => l.trim())
            ?.trim() ?? ''
    return first.length > 40 ? `${first.slice(0, 40)}…` : first
}

function splitNames(value: string) {
    return value
        .split(',')
        .map(n => n.trim())
        .filter(Boolean)
}

function resolutionText(r: Resolution) {
    return r === -1 ? 'workflow default' : typeof r === 'number' ? `${r} MP` : r
}

/** An image or video workflow from comfy/workflows/ - the film pipeline's own and the helper ones are not offered. */
async function askWorkflow(label: string, kind: 'image' | 'video'): Promise<string> {
    const fallback = kind === 'image' ? defaults.imageWorkflow : defaults.videoWorkflow
    const names = projectWorkflows(
        readdirSync(workflowDir)
            .filter(f => f.endsWith('.ts'))
            .map(f => f.slice(0, -3)),
        kind,
    ).sort((a, b) => Number(b === fallback) - Number(a === fallback) || a.localeCompare(b))
    return answer(
        await p.select({
            message: label,
            initialValue: fallback,
            options: names.map(n => ({
                value: n,
                label: n,
                hint: [WORKFLOW_HINTS[n], n === fallback ? 'default' : ''].filter(Boolean).join(' · ') || undefined,
            })),
        }),
    )
}
