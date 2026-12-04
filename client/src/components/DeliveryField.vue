<script setup lang="ts">
import {computed} from 'vue'
import FormField from './FormField.vue'

/** How a video tells its story (#1277): a delivery, its rules applied to the planned shots by code. `auto`: the planner proposes. */
const delivery = defineModel<string>({required: true})
const props = defineProps<{deliveries: {id: string; name: string; about: string}[]}>()
const about = computed(() =>
  delivery.value === 'auto'
    ? 'The planner proposes one from the story and says why; you can change it.'
    : (props.deliveries.find(d => d.id === delivery.value)?.about ?? 'The shots as the planner writes them.'),
)
</script>

<template>
  <FormField label="Delivery" :note="about">
    <select v-model="delivery">
      <option value="">None</option>
      <option value="auto">Chosen by the planner</option>
      <option v-for="d in deliveries" :key="d.id" :value="d.id">{{ d.name }}</option>
    </select>
  </FormField>
</template>
