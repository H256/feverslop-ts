// The route from a song to the finished video (#1271): its stages, where a project stands in them, and what a run is to do -
// the same for `bun run make`, `bun run status` and the stage bar of the workspace.

export const ROUTE = ['story', 'cast', 'look', 'shots', 'render', 'finish'] as const
export type RouteStage = (typeof ROUTE)[number]
export const ROUTE_NAMES: Record<RouteStage, string> = {story: 'Story', cast: 'Cast', look: 'Look', shots: 'Shots', render: 'Render', finish: 'Finish'}
/** The page of a stage, relative to the project - '' is the timeline. */
export const ROUTE_PAGES: Record<RouteStage, string> = {story: 'story', cast: 'casting', look: 'look', shots: '', render: '', finish: 'postwork'}

/** Where a run can stop: after a stage - or after one trial clip, before all of them are rendered. */
export const STOPS = ['story', 'cast', 'look', 'shots', 'trial', 'render'] as const
export type Stop = (typeof STOPS)[number]
export const DEFAULT_STOPS: Stop[] = ['cast', 'trial']
/** The stages a run may leave out: the pictures in a look run of their own, and the finishing. The others are what the video is made of. */
export const SKIPPABLE = ['look', 'finish'] as const
export type Skippable = (typeof SKIPPABLE)[number]

export type MakeOptions = {stopAt: Stop[]; skip: Skippable[]; auto: boolean}

export type StageView = {
    stage: RouteStage
    state: 'done' | 'now' | 'next' | 'skipped'
    /** how much of it is there: clips rendered, steps planned */
    done: number
    total: number
    /** what is left of it, from measured times - absent when nothing like it was measured */
    seconds?: number
    /** the model or workflow it runs on, and its LoRA */
    uses: string
}

/** The one thing to do next, for the main button of a page. */
export type MainAction = {
    kind: 'plan' | 'pictures' | 'trial' | 'render' | 'assemble' | 'done' | 'review'
    label: string
    seconds?: number
}

export type TrialStatus = {id: string; state: 'missing' | 'stale' | 'current'}
export type Route = {stages: StageView[]; options: MakeOptions; main: MainAction; stopped?: Stop; trial?: TrialStatus}

export const totalSeconds = (stages: StageView[]) =>
    stages.filter(s => s.state !== 'done' && s.state !== 'skipped').reduce((sum, s) => sum + (s.seconds ?? 0), 0)
export const unknownStages = (stages: StageView[]) =>
    stages.filter(s => s.state !== 'done' && s.state !== 'skipped' && s.seconds === undefined).map(s => s.stage)

export function timeSaid(seconds: number | undefined): string {
    if (seconds === undefined) return 'no measurement'
    if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`
    const minutes = Math.round(seconds / 60)
    return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
