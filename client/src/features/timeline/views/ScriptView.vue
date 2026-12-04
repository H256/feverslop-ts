<script setup lang="ts">
import {computed, reactive, ref} from 'vue'
import {CLIP_FILTERS, type ClipFilter, filterClips, isPinned} from '../../../../../shared/clip-views'
import type {DirectionSize} from '../../../../../shared/direction'
import type {EditorClip} from '../../../../../shared/workspace'
import {useToasts} from '../../../services/toasts'
import {clock, plural, withNames} from '../../../lib/format'
import {useProject} from '../../project/session'
import {useTimeline} from '../context'
import {useShotChange} from './useShotChange'

/**
 * The plan as a script (#1275): every shot as text, searched and filtered. Ctrl or Shift on a clip marks several; their panel sets
 * the shot size and camera, pins their renders or plans them again. "Plan the unpinned again" plans every beat without a pinned clip.
 */
const {project, fresh, playback, clickClip, marked, actions} = useTimeline()
const {api, reload} = useProject()
const toasts = useToasts()
const search = ref('')
const filters = reactive(new Set<ClipFilter>())
const LABELS: Record<ClipFilter, string> = {'not-rendered': 'Not rendered', 'with-lines': 'With lines', pinned: 'Pinned', flagged: 'Flagged'}
const toggle = (filter: ClipFilter) => (filters.has(filter) ? filters.delete(filter) : filters.add(filter))
const shown = computed(() => filterClips(project.value.clips, fresh.value, filters, search.value))

const selected = computed(() => project.value.clips.filter(c => marked.has(c.id)))
const shotsOf = (clips: EditorClip[]) => clips.flatMap(c => c.shots.flatMap(s => (s.directionId ? [s.directionId] : [])))
const {change, pending, busy} = useShotChange()
const size = ref<DirectionSize | ''>('')
const camera = ref('')
const applySize = () => {
  if (size.value) void change(shotsOf(selected.value), {size: size.value})
}
const applyCamera = () => {
  if (camera.value.trim()) void change(shotsOf(selected.value), {camera: camera.value.trim()})
}
const pinnedAll = computed(() => selected.value.filter(c => c.video).every(c => isPinned(c, fresh.value, c.id)))
const pin = toasts.guard(async () => {
  const to = !pinnedAll.value
  for (const clip of selected.value.filter(c => c.video)) await api.pinClip(clip.id, to)
  await reload()
})
const beatsOf = (clips: EditorClip[]) => (project.value.beats ?? []).filter(b => b.clips.some(id => clips.some(c => c.id === id)))
const unpinned = computed(() =>
  (project.value.beats ?? []).filter(b => !b.clips.some(id => project.value.clips.some(c => c.id === id && isPinned(c, fresh.value, c.id)))),
)
const SIZES: DirectionSize[] = ['wide', 'medium', 'close', 'extreme']
</script>

<template>
  <div class="sv">
    <div class="sv-bar">
      <input v-model="search" type="search" placeholder="Search the script" aria-label="Search the script" />
      <button v-for="filter in CLIP_FILTERS" :key="filter" class="btn mini" :aria-pressed="filters.has(filter)" @click="toggle(filter)">
        {{ LABELS[filter] }}
      </button>
      <span class="muted" role="status">{{ shown.length }} of {{ project.clips.length }} clips</span>
      <button
        v-if="project.kind === 'music'"
        class="btn mini"
        :disabled="busy || !unpinned.length"
        :title="`Plans the shots of ${plural(unpinned.length, 'beat')} without a pinned clip again`"
        @click="actions.replanBeats(unpinned.map(b => b.id))"
      >
        Plan the unpinned again
      </button>
    </div>
    <div v-if="selected.length" class="sv-panel" role="group" :aria-label="`${selected.length} clips marked`">
      <strong>{{ plural(selected.length, 'clip') }} marked, {{ plural(shotsOf(selected).length, 'shot') }}</strong>
      <label
        >Shot size
        <select v-model="size" :disabled="pending || busy" @change="applySize">
          <option value="">choose</option>
          <option v-for="s in SIZES" :key="s" :value="s">{{ s }}</option>
        </select>
      </label>
      <label>Camera <input v-model="camera" type="text" placeholder="the camera holds still" @keydown.enter="applyCamera" /></label>
      <button class="btn mini" :disabled="pending || busy || !camera.trim()" @click="applyCamera">Set the camera</button>
      <button class="btn mini" :disabled="!selected.some(c => c.video)" @click="pin">{{ pinnedAll ? 'Unpin' : 'Pin' }}</button>
      <button
        v-if="project.kind === 'music'"
        class="btn mini"
        :disabled="busy || !beatsOf(selected).length"
        @click="actions.replanBeats(beatsOf(selected).map(b => b.id))"
      >
        Plan again
      </button>
      <button class="btn mini" @click="marked.clear()">Clear</button>
    </div>
    <ul class="sv-list">
      <li v-for="clip in shown" :key="clip.id" :class="{marked: marked.has(clip.id), 'sv-now': playback.clip.value?.id === clip.id}">
        <button class="sv-head" :aria-pressed="marked.has(clip.id)" @click="clickClip($event, clip)">
          <strong>{{ clip.id }}</strong> {{ clock(clip.start) }} · {{ clip.group }}
          <span v-if="!clip.video" class="muted">not rendered</span>
          <span v-if="isPinned(clip, fresh, clip.id)" class="muted">pinned</span>
          <span v-if="clip.marks.length" class="muted" :title="clip.marks.map(m => m.text).join('\n')">flagged</span>
        </button>
        <p v-for="(shot, n) in clip.shots" :key="n" class="sv-shot">
          <span class="muted">{{ shot.label }} {{ shot.framing }} · {{ shot.camera }}</span
          ><br />
          {{ shot.action ? withNames(shot.action) : '' }}
          <span v-for="person in shot.people" :key="person.name" class="sv-person"
            ><b>{{ person.name }}:</b> {{ withNames(person.text) }}</span
          >
        </p>
        <p v-for="line in clip.lines" :key="`${line.at}-${line.text}`" class="sv-line">
          <em>{{ line.who }}:</em> {{ line.text }}
        </p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.sv {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) 0;
}
.sv-bar,
.sv-panel {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
}
.sv-bar [aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.sv-panel {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface);
  border: 1px solid var(--accent);
  border-radius: var(--radius-m);
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-s);
}
.sv-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-2);
}
.sv-list li {
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  padding: var(--space-2) var(--space-3);
}
.sv-list li.marked {
  background: var(--accent-soft);
}
.sv-list li.sv-now {
  border-color: var(--accent);
}
.sv-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  background: none;
  border: 0;
  padding: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.sv-shot,
.sv-line {
  margin: var(--space-1) 0 0;
  font-size: var(--text-s);
}
.sv-person {
  display: block;
  color: var(--muted);
}
</style>
