<script setup lang="ts">
import {computed, reactive, ref} from 'vue'
import {CLIP_FILTERS, type ClipFilter, filterClips, isPinned} from '../../../../../shared/clip-views'
import {clock, plural, withNames} from '../../../lib/format'
import {useProject} from '../../project/session'
import {useTimeline} from '../context'

/**
 * The plan as a script (#1275): every shot as text, searched and filtered. Ctrl or Shift on a clip marks several; the shot panel
 * beside sets their shot size and camera, pins their renders or plans them again. "Plan the unpinned again" plans every beat without a pinned clip.
 */
const {project, fresh, playback, clickClip, marked, actions} = useTimeline()
const {busy} = useProject()
const search = ref('')
const filters = reactive(new Set<ClipFilter>())
const LABELS: Record<ClipFilter, string> = {'not-rendered': 'Not rendered', 'with-lines': 'With lines', pinned: 'Pinned', flagged: 'Flagged'}
const toggle = (filter: ClipFilter) => (filters.has(filter) ? filters.delete(filter) : filters.add(filter))
const shown = computed(() => filterClips(project.value.clips, fresh.value, filters, search.value))

const selected = computed(() => project.value.clips.filter(c => marked.has(c.id)))
const unpinned = computed(() =>
  (project.value.beats ?? []).filter(b => !b.clips.some(id => project.value.clips.some(c => c.id === id && isPinned(c, fresh.value, c.id)))),
)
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
    <p v-if="selected.length > 1" class="muted">{{ plural(selected.length, 'clip') }} marked: what can be done with them is in the panel beside.</p>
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
.sv-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
}
.sv-bar [aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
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
