<script setup lang="ts">
import HelpTip from './HelpTip.vue'

/**
 * A labelled field (#915): the label above, the control in the slot, a note under it when there is one. `check`: a checkbox and
 * its words in one row, the box first. `help`: a "?" beside it with the text of docs/workspace-help.md (#1273) - beside the label
 * element, not in it, so that a click on the label stays the field's. One look for every form - no page writes its own label.
 */
withDefaults(defineProps<{label: string; note?: string; check?: boolean; help?: string}>(), {note: undefined, check: false, help: undefined})
</script>

<template>
  <div v-if="help" class="field-help">
    <label v-if="check" class="field field-check"
      ><slot /><span>{{ label }}</span></label
    >
    <label v-else class="field"
      ><span>{{ label }}</span
      ><slot /><small v-if="note" class="field-note">{{ note }}</small></label
    >
    <HelpTip :id="help" />
  </div>
  <template v-else>
    <label v-if="check" class="field field-check"
      ><slot /><span>{{ label }}</span></label
    >
    <label v-else class="field"
      ><span>{{ label }}</span
      ><slot /><small v-if="note" class="field-note">{{ note }}</small></label
    >
  </template>
</template>
