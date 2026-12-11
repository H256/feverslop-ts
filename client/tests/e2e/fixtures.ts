import type {Page, Route} from '@playwright/test'
import type {
  BookView,
  ConfigImpact,
  ConfigResult,
  ConfigView,
  CastingRedo,
  CastingView,
  CastView,
  EditorClip,
  EditorFreshness,
  EditorProject,
  EditorReference,
  LookView,
  ProjectStatus,
  SingingView,
  TimingView,
} from '../../../shared/workspace'

/** A small music video, made up: two clips, one rendered, one singer and one who could sing, one line with two words. */
const picture = {
  id: 'ann',
  label: '<Picture 1>',
  file: 'output/assets/ann.png',
  kind: 'character',
  name: 'Ann',
  subject: 'ann',
  description: 'Ann in a red coat',
  exists: true,
  v: 1,
}
const clip = (id: string, start: number, rendered: boolean): EditorClip => ({
  id,
  frameStart: start * 24,
  frames: 120,
  start,
  end: start + 5,
  group: 'verse-1',
  context: {label: 'Beat 1', text: 'Ann walks into the bar'},
  prompt: '<Picture 1> walks slowly',
  shots: [{label: '[Shot 1]', at: 0, framing: 'wide', camera: 'static', subjects: ['ann'], people: []}],
  lines: start ? [] : [{at: 1, end: 3, text: 'Hello night', who: 'Ann', line: 0}],
  pictures: [picture],
  audio: [],
  dropped: [],
  marks: [],
  refined: [],
  ...(rendered ? {video: {file: `videos/${id}.mp4`, v: 1, seed: 7}} : {}),
})
export const project: EditorProject = {
  id: 'demo',
  kind: 'music',
  title: 'Demo song',
  fps: 24,
  seconds: 10,
  groups: [{id: 'verse-1', label: 'Verse', start: 0, end: 10}],
  clips: [clip('clip-1', 0, true), clip('clip-2', 5, false)],
  pictures: [{id: 'ann', kind: 'character', name: 'Ann', file: 'output/assets/ann.png', exists: true, v: 1}],
  final: {state: 'missing'},
  refinedVariants: [],
  finals: [],
  command: 'bun index.ts demo',
  sings: true,
  timed: true,
  plan: {stage: 'plan'},
  postwork: {
    label: {marker: 'generated-white50', mode: 'credits', seconds: 5, interval: 60, corner: 'top-right', size: 6, margin: 3},
    intro: {file: '', fade: 0},
    credits: {
      opening: true,
      end: true,
      openingSeconds: 4,
      endSeconds: 0,
      title: '',
      artist: 'Klemens',
      director: '',
      artistLabel: 'by',
      directorLabel: 'Directed by',
      disclosure: 'Contains AI-generated content',
      marker: '',
      extra: ['Thanks to the band'],
      hardware: '',
      facts: true,
      sound: '',
      font: '',
    },
    description: {about: '', story: true, facts: true, hardware: '', extra: [], tags: ['AIgenerated', 'feverslop']},
    mix: {musicVolume: 1, clipVolume: -1, music: '', musicOffset: 0, fadeIn: 0, fadeOut: 0, duck: false, sounds: []},
    finish: {
      on: false,
      picture: {look: 'none', lut: '', colorMatch: 0, exposure: 0, contrast: 1.03, saturation: 1.03, temperature: 0, vignette: 0, sharpen: 0.4, grain: 0},
    },
    introFound: 'input/intro.mp4',
    markers: ['generated-white', 'generated-white50', 'basic-black'],
    edits: [],
  },
}
const fresh: EditorFreshness = {clips: {'clip-1': 'current'}, pictures: {ann: 'current'}}
const status: ProjectStatus = {
  steps: [],
  changed: [],
  pictures: {total: 1, missing: 0, stale: 0},
  clips: {total: 2, missing: 1, stale: 0},
  final: 'missing',
  next: {command: 'bun index.ts demo --render=videos', why: 'Render 1 clip'},
}
const book: BookView = {text: 'Once upon a time', editable: true, builtOn: ['summary'], keptByCast: [], stage: 'plan', storyBrief: 'A night train'}
const look: LookView = {
  lookBrief: 'Neon night',
  characters: [{kind: 'character', id: 'ann', name: 'Ann', look: 'red coat', description: 'a woman', library: 'ann-library'}],
  locations: [],
  briefBuiltOn: [],
  builtOn: ['shotMoments'],
}
const cast: CastView = {characters: [{id: 'ann', name: 'Ann', role: 'singer'}], locations: [{id: 'bar', name: 'Bar'}], canAdd: true, builtOn: [], remakes: []}
const casting: CastingView = {
  roles: [
    {kind: 'character', id: 'ann', name: 'Ann', prop: 'lantern', copied: false, clips: ['clip-1'], errors: [], warnings: []},
    {kind: 'location', id: 'bar', name: 'Bar', copied: false, clips: ['clip-1'], errors: [], warnings: []},
  ],
  errors: [],
  warnings: [],
  options: {character: ['kael'], location: []},
  propPictures: false,
  props: [],
  libraryProps: [],
}
const castingRedo: CastingRedo = {changes: [], redo: []}
const reference: EditorReference = {
  id: 'ann',
  kind: 'character',
  name: 'Ann',
  prompt: 'Ann in red',
  description: 'Ann',
  file: 'output/assets/ann.png',
  picture: {file: 'output/assets/ann.png', v: 1},
  frames: [],
  hasSheet: false,
  ownPicture: false,
  ownAnchor: false,
  looks: [],
  clips: ['clip-1'],
  versions: [],
  readsViews: false,
}
const words = [
  {text: 'Hello', start: 1, end: 2},
  {text: 'night', start: 2, end: 3},
]
const singing: SingingView = {
  singers: ['ann'],
  lines: [{line: 0, text: 'Hello night', section: 'Verse', start: 1, end: 3, singers: ['ann'], words, estimated: false, beats: ['beat-1'], clips: ['clip-1']}],
  characters: [
    {id: 'ann', name: 'Ann', beats: ['beat-1'], clips: ['clip-1']},
    {id: 'ben', name: 'Ben', role: 'drummer', beats: [], clips: []},
  ],
  beats: [{id: 'beat-1', characterIds: ['ann'], planned: true, clips: ['clip-1']}],
  unplanned: [],
}
const timing: TimingView = {
  duration: 10,
  lines: [{line: 0, section: 'Verse', text: 'Hello night', words, estimated: true, byHand: false, beats: ['beat-1']}],
  cuts: [
    {id: 'clip-1', start: 0, end: 5, beat: 'beat-1'},
    {id: 'clip-2', start: 5, end: 10},
  ],
  beats: [{id: 'beat-1', planned: true, clips: ['clip-1']}],
  unplanned: [],
  outdated: [{clip: 'clip-1', lines: [0]}],
}
// the vocals at 100 values a second: Hello starts at 1 s, the singing at 1.4 s - the first word starts 0.4 s early
const timingWave = Array.from({length: 1000}, (_, i) => (i >= 140 && i < 300 ? 0.6 : 0.004))
// the settings of the project: one workflow of its own, the rest as the defaults
const config: ConfigView = {
  settings: [
    {
      key: 'videoWorkflow',
      label: 'Video workflow',
      group: 'Workflows',
      control: 'select',
      note: 'Renders the clips.',
      value: 'h3-ref2video-2pass',
      default: 'h3-ref2video',
      own: true,
      choices: [
        {value: 'h3-ref2video', label: 'h3-ref2video'},
        {value: 'h3-ref2video-2pass', label: 'h3-ref2video-2pass'},
        {value: 'h3-ref2video-prism-2pass', label: 'h3-ref2video-prism-2pass'},
      ],
    },
    {key: 'videoResolution', label: 'Video size', group: 'Size', control: 'text', note: 'Megapixels or WIDTHxHEIGHT.', value: 2, default: -1, own: true},
    {
      key: 'qaRetries',
      label: 'Black or frozen retries',
      group: 'Seed and retries',
      control: 'number',
      note: 'Each retry is a whole render.',
      value: 0,
      default: 0,
      own: false,
    },
    // the finish: on, with grain of its own
    {
      key: 'finish',
      label: 'Finish',
      group: 'Finish',
      control: 'select',
      note: 'A grade, sharpen and grain of the final video.',
      value: true,
      default: false,
      own: true,
      choices: [
        {value: false, label: 'off'},
        {value: true, label: 'on'},
      ],
    },
    {
      key: 'finish.sharpen',
      label: 'Sharpen',
      group: 'Finish',
      needs: 'finish',
      control: 'number',
      step: 0.05,
      note: '0 = off.',
      value: 0.4,
      default: 0.4,
      own: false,
    },
    {
      key: 'finish.grain',
      label: 'Film grain',
      group: 'Finish',
      needs: 'finish',
      control: 'number',
      step: 0.5,
      note: '~3 is light.',
      value: 3,
      default: 0,
      own: true,
    },
  ],
}
const configImpact: ConfigImpact = {
  problems: [],
  changed: ['videoWorkflow'],
  stale: {clips: ['clip-1'], pictures: []},
  rendered: {clips: 1, pictures: 1},
  notes: [],
}
const configResult: ConfigResult = {...configImpact, written: true}
const started = {run: {source: 'here', command: 'bun index.ts demo', pid: 1, startedAt: '2026-11-03T00:00:00Z', running: true}}

const GETS: Record<string, unknown> = {
  project,
  freshness: fresh,
  status,
  waveform: {peaks: null},
  // nothing waits, nothing ran before: the run dock reads it as the server answers it (#837, #935)
  runs: {queue: [], past: []},
  'versions/clip-1': {versions: []},
  'versions/clip-2': {versions: []},
  references: {
    references: [
      reference,
      {
        ...reference,
        id: 'bar',
        kind: 'location',
        name: 'Bar',
        prompt: 'A bar at night',
        description: 'A bar',
        file: 'output/assets/bar.png',
        picture: {file: 'output/assets/bar.png', v: 1},
      },
      {
        ...reference,
        id: 'cem',
        name: 'Cem',
        prompt: 'Cem in grey',
        editedPrompt: 'Cem in green',
        description: 'Cem',
        file: 'output/assets/cem.png',
        picture: {file: 'output/assets/cem.png', v: 1},
      },
    ],
  },
  singing: {singing},
  timing: {timing},
  'timing-wave': {peaks: timingWave},
  casting,
  'casting-redo': castingRedo,
  cast: {cast},
  book,
  look,
  config,
  vision: {readable: true},
}
const POSTS: Record<string, unknown> = {
  run: started,
  stop: {stopped: true},
  estimate: {estimate: 'about 2 min', risks: []},
  book: {changed: true, dropped: []},
  look: {changed: true, dropped: [], remade: []},
  cast: {changed: true, dropped: [], remade: [], added: [], removed: [], renamed: []},
  casting: {written: true},
  singing: {changed: [0], replanned: ['beat-1'], added: [], newSingers: ['ben'], formerSingers: [], staleClips: ['clip-1']},
  timing: {changed: [0], slots: ['clip-1'], replanned: [], staleClips: [], crossing: []},
  'references/ann/rerender': started,
  'references/cem/rerender': started,
  'references/ann/own-anchor': started,
}

// a film of the pipeline's own (idea mode): Ana and Bo; a screenplay told anew without Bo and with Kai waits on the Story page (#589)
const filmCast: CastView = {
  characters: [
    {id: 'ana', name: 'Ana', role: 'the guest', appearance: 'tall', voice: 'low'},
    {id: 'bo', name: 'Bo', role: 'the porter', appearance: 'small', voice: 'high'},
  ],
  locations: [{id: 'hall', name: 'Hall', description: 'a hall'}],
  canAdd: false,
  builtOn: ['summary'],
  remakes: [],
  adapt: {dropped: ['summary', 'props', 'coverage']},
}
const filmBook: BookView = {
  text: 'INT. HALL - NIGHT\n\nBO\nVery.',
  editable: false,
  builtOn: [],
  keptByCast: ['summary', 'props', 'coverage'],
  stage: 'plan',
  proposal: 'INT. HALL - NIGHT\n\nKAI\nVery.',
  proposalCast: {added: ['Kai'], removed: ['Bo']},
}
const FILM_GETS: Record<string, unknown> = {
  project: {...project, kind: 'film', title: 'Demo film', command: 'bun film.ts demo', sings: false, timed: false},
  cast: {cast: filmCast},
  casting: {
    ...casting,
    roles: filmCast.characters.map(c => ({kind: 'character', id: c.id, name: c.name, role: c.role, copied: false, clips: [], errors: [], warnings: []})),
  },
  book: filmBook,
}

export type Posted = {path: string; body: unknown}
/**
 * The API of /p/music/demo (or /p/film/demo) answered from the fixtures; what the page posts is kept, in order. Media is not served: no pictures.
 * `changed`: fields of the project that differ from the fixture, for one test.
 */
export async function stubProject(page: Page, kind: 'music' | 'film' = 'music', changed: Partial<EditorProject> = {}) {
  const posted: Posted[] = []
  // as the server: a run started here is the one the events tell of
  let current: unknown = null
  const gets = kind === 'film' ? {...GETS, ...FILM_GETS} : GETS
  await page.route(new RegExp(`/p/${kind}/demo/api/`), async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(new RegExp(`^/p/${kind}/demo/api/`), '')
    if (path === 'run-events')
      return route.fulfill({status: 200, headers: {'Content-Type': 'text/event-stream'}, body: `event: state\ndata: ${JSON.stringify(current)}\n\n`})
    if (request.method() === 'POST') {
      // a form (an upload) is kept as its raw text: the test looks for its fields in it
      const form = request.headers()['content-type']?.startsWith('multipart/')
      posted.push({path, body: form ? request.postData() : request.postDataJSON()})
      if (path === 'config') return route.fulfill({json: request.postDataJSON().dryRun ? configImpact : configResult})
      if (path === 'book/brief') return route.fulfill({json: {text: request.postDataJSON().text}})
      if (path === 'run' || path.endsWith('/rerender') || path.endsWith('/own-anchor')) current = started.run
      return route.fulfill({json: POSTS[path] ?? {}})
    }
    if (path === 'project') return route.fulfill({json: {...(gets.project as EditorProject), ...changed}})
    return path in gets ? route.fulfill({json: gets[path]}) : route.fulfill({status: 404, body: 'Not found'})
  })
  await page.route(new RegExp(`/p/${kind}/demo/(media|thumb)/`), route => route.fulfill({status: 404, body: ''}))
  // one render server that can take a run, and one that is down: the question ticks only the first
  await page.route('**/api/servers', route =>
    route.fulfill({
      json: {
        servers: [
          {name: 'gpu', reachable: true, running: 0, pending: 0},
          {name: 'old', reachable: false, running: 0, pending: 0},
        ],
      },
    }),
  )
  return posted
}
