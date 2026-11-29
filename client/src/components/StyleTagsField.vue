<script setup lang="ts">
import {computed} from 'vue'
import {STYLE_TAGS, styleLine} from '../../../shared/style-tags'
import FormField from './FormField.vue'

/**
 * The visual style of a new project or film (#1225): tags to toggle and the text they write into - one line, comma-joined,
 * the same as `bun run init --style`. The text is the only state, so typed words and toggled tags never disagree.
 */
const style = defineModel<string>({required: true})

const words = computed(() => style.value.split(',').map(word => word.trim().toLowerCase()))
const on = (tag: string) => words.value.includes(tag.toLowerCase())

function toggle(tag: string) {
  const kept = style.value.split(',').filter(word => word.trim().toLowerCase() !== tag.toLowerCase())
  style.value = on(tag) ? styleLine([], kept.join(',')) : styleLine([], `${style.value},${tag}`)
}
</script>

<template>
  <div class="stf">
    <FormField
      label="Visual style"
      note="Tags and your own words, comma-separated. Empty: the look is chosen from the story, live action unless it asks for more."
    >
      <textarea v-model="style" rows="2" placeholder="noir, cyberpunk, rain-soaked 35mm" />
    </FormField>
    <!-- outside the field's <label>: a button inside it would be clicked by every click on the label -->
    <div class="stf-tags" role="group" aria-label="Style tags">
      <button v-for="tag in STYLE_TAGS" :key="tag" type="button" class="stf-tag" :aria-pressed="on(tag)" @click="toggle(tag)">{{ tag }}</button>
    </div>
  </div>
</template>

<style scoped>
.stf {
  display: grid;
  gap: var(--space-2);
}
.stf-tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}
.stf-tag {
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--muted);
  font: inherit;
  font-size: var(--text-s);
  cursor: pointer;
}
.stf-tag:hover {
  background: var(--hover);
  color: var(--text);
}
.stf-tag[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.stf-tag:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
