import {computed, ref, type Ref} from 'vue'
import {BRIEF_RULE, type BriefAsk, briefInstruction} from '../../../../shared/brief'
import type {DirectionChange, DirectionEdit, DirectionRule, DirectionShot, DirectionSize, InstrumentRest} from '../../../../shared/direction'
import {usePending} from '../../composables/usePending'
import {useResource} from '../../composables/useResource'
import {useRunDock} from '../../services/run'
import {useToasts} from '../../services/toasts'
import {useProject} from '../project/session'

/**
 * One shot, directed where it is seen (#735, #1278): who is in it and what each of them does, its brief, instructions for it (the
 * language model turns them into the shot's fields - a proposal) and the direct edits the code makes itself. What is proposed is
 * shown field by field; taking it - and every direct edit - builds the clip prompts again. Shared by the parts of the shot panel.
 */
export function useShotDirection(shotId: Ref<string | undefined>) {
  const {api, busy, start, changing, project} = useProject()
  const toasts = useToasts()
  const {data: view, loading, error, reload} = useResource(signal => api.direction(signal))
  useRunDock().onEnd(() => {
    void reload()
  })
  const {pending: saving, during} = usePending()
  const blocked = computed(() => busy.value || saving.value)
  const film = computed(() => project.value.kind === 'film')

  const shot = computed<DirectionShot | undefined>(() => view.value?.shots.find(s => s.id === shotId.value))
  const data = computed(() => (shot.value?.data ?? {}) as Record<string, unknown>)
  const nameOf = (id: string) => view.value?.characters.find(c => c.id === id)?.name ?? id
  const mine = <T extends {scope: {kind: string; id?: string}}>(items: T[]) => items.filter(i => i.scope.kind === 'shot' && i.scope.id === shotId.value)
  const rules = computed(() => mine((view.value?.rules ?? []) as DirectionRule[]))
  const edits = computed(() => mine((view.value?.edits ?? []) as DirectionEdit[]))
  const issues = computed(() => (view.value?.editIssues ?? []).filter(i => i.shotId === shotId.value))
  const change = computed<DirectionChange | undefined>(() => view.value?.proposal?.changes.find(c => c.shotId === shotId.value))
  const otherChanges = computed(() => (view.value?.proposal?.changes.length ?? 0) - (change.value ? 1 : 0))

  // one guarded action for every change: a failure goes when the next change works (#940)
  const changeGuarded = toasts.guard((job: () => Promise<unknown>, done: () => void) =>
    during(async () => {
      await job()
      await reload()
      done()
    }),
  )
  /** A change saved, then the direction read again; true when it went through - a failure is said as a toast. */
  const work = async (job: () => Promise<unknown>) => {
    let done = false
    await changeGuarded(job, () => (done = true))
    return done
  }
  const rests = computed<InstrumentRest[]>(() => view.value?.rests ?? [])
  const saveRests = (next: InstrumentRest[]) =>
    work(async () => {
      await api.saveRests(next)
      toasts.show('Saved in input/rests.txt. The next plan run plans the shots again with it.')
    })
  // people brought in with nothing to do yet: a proposal writes them in, with or without an instruction
  const writeIns = computed(() => issues.value.filter(i => i.mentions).length)
  /** An instruction for the shot saved - and, to propose, the language model asked in the same step. */
  const saveRule = (rule: DirectionRule, propose: boolean) =>
    work(async () => {
      await api.saveDirection([...(view.value?.rules ?? []), rule])
      if (propose && rule.scope.kind === 'shot') await start({type: 'direction', shotId: rule.scope.id})
    })
  /** Improve, another version, rewrite: a fixed instruction for the shot - it replaces the one asked before - proposed at once. */
  const assist = (what: BriefAsk, words = '') =>
    work(async () => {
      const id = shotId.value!
      const others = (view.value?.rules ?? []).filter(r => !(r.id.startsWith(BRIEF_RULE) && r.scope.kind === 'shot' && r.scope.id === id))
      await api.saveDirection([...others, {id: `${BRIEF_RULE}${crypto.randomUUID()}`, text: briefInstruction(what, words), scope: {kind: 'shot', id}}])
      await start({type: 'direction', shotId: id})
    })
  const saveEdits = (next: DirectionEdit[]) =>
    work(async () => {
      await changing(rebuild => api.saveDirectionEdits(next, rebuild))
    })
  /** A direct edit of this shot that replaces one of the same kind. */
  const set = (edit: Pick<DirectionEdit, 'size' | 'camera' | 'type' | 'brief'>) => {
    const kind = Object.keys(edit)[0] as keyof typeof edit
    const id = shotId.value!
    return saveEdits([
      ...(view.value?.edits ?? []).filter(e => !(e[kind] !== undefined && e.scope.kind === 'shot' && e.scope.id === id)),
      {id: crypto.randomUUID(), scope: {kind: 'shot', id}, ...edit},
    ])
  }
  // people taken out without building the prompts, for the proposal to do it: dropped, they are built now - one request
  const unbuilt = ref(false)
  const take = () =>
    work(async () => {
      // the conflicts are shown right above: taking it with them is the director's choice (#795)
      const proposal = view.value?.proposal
      const id = shotId.value
      if (!id || !proposal || otherChanges.value || !change.value) return
      await changing(rebuild => api.takeDirection(!!proposal.conflicts.length, rebuild, {shotId: id, proposalId: proposal.id}))
      unbuilt.value = false
      toasts.show('Taken. The clip prompts are built again; render the clip when it is done.')
    })
  const drop = () =>
    work(async () => {
      if (unbuilt.value) await changing(servers => api.dropDirection(servers))
      else await api.dropDirection()
      unbuilt.value = false
    })
  // several people out of the shot in one go (#790), or people of the cast brought in (#792): one save, then one run - the prompts
  // built again, or, when the shot's words still name them or leave them nothing to do, one proposal that writes it (#830)
  const people = (what: {add?: string[]; remove?: string[]; words?: string}) =>
    work(async () => {
      const done = await changing(servers => api.shotPeople({shotId: shotId.value!, ...what}, servers))
      if (done.proposing) unbuilt.value = true
    })

  return {
    shotId,
    view,
    loading,
    error,
    reload,
    blocked,
    busy,
    film,
    shot,
    data,
    nameOf,
    rules,
    edits,
    issues,
    change,
    otherChanges,
    writeIns,
    saveRule,
    assist,
    set,
    sized: (size: DirectionSize) => set({size}),
    unedit: (edit: DirectionEdit) => saveEdits((view.value?.edits ?? []).filter(e => e.id !== edit.id)),
    removeRule: (rule: DirectionRule) => work(() => api.saveDirection((view.value?.rules ?? []).filter(r => r.id !== rule.id))),
    proposeAgain: () => work(() => start({type: 'direction', shotId: shotId.value!})),
    take,
    drop,
    bringIn: (ids: string[], words: string) => people({add: ids, ...(words ? {words} : {})}),
    takeOut: (ids: string[]) => people({remove: ids}),
    rests,
    /** the player's instrument pauses for the whole shot (#1406): input/rests.txt, planned in by the next run */
    rest: (id: string) => {
      const stem = view.value?.characters.find(c => c.id === id)?.propStem
      const {start, end} = shot.value ?? {}
      if (!stem || start === undefined || end === undefined) return Promise.resolve(false)
      return saveRests([...rests.value, {stem, start, end}])
    },
    /** the player's solo over the whole shot (#1256): they lead in it, the next run plans the shots so */
    solo: (id: string) => {
      const stem = view.value?.characters.find(c => c.id === id)?.propStem
      const {start, end} = shot.value ?? {}
      if (!stem || start === undefined || end === undefined) return Promise.resolve(false)
      return saveRests([...rests.value, {stem, start, end, solo: true}])
    },
    unrest: (r: InstrumentRest) => saveRests(rests.value.filter(o => o !== r)),
  }
}
export type ShotDirection = ReturnType<typeof useShotDirection>
