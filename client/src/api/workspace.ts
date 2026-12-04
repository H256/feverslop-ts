import type {
  LooksView,
  EditorServer,
  Library,
  LibraryChange,
  ListingStatus,
  StatsView,
  MachineCheck,
  ModelAction,
  ModelCatalog,
  ModelRun,
  NewFilm,
  NewProject,
  SetupChange,
  SetupView,
  ProjectListing,
  RunInfo,
} from '../../../shared/workspace'
import type {LabAsk, LabRun, LabView} from '../../../shared/lab'
import {getJson, postForm, postJson} from './http'
import {projectRoot} from './urls'

/** What is not of one project: the start page, the library, the render servers. */
export const workspace = {
  projects: (signal?: AbortSignal) => getJson<{projects: ProjectListing[]}>('/api/projects', signal),
  status: (project: ProjectListing, signal?: AbortSignal) => getJson<ListingStatus>(`${projectRoot(project)}/api/status`, signal),
  servers: (signal?: AbortSignal) => getJson<{servers: EditorServer[]}>('/api/servers', signal),
  /** What `bun run doctor` says of this machine. */
  doctor: (signal?: AbortSignal) => getJson<{checks: MachineCheck[]}>('/api/doctor', signal),
  /** The servers of this machine: bun run setup show --json (#831). */
  setup: (signal?: AbortSignal) => getJson<SetupView>('/api/setup', signal),
  /** A change of them: bun run setup <command> --… */
  changeSetup: (change: SetupChange) => postJson<{said: string[]}>('/api/setup', change),
  /** The model files of the workflows on each render server, as `bun run models --json` says it, and the download running (#1270). */
  models: (all: boolean, signal?: AbortSignal) => getJson<ModelCatalog & {run: ModelRun}>(`/api/models${all ? '?all' : ''}`, signal),
  /** bun run models pull | stop | remove */
  changeModels: (action: ModelAction) => postJson<ModelRun>('/api/models', action),
  /** The Lab (#1276): its presets, workflows and runs; a render, a stop, and the settings taken to a shot. */
  lab: (signal?: AbortSignal) => getJson<LabView>('/api/lab', signal),
  renderLab: (asked: LabAsk) => postJson<LabRun>('/api/lab', asked),
  stopLab: () => postJson<LabRun>('/api/lab/stop', {}),
  useLab: (asked: {lab: string; project: string; shot: string}) => postJson<{said: string[]}>('/api/lab/use', asked),
  /** The looks and deliveries for the forms of a new video (#1277). */
  looks: (signal?: AbortSignal) => getJson<LooksView>('/api/looks', signal),
  /** A new music video, made by `bun run init` with these as its options. */
  createProject: (project: NewProject) => postJson<{id: string}>('/api/projects/new', project),
  /** A song chosen in the form of a new music video, sent - the page cannot say where the file is (#939). `file` is where the server put it. */
  uploadSong: (form: FormData) => postForm<{file: string; name: string; bytes: number}>('/api/uploads/song', form),
  /** A picture of a person or place set in the form of a new music video or film (#1252). `file` is where the server put it. */
  uploadCastPicture: (form: FormData) => postForm<{file: string; name: string}>('/api/uploads/cast-picture', form),
  /** A new film, made by `bun run film:init` with these as its options. */
  createFilm: (film: NewFilm) => postJson<{id: string}>('/api/films/new', film),
  library: (signal?: AbortSignal) => getJson<Library>('/api/library/assets', signal),
  /** What `bun run library rename|describe|remove` does (#835). */
  changeLibrary: (change: LibraryChange) => postJson<unknown>('/api/library/change', change),
  createAsset: (form: FormData) => postForm<{run: RunInfo}>('/api/library/create', form),
  libraryEvents: '/api/library/run-events',
  /** The measured times of this machine, as `bun run stats --json` reports them (#836). */
  stats: (filters: {since?: string; kind?: string}, signal?: AbortSignal) =>
    getJson<StatsView>(`/api/stats?${new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][])}`, signal),
}
