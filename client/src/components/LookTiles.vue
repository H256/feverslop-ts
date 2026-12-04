<script setup lang="ts">
import {computed} from 'vue'
import type {LookTile} from '../../../shared/workspace'

/**
 * The looks as tiles in their groups (#1277), one chosen or none. A look that was not seen to hold on the clip workflow says so.
 * A preview picture is shown where one was made (bun run looks preview).
 */
const look = defineModel<string>({required: true})
const props = defineProps<{looks: LookTile[]; workflow: string}>()
const GROUPS = [
  ['live', 'Live action'],
  ['animation', 'Animation'],
  ['drawn', 'Drawn'],
  ['retro', 'Retro'],
  ['genre', 'Genre'],
  ['mine', 'Mine'],
] as const
const groups = computed(() => GROUPS.map(([id, name]) => ({id, name, looks: props.looks.filter(l => l.group === id)})).filter(g => g.looks.length))
</script>

<template>
  <div class="lt" role="radiogroup" aria-label="Look">
    <button type="button" role="radio" class="lt-tile lt-none" :aria-checked="!look" @click="look = ''">No look - the style text alone</button>
    <section v-for="group in groups" :key="group.id" class="lt-group" :aria-label="group.name">
      <h4>{{ group.name }}</h4>
      <div class="lt-grid">
        <button
          v-for="item in group.looks"
          :key="item.id"
          type="button"
          role="radio"
          class="lt-tile"
          :aria-checked="look === item.id"
          :title="item.style"
          @click="look = item.id"
        >
          <img v-if="item.preview" :src="item.preview" alt="" />
          <span v-else class="lt-blank" aria-hidden="true">no preview yet</span>
          <span>{{ item.name }}</span>
          <small v-if="!item.testedOn.includes(workflow)" class="lt-untested">not tested on this workflow</small>
        </button>
      </div>
    </section>
    <p class="muted lt-note">Preview pictures are made on your servers: <code>bun run looks preview</code>.</p>
  </div>
</template>

<style scoped>
.lt {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
}
.lt-group h4 {
  margin: 0 0 var(--space-1);
  font-size: var(--text-s);
  color: var(--muted);
}
.lt-grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.lt-grid .lt-tile {
  width: 130px;
}
.lt-tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-half);
  padding: var(--space-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: var(--text-s);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}
.lt-tile[aria-checked='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.lt-tile:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.lt-none {
  flex-basis: 100%;
  max-width: max-content;
  padding: var(--space-1) var(--space-3);
}
.lt-tile img,
.lt-blank {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: var(--radius-s);
}
.lt-blank {
  display: grid;
  place-items: center;
  background: var(--raised);
  color: var(--muted);
  font-size: var(--text-xs);
}
.lt-untested {
  color: var(--stale);
  font-size: var(--text-xs);
}
.lt-note {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--text-s);
}
</style>
