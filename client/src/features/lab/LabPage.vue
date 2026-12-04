<script setup lang="ts">
import {computed, reactive, ref, shallowRef} from 'vue'
import type {LabEntry, LabInput} from '../../../../shared/lab'
import {workspace} from '../../api/workspace'
import AppIcon from '../../components/AppIcon.vue'
import CalloutBox from '../../components/CalloutBox.vue'
import FormField from '../../components/FormField.vue'
import PageBar from '../../components/PageBar.vue'
import PanelCard from '../../components/PanelCard.vue'
import ResourceState from '../../components/ResourceState.vue'
import SplitLayout from '../../components/SplitLayout.vue'
import {usePolling} from '../../composables/usePolling'
import {useResource} from '../../composables/useResource'
import {errorText} from '../../lib/format'
import {usePageTitle} from '../../services/chrome'

/**
 * The Lab (#1276): one clip by hand on the left, the results and their comparison on the right. Every render is `bun run lab`,
 * queued by the server; nothing of a project is touched.
 */
usePageTitle('Lab', 'Workspace')
const {data, error, loading, reload} = useResource(signal => workspace.lab(signal))
const draft = reactive<Partial<LabInput>>({})
const preset = ref('')
const chosen = ref<string[]>(['h3-ref2video-film-prism-2pass'])
const servers = ref<string[]>([])
const failed = ref('')
const shown = ref('')

const value = <K extends keyof LabInput>(key: K) => (draft[key] ?? data.value!.defaults[key]) as LabInput[K]
const field = <K extends keyof LabInput>(key: K) => computed({get: () => value(key), set: v => void (draft[key] = v)})
const style = field('style'),
  place = field('place'),
  person = field('person'),
  personName = field('personName'),
  voice = field('voice'),
  size = field('size'),
  camera = field('camera'),
  action = field('action'),
  say = field('say'),
  sound = field('sound'),
  seconds = field('seconds'),
  seed = field('seed'),
  quality = field('quality')

// a preset fills the fields; what was typed before gives way to it
const apply = () => {
  const found = data.value?.presets.find(p => p.id === preset.value)
  if (!found) return
  const pictures = {start: draft.start, personPicture: draft.personPicture, placePicture: draft.placePicture}
  for (const key of Object.keys(draft) as (keyof LabInput)[]) delete draft[key]
  Object.assign(draft, found.input, pictures)
}

const PICTURES = [
  ['start', 'Start picture (the clip begins on it)'],
  ['personPicture', 'Picture of the person (else it is drawn)'],
  ['placePicture', 'Picture of the place (else it is drawn)'],
] as const
const names = reactive<Record<string, string>>({})
const sending = ref('')
const take = async (key: (typeof PICTURES)[number][0], file: File | undefined) => {
  if (!file) return
  sending.value = key
  failed.value = ''
  try {
    const form = new FormData()
    form.set('picture', file)
    const sent = await workspace.uploadCastPicture(form)
    draft[key] = sent.file
    names[key] = file.name
  } catch (e) {
    failed.value = errorText(e)
  } finally {
    sending.value = ''
  }
}
const picked = (key: (typeof PICTURES)[number][0], event: Event) => {
  const input = event.target as HTMLInputElement
  void take(key, input.files?.[0])
  input.value = ''
}

const run = async (workflows: string[]) => {
  failed.value = ''
  try {
    await workspace.renderLab({input: {...draft}, workflows, ...(servers.value.length ? {servers: servers.value} : {})})
    shown.value = ''
    await reload()
  } catch (e) {
    failed.value = errorText(e)
  }
}
const stop = async () => {
  await workspace.stopLab().catch(e => (failed.value = errorText(e)))
  await reload()
}
usePolling(async () => {
  if (data.value?.run.running) await reload()
}, 3000)

const current = computed<LabEntry | undefined>(() => data.value?.labs.find(l => l.name === shown.value) ?? data.value?.labs[0])
const media = (lab: LabEntry, file: string) => `/lab-media/${lab.name}/${file}`
const use = reactive({project: '', shot: ''})
const said = shallowRef<string[]>([])
const useIn = async (lab: LabEntry) => {
  failed.value = ''
  said.value = []
  try {
    said.value = (await workspace.useLab({lab: lab.name, project: use.project, shot: use.shot.trim()})).said
  } catch (e) {
    failed.value = errorText(e)
  }
}
</script>

<template>
  <div class="scrollpage view">
    <PageBar title="Lab"><span class="muted">One clip by hand, and the same input on several workflows. Nothing of a project is touched.</span></PageBar>
    <ResourceState :loading="loading" :error="error" :loaded="!!data" @retry="reload" />
    <SplitLayout v-if="data" side="minmax(320px, 1fr)" label="Results">
      <PanelCard title="The clip">
        <div class="lab-form">
          <FormField label="Preset">
            <select v-model="preset" @change="apply">
              <option value="">none</option>
              <option v-for="p in data.presets" :key="p.id" :value="p.id">{{ p.title }}</option>
            </select>
          </FormField>
          <FormField label="Style"><input v-model="style" type="text" /></FormField>
          <FormField label="Place"><textarea v-model="place" rows="2" /></FormField>
          <div class="u-row">
            <FormField label="Person (empty: nobody)"><textarea v-model="person" rows="2" /></FormField>
          </div>
          <div class="u-row">
            <FormField label="Their name"><input v-model="personName" type="text" /></FormField>
            <FormField label="Their voice"><input v-model="voice" type="text" /></FormField>
          </div>
          <div class="u-row">
            <FormField label="Shot size"><input v-model="size" type="text" /></FormField>
            <FormField label="Camera"><input v-model="camera" type="text" /></FormField>
          </div>
          <FormField label="What happens, by the second" note="One line per stretch: 0-2.5: {person} stands up. Without times: one line.">
            <textarea v-model="action" rows="4" />
          </FormField>
          <FormField label="A line the person says"><input v-model="say" type="text" /></FormField>
          <FormField label="Sound"><input v-model="sound" type="text" /></FormField>
          <div class="u-row">
            <FormField label="Seconds"><input v-model.number="seconds" type="number" min="1" max="10" step="0.5" /></FormField>
            <FormField label="Seed (-1: random)"><input v-model.number="seed" type="number" min="-1" step="1" /></FormField>
            <FormField label="Quality">
              <select v-model="quality">
                <option value="draft">Draft</option>
                <option value="final">Final</option>
              </select>
            </FormField>
          </div>
          <label v-for="[key, label] in PICTURES" :key="key" class="lab-drop" @dragover.prevent @drop.prevent="take(key, $event.dataTransfer?.files[0])">
            <span>{{ label }}</span>
            <input type="file" accept="image/*" @change="picked(key, $event)" />
            <span class="muted">{{ sending === key ? 'sending…' : draft[key] ? names[key] : 'choose or drop a picture' }}</span>
            <button v-if="draft[key]" type="button" class="btn mini" @click.prevent="delete draft[key]"><AppIcon name="remove" />Take it out</button>
          </label>
          <fieldset>
            <legend>Workflows</legend>
            <label v-for="workflow in data.workflows" :key="workflow" class="field field-check"
              ><input v-model="chosen" type="checkbox" :value="workflow" /><span>{{ workflow }}</span></label
            >
          </fieldset>
          <fieldset v-if="data.servers.length > 1">
            <legend>Servers (none chosen: whichever is free; several: each of them)</legend>
            <label v-for="server in data.servers" :key="server" class="field field-check"
              ><input v-model="servers" type="checkbox" :value="server" /><span>{{ server }}</span></label
            >
          </fieldset>
          <CalloutBox v-if="failed" kind="warn">{{ failed }}</CalloutBox>
        </div>
        <template #foot>
          <button type="button" class="btn primary" :disabled="!chosen.length" @click="run(chosen)">
            <AppIcon name="play" />Render {{ chosen.length > 1 ? `and compare (${chosen.length})` : '' }}
          </button>
          <button type="button" class="btn" @click="run(data.workflows)">Render on all workflows to compare ({{ data.workflows.length }})</button>
          <span v-if="data.run.running" class="muted">A render goes on - this one waits in the queue.</span>
        </template>
      </PanelCard>
      <template #side>
        <div class="lab-results">
          <p v-if="data.run.running" role="status">
            Rendering {{ data.run.name }}<template v-if="data.run.waiting.length">, {{ data.run.waiting.length }} waiting</template>.
            <button type="button" class="btn mini" @click="stop">Stop</button>
          </p>
          <details v-if="data.run.lines.length" :open="data.run.running">
            <summary>What the run printed{{ data.run.exit ? ' - it ended with a failure' : '' }}</summary>
            <pre class="lab-log">{{ data.run.lines.slice(-30).join('\n') }}</pre>
          </details>
          <p v-if="!data.labs.length" class="muted">Nothing yet.</p>
          <template v-if="current">
            <FormField label="Lab">
              <select :value="current.name" @change="shown = ($event.target as HTMLSelectElement).value">
                <option v-for="lab in data.labs" :key="lab.name" :value="lab.name">{{ lab.name }} - {{ lab.input.place.slice(0, 40) }}</option>
              </select>
            </FormField>
            <div class="lab-grid">
              <figure v-for="result in current.results" :key="`${result.workflow}${result.server}`">
                <figcaption>
                  <b>{{ result.workflow }}</b
                  ><span class="muted">{{ [result.server, result.size, result.took ? `${Math.round(result.took)} s` : ''].filter(Boolean).join(' · ') }}</span>
                </figcaption>
                <video v-if="result.file" controls loop preload="metadata" :src="media(current, result.file)" />
                <p v-else :class="result.error ? 'lab-error' : 'muted'">{{ result.error ?? 'not rendered' }}</p>
              </figure>
            </div>
            <p class="muted">
              Seed {{ current.seed }}. The sheet: <code>labs/{{ current.name }}/compare.html</code>
            </p>
            <details>
              <summary>The prompt</summary>
              <pre class="lab-log">{{ current.prompt }}</pre>
            </details>
            <fieldset>
              <legend>Use in a project</legend>
              <div class="u-row">
                <FormField label="Music video">
                  <select v-model="use.project">
                    <option value="" disabled>choose</option>
                    <option v-for="id in data.projects" :key="id" :value="id">{{ id }}</option>
                  </select>
                </FormField>
                <FormField label="Shot"><input v-model="use.shot" type="text" placeholder="beat-03:shot2" /></FormField>
                <button type="button" class="btn" :disabled="!use.project || !use.shot.trim()" @click="useIn(current)">Add as an instruction</button>
              </div>
              <p v-for="line in said" :key="line" class="muted">{{ line }}</p>
            </fieldset>
          </template>
        </div>
      </template>
    </SplitLayout>
  </div>
</template>

<style scoped>
.lab-form,
.lab-results {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.lab-drop {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
  border: 1px dashed var(--line);
  border-radius: var(--radius-m);
  padding: var(--space-2) var(--space-3);
}
.lab-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--space-3);
}
.lab-grid figure {
  margin: 0;
  min-width: 0;
}
.lab-grid figcaption {
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
}
.lab-grid video {
  width: 100%;
  background: #000;
  border-radius: var(--radius-s);
}
.lab-log {
  max-height: 260px;
  overflow: auto;
  white-space: pre-wrap;
  font-size: var(--text-xs);
}
.lab-error {
  color: var(--danger);
  overflow-wrap: anywhere;
}
</style>
