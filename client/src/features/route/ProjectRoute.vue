<script setup lang="ts">
import {computed, h, reactive, ref} from 'vue'
import {useRouter} from 'vue-router'
import {ROUTE_PAGES, timeSaid} from '../../../../shared/route'
import AppIcon from '../../components/AppIcon.vue'
import FormField from '../../components/FormField.vue'
import StageBar from '../../components/StageBar.vue'
import {usePolling} from '../../composables/usePolling'
import {clock} from '../../lib/format'
import {useAsk} from '../../services/ask'
import {useRunDock} from '../../services/run'
import {useToasts} from '../../services/toasts'
import {useProject} from '../project/session'
import {makeDraft} from './makeDraft'
import MakeOverview from './MakeOverview.vue'

/**
 * The stage bar of a music video under its tabs (#1271), with its one main button - what the state calls for - and Make the video:
 * the overview first, then `bun run make`. While it runs: Stop, and Open and fix (stops and opens the stage's page).
 */
const {project, status, loadStatus, start, root, busy, api} = useProject()
const run = useRunDock()
const ask = useAsk()
const toasts = useToasts()
const router = useRouter()
const route = computed(() => status.value?.route)
const making = computed(() => !!run.current.value?.running && /tools\/make\.ts|bun run make/.test(run.current.value.command))
// the stages change while a run goes on
usePolling(
  async () => {
    if (making.value) await loadStatus()
  },
  10000,
  {onFocus: false},
)
const open = computed(() => route.value?.stages.find(s => s.state === 'now'))
const trialStates = {current: 'ready', stale: 'out of date', missing: 'missing'}

const make = toasts.guard(async () => {
  const found = route.value
  if (!found) return
  const draft = reactive(makeDraft(found))
  const yes = await ask({
    title: 'Make the video',
    lines: ['Story, cast, look, shots, render and finish, one after the other: bun run make.'],
    body: () => h(MakeOverview, {route: found, draft}),
    confirm: 'Start',
    render: true,
  })
  if (yes) await start({type: 'make', stopAt: [...draft.stopAt], skip: [...draft.skip], auto: draft.auto})
})
const renderTrial = async (label: string, savedId?: string) => {
  const {clips, groups} = project.value
  const first = clips[0]
  if (!first) throw Error('There is no planned clip to render.')
  const clipId = ref(clips.find(clip => clip.id === savedId)?.id ?? first.id)
  const options = clips.map(clip => {
    const section = groups.find(group => group.id === clip.group)?.label
    return {id: clip.id, label: [clip.id, clock(clip.start), section].filter(Boolean).join(' · ')}
  })
  const yes = await ask({
    title: label,
    body: () =>
      h(
        FormField,
        {label: 'Trial clip'},
        {
          default: () =>
            h(
              'select',
              {
                value: clipId.value,
                onChange: (event: Event) => {
                  clipId.value = (event.target as HTMLSelectElement).value
                },
              },
              options.map(option => h('option', {value: option.id}, option.label)),
            ),
        },
      ),
    confirm: 'Run it',
    render: true,
  })
  if (yes) await start({type: 'clips', ids: [clipId.value], trial: true})
}
const go = toasts.guard(async () => {
  const main = route.value?.main
  if (!main) return
  if (main.kind === 'review') return void (await router.push(`${root}/direction`))
  if (main.kind === 'assemble') return void (await start({type: 'final'}))
  if (main.kind === 'trial') return renderTrial(main.label, route.value?.trial?.id)
  const yes = await ask({
    title: main.label,
    lines: ['It runs on to the next stop: bun run make.', main.seconds !== undefined && `About ${timeSaid(main.seconds)}.`],
    confirm: 'Run it',
    render: true,
  })
  if (yes) await start({type: 'make'})
})
const stop = toasts.guard(async () => {
  await api.stop()
})
const fix = toasts.guard(async () => {
  const stage = open.value?.stage ?? 'render'
  if (making.value) await api.stop()
  await router.push(`${root}/${ROUTE_PAGES[stage]}`)
})
</script>

<template>
  <StageBar v-if="route" :route="route" class="pr-bar">
    <span v-if="route.trial" class="muted pr-said" role="status">Trial {{ route.trial.id }} · {{ trialStates[route.trial.state] }}</span>
    <template v-if="making">
      <button class="btn mini danger" @click="stop"><AppIcon name="stop" />Stop</button>
      <button class="btn mini" @click="fix">Open and fix</button>
    </template>
    <template v-else-if="route.main.kind !== 'done'">
      <span v-if="route.stopped" class="muted pr-said" role="status">Stopped after {{ route.stopped }}.</span>
      <button class="btn mini primary" :disabled="busy" @click="go">
        {{ route.stopped ? 'Continue: ' : '' }}{{ route.main.label
        }}<template v-if="route.main.seconds !== undefined"> · {{ timeSaid(route.main.seconds) }}</template>
      </button>
      <button v-if="open" class="btn mini" @click="fix">Open and fix</button>
      <button class="btn mini" :disabled="busy" @click="make">Make the video…</button>
    </template>
    <span v-else class="muted pr-said">All done</span>
  </StageBar>
</template>

<style scoped>
.pr-bar {
  width: 100%;
}
.pr-said {
  font-size: var(--text-s);
}
</style>
