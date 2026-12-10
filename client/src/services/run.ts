import type {Route} from '../../../shared/route'
import {computed, onScopeDispose, ref, shallowRef} from 'vue'
import type {ClipProgress, RunEvent, RunEvents, RunHistory, RunInfo, RunLines, RunProgress, RunRequest} from '../../../shared/workspace'
import {errorText} from '../lib/format'
import {defineService} from './service'
import type {Toasts} from './toasts'

const LOG_MOST = 400_000
const LOG_KEPT = 200_000

/** Whose runs are followed: a project's, or the library's - where its events come from and how it is stopped. */
type RunScope = {
  events: string
  stop?: () => Promise<unknown>
  said?: {done: string; failed: string}
  // the runs waiting in the queue and those that ended (#837), and taking a waiting one out
  history?: () => Promise<RunHistory>
  unqueue?: (id: string) => Promise<unknown>
  // the stages of the project's route (#1271), shown in the run bar while the whole video is made
  route?: () => Route | undefined
}
type RunEnd = (current: RunInfo | null, action: RunRequest | undefined) => void

/**
 * What the events of a run say (#829): the step it is at - the last one begun or taken from the project -, its warnings, why it
 * failed and what to do, and whether it ended well. Events from before `since` (the start of the run followed) belong to another.
 */
type RunSaid = {step: string; warnings: string[]; failure?: {message: string; advice?: string}; done?: {output?: string; next?: string}}
export function runSaid(events: RunEvent[], since = 0): RunSaid {
  const said: RunSaid = {step: '', warnings: []}
  for (const event of events) {
    if (event.at < since) continue
    if (event.type === 'step' && event.state !== 'done') said.step = event.title
    if (event.type === 'warning') said.warnings.push(event.message)
    if (event.type === 'failed') said.failure = {message: event.message, advice: event.advice}
    if (event.type === 'done') said.done = {output: event.output, next: event.next}
  }
  return said
}
/**
 * How far a render of clips is (#775), from the run's job events (#829): the clips it said it renders, each waiting until its job
 * runs on a server, then done or failed. Undefined for a run that renders no clips. Events from before `since` belong to another run.
 */
export function jobProgress(events: RunEvent[], since = 0): RunProgress | undefined {
  const clips: Record<string, ClipProgress> = {}
  for (const event of events) {
    if (event.at < since) continue
    if (event.type === 'jobs' && event.kind === 'clip') for (const id of event.ids) clips[id] ??= 'waiting'
    if (event.type === 'job' && event.kind === 'clip' && event.id in clips) clips[event.id] = event.state === 'running' ? 'rendering' : event.state
  }
  const states = Object.values(clips)
  return states.length ? {clips, done: states.filter(state => state === 'done').length, total: states.length} : undefined
}
/** How long the events may be away before the dock says so: the browser's own reconnect after a closed stream takes about that. */
const LOST_AFTER_MS = 2000
/** When the browser gave up on the events (an answer that is no stream), they are asked again after this. */
const RETRY_MS = 3000

/** The words of a failed run's toast (#1387): why it failed and what to do, as the run said it - else the generic line. */
export const failedRunText = (generic: string, failure?: RunSaid['failure']) =>
  failure
    ? [`${generic.replace(/ - see the log$/, '')}: ${failure.message}`, failure.advice && `What to do: ${failure.advice}`].filter(Boolean).join(' ')
    : generic
export const failedRun = (run: RunInfo) => !run.running && run.code !== undefined && run.code !== 0
export const runStateText = (run: RunInfo) =>
  run.running ? (run.source === 'terminal' ? 'Running in the terminal' : 'Running') : failedRun(run) ? `Failed (${run.code})` : 'Finished'

/**
 * The run of the page's scope, started here or in the terminal: its state and its log as server-sent events. A new scope (another
 * project, the library) has a cursor of its own; a page that goes stops following, the run itself goes on.
 */
export function createRunDock(toasts: Toasts) {
  const current = shallowRef<RunInfo | null>(null)
  const log = ref('')
  const logOpen = ref(false)
  const closed = ref(false)
  /** A word more on the state, as the timeline knows it: how many clips are done. */
  const detail = ref('')
  /** The events of the run followed (#829), and what they say: its step, warnings and failure. How far a render of clips is; when it ended (#775). */
  const runEvents = shallowRef<RunEvent[]>([])
  // a little before the start the page knows: the clocks of the run and of the editor are the same machine's
  const said = computed(() => {
    const start = Date.parse(current.value?.startedAt ?? '')
    return runSaid(runEvents.value, Number.isNaN(start) ? 0 : start - 5000)
  })
  const step = computed(() => said.value.step)
  // how far a render of clips is - from the job events, while the run goes on (#829)
  const progress = computed(() => {
    if (!current.value?.running) return undefined
    const start = Date.parse(current.value.startedAt)
    return jobProgress(runEvents.value, Number.isNaN(start) ? 0 : start - 5000)
  })
  const endedAt = ref<number>()
  const scope = shallowRef<RunScope>()
  /** What waits behind the run and what ran before (#837): read as the scope is followed, as a run starts or ends, and while something waits. */
  const history = shallowRef<RunHistory>({queue: [], past: []})
  /** Why the queue and the runs before could not be read - empty once a read worked (#935). */
  const historyError = ref('')
  const readHistory = () => {
    const asked = scope.value
    void asked
      ?.history?.()
      .then(found => {
        if (scope.value !== asked) return
        history.value = found
        historyError.value = ''
      })
      .catch((cause: unknown) => {
        if (scope.value === asked) historyError.value = errorText(cause)
      })
  }
  /**
   * The line to the workspace, apart from the run (#935): lost when the events are away for a while - what the dock shows is then
   * from `updatedAt`, the last time an event came. A lost line says nothing about the run: it may go on, or have ended meanwhile.
   */
  const lost = ref(false)
  const updatedAt = ref<number>()
  let lostTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    updatedAt.value = Date.now()
    clearTimeout(lostTimer)
    lostTimer = undefined
    if (lost.value) {
      lost.value = false
      // back again: what waits and what ended may have changed while the line was away
      readHistory()
    }
  }
  const historyTimer = setInterval(() => {
    if (history.value.queue.length) readHistory()
  }, 3000)
  let startedAt: string | undefined
  const ends = new Set<RunEnd>()
  let source: EventSource | undefined
  let after = 0
  let wasRunning = false
  let action: RunRequest | undefined

  const forgetLine = () => {
    clearTimeout(lostTimer)
    clearTimeout(retryTimer)
    lostTimer = retryTimer = undefined
    lost.value = false
    updatedAt.value = undefined
    historyError.value = ''
  }
  const connect = () => {
    source?.close()
    clearTimeout(retryTimer)
    if (!scope.value) return
    const events = new EventSource(`${scope.value.events}?after=${after}`)
    source = events
    events.addEventListener('open', heard)
    events.addEventListener('error', () => {
      if (source !== events) return
      lostTimer ??= setTimeout(() => {
        if (source === events) lost.value = true
      }, LOST_AFTER_MS)
      // the browser tries again by itself - unless the answer was no stream at all: then this asks again
      if (events.readyState === EventSource.CLOSED) retryTimer = setTimeout(() => source === events && connect(), RETRY_MS)
    })
    events.addEventListener('lines', event => {
      heard()
      const {lines, next} = JSON.parse((event as MessageEvent<string>).data) as RunLines
      // our own reconnect starts from this cursor, the browser's own sends the id of the last event: nothing comes twice
      after = next
      const text = log.value + lines.join('\n') + '\n'
      log.value = text.length > LOG_MOST ? text.slice(-LOG_KEPT) : text
    })
    events.addEventListener('events', event => {
      heard()
      const answer = JSON.parse((event as MessageEvent<string>).data) as RunEvents
      // from 0: another run, or the first look - what was there before is not this run's
      runEvents.value = answer.from === 0 ? answer.events : [...runEvents.value, ...answer.events]
    })
    events.addEventListener('state', event => {
      heard()
      const state = JSON.parse((event as MessageEvent<string>).data) as RunInfo | null
      // another run: its own time
      if (state && state.startedAt !== startedAt) {
        startedAt = state.startedAt
        endedAt.value = undefined
      }
      if (!state?.running && state && endedAt.value === undefined) endedAt.value = Date.now()
      if (state?.startedAt !== current.value?.startedAt || state?.running !== current.value?.running) readHistory()
      current.value = state
      if (state) closed.value = false
      if (!state?.running) detail.value = ''
      if (state?.running) wasRunning = true
      else if (wasRunning) {
        wasRunning = false
        const words = scope.value?.said ?? {done: 'The run is done', failed: 'The run failed - see the log'}
        // why it failed, in the toast and so in its Copy (#1387) - the events came in before the end of the run
        toasts.show(!state ? 'The run has ended' : state.code ? failedRunText(words.failed, said.value.failure) : words.done, !!state?.code)
        if (state?.code) logOpen.value = true
        const asked = action
        action = undefined
        for (const end of ends) end(state, asked)
      }
    })
  }

  /** Follows the runs of a scope while the caller lives. */
  const follow = (next: RunScope) => {
    endedAt.value = undefined
    startedAt = undefined
    scope.value = next
    after = 0
    log.value = ''
    runEvents.value = []
    current.value = null
    wasRunning = false
    // what was asked in another scope is not what ends here
    action = undefined
    history.value = {queue: [], past: []}
    // the line of another scope is not this one's (#935)
    forgetLine()
    connect()
    readHistory()
    onScopeDispose(() => {
      if (scope.value !== next) return
      source?.close()
      source = undefined
      forgetLine()
      scope.value = undefined
      current.value = null
      action = undefined
    })
  }
  /** A run this page just started: its log from the start. */
  const started = (run: RunInfo, asked?: RunRequest) => {
    action = asked
    wasRunning = true
    log.value = ''
    runEvents.value = []
    endedAt.value = undefined
    after = 0
    current.value = run
    closed.value = false
    connect()
  }
  /**
   * Taken before a run is asked for, called with the server's answer: the run is followed only when the scope it was asked in is
   * still the one followed. An answer that comes after the page went (back to a project, on to the library) starts nothing there.
   */
  const starter = () => {
    const asked = scope.value
    return (run: RunInfo, request?: RunRequest) => {
      if (asked && scope.value === asked) started(run, request)
    }
  }
  /** Called when a run of this scope ends, while the caller lives. */
  const onEnd = (end: RunEnd) => {
    ends.add(end)
    onScopeDispose(() => ends.delete(end))
  }
  const running = () => !!current.value?.running
  const dispose = () => {
    forgetLine()
    clearInterval(historyTimer)
    source?.close()
    ends.clear()
  }
  return {
    current,
    log,
    logOpen,
    closed,
    detail,
    step,
    said,
    progress,
    endedAt,
    scope,
    history,
    historyError,
    lost,
    updatedAt,
    readHistory,
    follow,
    starter,
    onEnd,
    running,
    dispose,
  }
}
export type RunDock = ReturnType<typeof createRunDock>
export const RunService = defineService<RunDock>('run')
export const useRunDock = RunService.use
