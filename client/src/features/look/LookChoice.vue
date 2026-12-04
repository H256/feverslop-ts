<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import AppIcon from '../../components/AppIcon.vue'
import CalloutBox from '../../components/CalloutBox.vue'
import LookTiles from '../../components/LookTiles.vue'
import PanelCard from '../../components/PanelCard.vue'
import {useResource} from '../../composables/useResource'
import {errorText} from '../../lib/format'
import {useProject} from '../project/session'

/**
 * The look of a planned music video (#1277): another one writes the style and the look of the whole anew and keeps what is planned -
 * the pictures are then drawn again in it. "Save as my look" keeps this project's style under a name, for any project.
 */
const {project, api, start, busy} = useProject()
const {data, error, reload} = useResource(signal => api.looks(signal))
const chosen = ref('')
watch(
  () => data.value?.look,
  look => (chosen.value = look ?? ''),
  {immediate: true},
)
const changed = computed(() => !!data.value && chosen.value !== data.value.look)
const delivery = computed(() => {
  const found = data.value
  if (!found?.delivery) return ''
  const id = found.delivery === 'auto' ? found.chosen?.id : found.delivery
  const name = found.deliveries.find(d => d.id === id)?.name
  if (found.delivery === 'auto') return name ? `${name}, chosen by the planner: ${found.chosen?.reason}` : 'chosen by the planner on the next plan run'
  return name ?? found.delivery
})
// the run that changes the look ended: what it wrote is read again
watch(
  () => project.value,
  () => void reload(),
)
const name = ref('')
const said = ref('')
const saveAs = async () => {
  said.value = ''
  try {
    const saved = await api.saveLookAs(name.value)
    said.value = `Saved as "${saved.name}".`
    name.value = ''
    await reload()
  } catch (e) {
    said.value = errorText(e)
  }
}
</script>

<template>
  <PanelCard class="lk-whole" title="Look" note="How the picture looks. Another look keeps what is planned; the pictures are drawn again in it.">
    <CalloutBox v-if="error" kind="warn">{{ error }}</CalloutBox>
    <template v-if="data">
      <LookTiles v-model="chosen" :looks="data.looks" :workflow="data.workflow" />
      <p class="muted lc-line">Delivery: {{ delivery || 'none' }} - changed on the Settings page.</p>
    </template>
    <template #foot>
      <button class="btn" :disabled="!changed || busy" @click="start({type: 'choose-look', look: chosen})"><AppIcon name="save" />Change the look</button>
      <input v-model="name" type="text" aria-label="Name for this look" placeholder="a name for this look" />
      <button class="btn" :disabled="!name.trim()" @click="saveAs">Save as my look</button>
      <span v-if="said" class="muted" role="status">{{ said }}</span>
    </template>
  </PanelCard>
</template>

<style scoped>
.lc-line {
  margin: var(--space-2) 0 0;
  font-size: var(--text-s);
}
</style>
