<script setup lang="ts">
import {computed} from 'vue'
import {inlineOf} from '../lib/guide'
import {helpText} from '../services/help'

/** The line under a main button (#1273): what it will do and what it costs, as docs/workspace-help.md says it. */
const props = defineProps<{id: string}>()
const runs = computed(() => inlineOf(helpText(props.id)))
</script>

<template>
  <p class="helpline">
    <template v-for="(run, n) in runs" :key="n"
      ><b v-if="run.strong">{{ run.text }}</b
      ><code v-else-if="run.code">{{ run.text }}</code
      ><template v-else>{{ run.text }}</template></template
    >
  </p>
</template>
