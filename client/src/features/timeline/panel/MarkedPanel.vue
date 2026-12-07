<script setup lang="ts">
import {computed, ref} from 'vue'
import {isPinned} from '../../../../../shared/clip-views'
import type {DirectionSize} from '../../../../../shared/direction'
import {useResource} from '../../../composables/useResource'
import {plural} from '../../../lib/format'
import {useToasts} from '../../../services/toasts'
import {useProject} from '../../project/session'
import {stateOf} from '../clips'
import {useTimeline} from '../context'
import {useShotChange} from '../views/useShotChange'

/**
 * Several clips marked (#1278): what they share, and what can be done with all of them - shot size and camera for their shots, who is
 * in them, planning their beats again, pinning, rendering.
 */
const {project, fresh, marked, markedClips, actions} = useTimeline()
const {api, reload} = useProject()
const toasts = useToasts()
const direction = useResource(signal => api.direction(signal))
const {change, pending, busy} = useShotChange()
const shots = computed(() => markedClips.value.flatMap(c => c.shots.flatMap(s => (s.directionId ? [s.directionId] : []))))
/** One word for what all the marked shots have, or how many have what. */
const shared = (field: 'size' | 'camera') => {
  const counts = new Map<string, number>()
  for (const shot of direction.data.value?.shots ?? []) {
    if (!shots.value.includes(shot.id)) continue
    const value = (shot.data as Partial<Record<typeof field, string>>)[field] || 'as planned'
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  if (counts.size === 1) return `all ${[...counts.keys()][0]}`
  return [...counts].map(([value, n]) => `${n} × ${value}`).join(', ') || '-'
}
const states = computed(() => {
  const counts = new Map<string, number>()
  for (const clip of markedClips.value) {
    const state = clip.video ? stateOf(clip, fresh.value) : 'not rendered'
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }
  return [...counts].map(([state, n]) => `${n} ${state}`).join(', ')
})
const SIZES: DirectionSize[] = ['wide', 'medium', 'close', 'extreme']
const size = ref<DirectionSize | ''>('')
const camera = ref('')
const apply = async (edit: {size?: DirectionSize; camera?: string}) => {
  await change(shots.value, edit)
  await direction.reload()
}
const rendered = computed(() => markedClips.value.filter(c => c.video))
const pinnedAll = computed(() => rendered.value.every(c => isPinned(c, fresh.value, c.id)))
const pin = toasts.guard(async () => {
  const to = !pinnedAll.value
  for (const clip of rendered.value) await api.pinClip(clip.id, to)
  await reload()
})
const beats = computed(() => (project.value.beats ?? []).filter(b => b.clips.some(id => marked.has(id))).map(b => b.id))
// whether the band plays on screen in the marked beats (#1414): written as a choice, the shots follow when the beats are planned again
const markedBeats = computed(() => (project.value.beats ?? []).filter(b => beats.value.includes(b.id)))
const bandBeats = computed(() => markedBeats.value.filter(b => b.performance !== false).length)
const setPerformance = toasts.guard(async (performance: boolean | null) => {
  for (const id of beats.value) await api.beatChoice(id, performance)
  await reload()
})
</script>

<template>
  <div class="marked" role="group" :aria-label="`${markedClips.length} clips marked`">
    <h2>{{ plural(markedClips.length, 'clip') }} marked</h2>
    <p class="muted">{{ markedClips.map(c => c.id).join(', ') }}</p>
    <p>{{ plural(shots.length, 'shot') }} · {{ states }}</p>
    <div class="section">
      <h3>Direction</h3>
      <p class="muted">Shot size: {{ shared('size') }}</p>
      <label
        >Set the shot size
        <select v-model="size" :disabled="pending || busy || !shots.length" @change="size && apply({size})">
          <option value="">choose</option>
          <option v-for="s in SIZES" :key="s" :value="s">{{ s }}</option>
        </select>
      </label>
      <p class="muted">Camera: {{ shared('camera') }}</p>
      <div class="btn-row">
        <input v-model="camera" type="text" placeholder="the camera holds still" aria-label="Camera of the marked shots" />
        <button class="btn mini" :disabled="pending || busy || !camera.trim() || !shots.length" @click="apply({camera: camera.trim()})">Set the camera</button>
      </div>
      <div class="btn-row">
        <button v-if="project.kind === 'music'" class="btn" :disabled="busy || !beats.length" @click="actions.bringPeople([...marked])">People…</button>
        <button class="btn" :disabled="busy || !beats.length" @click="actions.replanBeats(beats)">Plan again</button>
      </div>
      <template v-if="project.kind === 'music' && markedBeats.length">
        <p class="muted">
          Band on screen in {{ bandBeats }} of {{ plural(markedBeats.length, 'beat') }}. A change takes effect when the beats are planned again.
        </p>
        <div class="btn-row">
          <button class="btn mini" :disabled="busy" title="The band plays on screen in these beats" @click="setPerformance(true)">Band beats</button>
          <button class="btn mini" :disabled="busy" title="The story goes on in these beats, nobody plays on screen" @click="setPerformance(false)">
            Story beats
          </button>
          <button
            v-if="markedBeats.some(b => b.chosen)"
            class="btn mini"
            :disabled="busy"
            title="The story planner decides again"
            @click="setPerformance(null)"
          >
            As planned
          </button>
        </div>
      </template>
    </div>
    <div class="section">
      <h3>Render</h3>
      <div class="btn-row">
        <button class="btn primary" @click="actions.renderMarked()">Render marked</button>
        <button class="btn" @click="actions.preview(markedClips, plural(markedClips.length, 'clip'))">Preview marked</button>
        <button class="btn" :disabled="!rendered.length" @click="pin">{{ pinnedAll && rendered.length ? 'Unpin' : 'Pin' }}</button>
      </div>
    </div>
    <div class="section btn-row">
      <button class="btn" @click="marked.clear()">Clear the marks</button>
    </div>
  </div>
</template>

<style scoped>
.marked h2 {
  margin: 0 0 var(--space-1);
  font-size: var(--text-l);
}
.marked label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.marked input {
  flex: 1;
  min-width: 0;
}
</style>
