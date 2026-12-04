<script setup lang="ts">
import {ROUTE_NAMES, type Route, type StageView, timeSaid} from '../../../shared/route'

/**
 * The route to the finished video (#1271), one bar for the start page's cards, the top of a project's pages and the run bar: each
 * stage done, now or next, how much of it is there and the time left. What can be done with it is the caller's, in the slot.
 */
defineProps<{route: Route; compact?: boolean}>()
const MARK = {done: '✓', now: '▸', next: '·', skipped: '–'} as const
const STATE = {done: 'done', now: 'now', next: 'next', skipped: 'skipped'} as const
const detail = (stage: StageView) =>
  [
    stage.state !== 'done' && stage.total > 1 ? `${stage.done}/${stage.total}` : '',
    stage.state === 'now' || stage.state === 'next' ? (stage.seconds === undefined ? '' : timeSaid(stage.seconds)) : '',
  ]
    .filter(Boolean)
    .join(' · ')
const title = (route: Route, stage: StageView) =>
  [
    `${ROUTE_NAMES[stage.stage]}: ${STATE[stage.state]}`,
    detail(stage),
    stage.uses,
    route.options.stopAt.includes(stage.stage as never) && !route.options.auto ? 'stops after it' : '',
  ]
    .filter(Boolean)
    .join(' · ')
</script>

<template>
  <div :class="['sb', {'sb-compact': compact}]">
    <ol class="sb-stages" aria-label="Stages to the finished video">
      <li
        v-for="stage in route.stages"
        :key="stage.stage"
        :class="`sb-${stage.state}`"
        :title="title(route, stage)"
        :aria-current="stage.state === 'now' ? 'step' : undefined"
      >
        <span class="sb-mark" aria-hidden="true">{{ MARK[stage.state] }}</span>
        <span class="sb-name">{{ ROUTE_NAMES[stage.stage] }}</span>
        <span class="sb-state">{{ STATE[stage.state] }}</span>
        <span v-if="!compact && detail(stage)" class="sb-detail">{{ detail(stage) }}</span>
        <span
          v-if="!route.options.auto && route.options.stopAt.includes(stage.stage as never) && stage.state !== 'done'"
          class="sb-flag"
          title="Stops after this stage"
          >⚑</span
        >
      </li>
    </ol>
    <slot />
  </div>
</template>

<style scoped>
.sb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.sb-stages {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  list-style: none;
  margin: 0;
  padding: 0;
}
.sb-stages li {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1);
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  font-size: var(--text-s);
  color: var(--muted);
}
.sb-stages li.sb-done {
  color: var(--ok);
}
.sb-stages li.sb-now {
  color: var(--text);
  border-color: var(--accent);
  background: var(--accent-soft);
}
.sb-stages li.sb-skipped .sb-name {
  text-decoration: line-through;
}
.sb-detail {
  font-size: var(--text-xs);
}
/* said to who does not see the mark */
.sb-state {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.sb-compact .sb-stages li {
  padding: 0 5px;
  font-size: var(--text-xs);
}
.sb-compact .sb-name {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
