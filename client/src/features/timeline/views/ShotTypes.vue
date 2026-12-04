<script setup lang="ts">
import {computed} from 'vue'
import {SHOT_TYPES, shotRows} from '../../../../../shared/clip-views'
import {clock} from '../../../lib/format'
import {useTimeline} from '../context'
import {useShotChange} from './useShotChange'

/** Every shot on the song's bars with its type (#1275), switched with one click: a direct edit by code, as in Direction. */
const {project, playback} = useTimeline()
const rows = computed(() => shotRows(project.value.clips))
const {change, pending, busy} = useShotChange()
const NAMES = {singing: 'Singing', playing: 'Playing', insert: 'Insert'} as const
</script>

<template>
  <div class="st">
    <p v-if="project.kind === 'film'" class="muted">A film has no shot types.</p>
    <table v-else>
      <thead>
        <tr>
          <th>Time</th>
          <th>Section</th>
          <th>Length</th>
          <th>Sung words</th>
          <th>Type</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="`${row.clip}-${row.start}`" :class="{'st-now': playback.clip.value?.id === row.clip}">
          <td>
            <button class="btn mini" :title="`${row.id ?? row.clip}${row.action ? ` · ${row.action}` : ''}`" @click="playback.seek(row.start)">
              {{ clock(row.start) }}
            </button>
          </td>
          <td>{{ row.section }}</td>
          <td>{{ row.seconds.toFixed(1) }} s</td>
          <td class="st-words">{{ row.words }}</td>
          <td class="st-type">
            <div v-if="row.id" class="seg" role="group" :aria-label="`Type of ${row.id}`">
              <button
                v-for="type in SHOT_TYPES"
                :key="type"
                :class="{on: row.type === type}"
                :aria-pressed="row.type === type"
                :disabled="pending || busy"
                @click="row.type !== type && change([row.id!], {type})"
              >
                {{ NAMES[type] }}
              </button>
            </div>
            <span v-else class="muted">not planned</span>
            <span v-if="row.type === 'acting'" class="muted"> acting</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.st {
  overflow: auto;
  padding: var(--space-2) 0;
}
.st table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-s);
}
.st th,
.st td {
  text-align: left;
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}
.st th {
  color: var(--muted);
  font-weight: 600;
}
.st tr.st-now {
  background: var(--accent-soft);
}
.st-type {
  white-space: nowrap;
}
.st-type .seg {
  display: inline-flex;
}
.st-words {
  width: 45%;
  overflow-wrap: anywhere;
}
</style>
