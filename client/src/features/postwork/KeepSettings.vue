<script setup lang="ts">
import FormField from '../../components/FormField.vue'
/** Whether the options of a post-work step are kept for every project as well (the settings file) - this project's config.json keeps them always. */
defineProps<{draft: {saveDefault: boolean}}>()
</script>

<template>
  <div>
    <FormField label="Also keep them for every project (the settings file) - this project keeps them always" check
      ><input v-model="draft.saveDefault" type="checkbox"
    /></FormField>
  </div>
</template>
