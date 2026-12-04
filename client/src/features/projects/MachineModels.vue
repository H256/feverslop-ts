<script setup lang="ts">
import {computed, ref, shallowRef} from 'vue'
import type {ModelAction, ModelRun, ModelServer} from '../../../../shared/workspace'
import {workspace} from '../../api/workspace'
import AppIcon from '../../components/AppIcon.vue'
import CalloutBox from '../../components/CalloutBox.vue'
import StateTag from '../../components/StateTag.vue'
import {usePolling} from '../../composables/usePolling'
import {useResource} from '../../composables/useResource'
import {errorText} from '../../lib/format'
import {gigabytes, serverModels} from './models'

/**
 * The model files of the workflows on each render server (#1270): a dot per workflow, the size of each file, and the download -
 * `bun run models`, nothing the page does itself. Asking the servers takes a moment, so it is read when asked for.
 */
const open = ref(false)
const all = ref(false)
const failed = shallowRef('')
const run = shallowRef<ModelRun>()
const {data, error, loading, reload} = useResource(
  async signal => {
    const found = await workspace.models(all.value, signal)
    run.value = found.run
    return found
  },
  {immediate: false},
)
const servers = computed(() => (data.value?.servers ?? []).map(server => ({server, ...serverModels(server)})))
const show = () => {
  open.value = true
  void reload()
}
// a running download: its lines every few seconds, the catalog again once it ended
usePolling(
  async () => {
    if (!open.value || !run.value?.running) return
    const found = await workspace.models(all.value)
    data.value = found
    run.value = found.run
  },
  3000,
  {onFocus: false},
)
const act = async (action: ModelAction) => {
  failed.value = ''
  try {
    run.value = await workspace.changeModels(action)
    if (action.type !== 'pull') await reload()
  } catch (e) {
    failed.value = errorText(e)
  }
}
const asked = ref('')
const remove = (server: string, path: string) => {
  // asked a second time: the file goes to the server's trash folder
  if (asked.value !== `${server}/${path}`) return void (asked.value = `${server}/${path}`)
  asked.value = ''
  void act({type: 'remove', server, path})
}
const writable = (server: ModelServer) => server.way !== 'comfy'
const resumes = (files: {state: string}[]) => files.some(file => file.state === 'partial')
const last = computed(() => run.value?.lines.at(-1) ?? '')
</script>

<template>
  <section class="mm" aria-label="Model files">
    <h3>Model files</h3>
    <button v-if="!open" type="button" class="btn" @click="show">Check the model files</button>
    <template v-else>
      <label class="mm-all"><input v-model="all" type="checkbox" @change="reload()" /> every workflow, not only the defaults</label>
      <p v-if="loading && !data" class="muted">Asking the render servers…</p>
      <CalloutBox v-if="error" kind="warn">{{ error }} <button type="button" class="btn mini" @click="reload()">Try again</button></CalloutBox>
      <p v-if="data && !data.servers.length" class="muted">No ComfyUI server is set up.</p>
      <div v-for="{server, files, onDisk, toFetch} in servers" :key="server.name" class="mm-server">
        <div class="mm-head">
          <b>{{ server.name }}</b>
          <span class="muted">{{ onDisk ? `${gigabytes(onDisk)} on disk for these` : '' }}</span>
          <button
            v-if="writable(server) && toFetch && !run?.running"
            type="button"
            class="btn"
            @click="act({type: 'pull', server: server.name, workflows: data?.workflows})"
          >
            <AppIcon name="save" />{{ resumes(files) ? 'Resume' : 'Download' }} {{ gigabytes(toFetch) }}
          </button>
          <button v-if="run?.running && run.server === server.name" type="button" class="btn" @click="act({type: 'stop', server: server.name})">Stop</button>
        </div>
        <CalloutBox v-if="server.error" kind="warn">{{ server.error }}</CalloutBox>
        <p v-if="!server.error && server.way === 'comfy'" class="muted mm-note">
          Only ComfyUI's list can be read here: sizes are unknown and nothing can be downloaded to it. Set its models folder or its companion:
          <code>bun run setup render --set={{ server.name }} --models-dir=…</code>
        </p>
        <ul class="mm-workflows">
          <li v-for="workflow in server.workflows" :key="workflow.name">
            <span :class="['mm-dot', workflow.ready ? 'mm-ok' : 'mm-open']" aria-hidden="true" />
            {{ workflow.name }} <span class="muted">{{ workflow.ready ? 'ready' : 'something is missing' }}</span>
            <span v-for="node in workflow.nodes" :key="node.node" class="mm-node">node {{ node.node }}{{ node.pack ? ` (${node.pack})` : '' }}</span>
            <span v-if="workflow.note" class="muted mm-note">{{ workflow.note }}</span>
          </li>
        </ul>
        <details v-if="files.length">
          <summary>{{ files.length }} files</summary>
          <ul class="mm-files">
            <li v-for="file in files" :key="file.path">
              <StateTag :state="file.state === 'present' && !file.problem ? 'ok' : file.state === 'missing' ? 'bad' : 'stale'">{{ file.problem ? 'not usable' : file.state }}</StateTag>
              <span class="mm-path"><code>{{ file.path }}</code><span class="muted"> {{ file.role }} · {{ gigabytes(file.bytes ?? file.size) }}</span></span>
              <a v-if="file.source" :href="file.source" target="_blank" rel="noreferrer">source</a>
              <button
                v-if="writable(server) && (file.state === 'present' || file.state === 'wrong size' || file.state === 'partial') && !run?.running"
                type="button"
                class="btn mini"
                @click="remove(server.name, file.path)"
              >
                <AppIcon name="remove" />{{ asked === `${server.name}/${file.path}` ? 'Really remove (to the trash folder)' : 'Remove' }}
              </button>
              <span v-if="file.problem" class="mm-node">{{ file.problem }}</span>
            </li>
          </ul>
        </details>
      </div>
      <template v-if="run && (run.running || run.exit !== undefined)">
        <p class="muted mm-note" role="status">{{ run.running ? `Downloading to ${run.server}: ${last}` : run.exit === 0 ? 'The download ended: everything is there.' : `The download ended with something open: ${last}` }}</p>
        <details>
          <summary>What it printed</summary>
          <pre class="mm-log">{{ run.lines.join('\n') }}</pre>
        </details>
      </template>
      <CalloutBox v-if="failed" kind="warn">{{ failed }}</CalloutBox>
      <p class="muted mm-note">The same as <code>bun run models</code> and <code>bun run models pull</code>.</p>
    </template>
  </section>
</template>

<style scoped>
.mm {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-4);
  min-width: 0;
}
.mm h3 {
  margin: 0;
}
.mm-server {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
}
.mm-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
}
.mm-workflows,
.mm-files {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-1);
}
.mm-files li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: baseline;
}
.mm-path {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mm-dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: var(--radius-round);
  margin-right: var(--space-1);
}
.mm-ok {
  background: var(--ok);
}
.mm-open {
  background: var(--stale);
}
.mm-node {
  display: block;
  color: var(--stale);
  font-size: var(--text-s);
  overflow-wrap: anywhere;
}
.mm-note {
  margin: 0;
  font-size: var(--text-s);
  overflow-wrap: anywhere;
}
.mm-log {
  max-height: 200px;
  overflow: auto;
  font-size: var(--text-xs);
}
</style>
