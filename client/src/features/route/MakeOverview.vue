<script setup lang="ts">
import {ROUTE_NAMES, type Route, SKIPPABLE, type Skippable, type Stop, timeSaid, totalSeconds, unknownStages} from '../../../../shared/route'
import FormField from '../../components/FormField.vue'
import type {MakeDraft} from './makeDraft'

/** Before the run (#1271): what each stage takes and runs on, which ones stop to be looked at, which are left out, and the mode. */
const props = defineProps<{route: Route; draft: MakeDraft}>()
const flag = (stop: Stop) => {
  const at = props.draft.stopAt.indexOf(stop)
  at < 0 ? props.draft.stopAt.push(stop) : props.draft.stopAt.splice(at, 1)
}
const skip = (stage: Skippable) => {
  const at = props.draft.skip.indexOf(stage)
  at < 0 ? props.draft.skip.push(stage) : props.draft.skip.splice(at, 1)
}
const skippable = (stage: string): stage is Skippable => (SKIPPABLE as readonly string[]).includes(stage)
</script>

<template>
  <div class="mo">
    <table>
      <thead>
        <tr>
          <th>Stage</th>
          <th>Takes about</th>
          <th>Runs on</th>
          <th>Stop after</th>
          <th>Skip</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="stage in route.stages" :key="stage.stage">
          <th scope="row">{{ ROUTE_NAMES[stage.stage] }}</th>
          <td>{{ stage.state === 'done' ? 'done' : timeSaid(stage.seconds) }}</td>
          <td class="mo-uses">{{ stage.uses }}</td>
          <td>
            <input
              v-if="stage.stage !== 'finish'"
              type="checkbox"
              :aria-label="`Stop after ${ROUTE_NAMES[stage.stage]}`"
              :checked="draft.stopAt.includes(stage.stage as Stop)"
              :disabled="draft.auto"
              @change="flag(stage.stage as Stop)"
            />
          </td>
          <td>
            <input
              v-if="skippable(stage.stage)"
              type="checkbox"
              :aria-label="`Skip ${ROUTE_NAMES[stage.stage]}`"
              :checked="draft.skip.includes(stage.stage)"
              @change="skip(stage.stage as Skippable)"
            />
          </td>
        </tr>
      </tbody>
    </table>
    <p>
      <b>Left: about {{ timeSaid(totalSeconds(route.stages) || undefined) }}</b>
      <span v-if="unknownStages(route.stages).length" class="muted">
        - without
        {{
          unknownStages(route.stages)
            .map(s => ROUTE_NAMES[s])
            .join(', ')
        }}: nothing like it was measured here yet</span
      >
    </p>
    <FormField label="One trial clip before all of them: stop to look at it" check
      ><input type="checkbox" :checked="draft.stopAt.includes('trial')" :disabled="draft.auto" @change="flag('trial')"
    /></FormField>
    <fieldset>
      <legend>Mode</legend>
      <label><input v-model="draft.auto" type="radio" :value="false" /> Ask me - stop at the flags</label>
      <label><input v-model="draft.auto" type="radio" :value="true" /> Decide yourself - run through</label>
    </fieldset>
    <p class="muted">Render estimates come from measured jobs and were usually within a fifth; the planning estimates can be off by a factor of three.</p>
  </div>
</template>

<style scoped>
.mo {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
  overflow-x: auto;
}
.mo table {
  border-collapse: collapse;
  font-size: var(--text-s);
}
.mo th,
.mo td {
  text-align: left;
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.mo-uses {
  max-width: 220px;
  overflow-wrap: anywhere;
}
.mo fieldset label {
  display: block;
}
</style>
