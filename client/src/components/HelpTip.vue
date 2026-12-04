<script setup lang="ts">
import {computed, ref, useId} from 'vue'
import {inlineOf} from '../lib/guide'
import {helpText} from '../services/help'

/**
 * The "?" at a field (#1273): a button that opens its explanation in the flow of the page below it, so that it covers nothing. Escape
 * or the button again closes it. The text is the one of docs/workspace-help.md.
 */
const props = defineProps<{id: string}>()
const open = ref(false)
const note = useId()
const runs = computed(() => inlineOf(helpText(props.id)))
const name = computed(() => props.id.split('/')[1])
const button = ref<HTMLButtonElement>()
const close = () => {
  open.value = false
  button.value?.focus()
}
</script>

<template>
  <button
    ref="button"
    type="button"
    class="helptip"
    :aria-label="`Help: ${name}`"
    :aria-expanded="open"
    :aria-controls="note"
    @click.stop.prevent="open = !open"
    @keydown.esc.stop.prevent="close"
  >
    ?
  </button>
  <span v-show="open" :id="note" class="helpnote" role="note" tabindex="-1" @keydown.esc.stop.prevent="close">
    <template v-for="(run, n) in runs" :key="n"
      ><b v-if="run.strong">{{ run.text }}</b
      ><code v-else-if="run.code">{{ run.text }}</code
      ><template v-else>{{ run.text }}</template></template
    >
  </span>
</template>
