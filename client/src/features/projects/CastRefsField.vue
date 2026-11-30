<script setup lang="ts">
import {ref} from 'vue'
import {workspace} from '../../api/workspace'
import {errorText} from '../../lib/format'
import FormField from '../../components/FormField.vue'
import type {LibraryEntry} from '../../../../shared/workspace'
import {type CastRefDraft, newCastRef} from './castRefs'

/**
 * People and places set before the story (#1252): one of the library, or a picture of your own - the story is told around them,
 * a picture that is not in the look is drawn again in it. `--character` / `--location` of init and film:init.
 */
const props = defineProps<{cast: CastRefDraft[]; assets: LibraryEntry[]}>()

const sending = ref(-1)
const sendError = ref('')
const fileInput = ref<HTMLInputElement>()
let target = -1
const choose = (index: number) => {
  target = index
  fileInput.value?.click()
}
const chosen = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const entry = props.cast[target]
  if (!file || !entry) return
  sending.value = target
  sendError.value = ''
  try {
    const form = new FormData()
    form.set('picture', file)
    const sent = await workspace.uploadCastPicture(form)
    entry.picture = {file: sent.file, name: sent.name || file.name}
  } catch (cause) {
    sendError.value = errorText(cause)
  } finally {
    sending.value = -1
  }
}
const ofKind = (kind: CastRefDraft['kind']) => props.assets.filter(asset => asset.kind === kind)
const add = (kind: CastRefDraft['kind']) => props.cast.push(newCastRef(kind))
const remove = (index: number) => props.cast.splice(index, 1)
// the library's name for an empty one: picking "Mara (red coat)" names the person Mara
const picked = (entry: CastRefDraft) => {
  if (!entry.name.trim()) entry.name = props.assets.find(asset => asset.kind === entry.kind && asset.id === entry.library)?.name ?? ''
}
</script>

<template>
  <fieldset class="cr-field">
    <legend>People and places set before the story (optional)</legend>
    <p class="muted cr-note">
      The story is told around them, by these names. A picture of your own that is not in the look is drawn again in it; with no description,
      the vision model writes one on the first run.
    </p>
    <div v-for="(entry, index) in cast" :key="index" class="cr-row">
      <div class="cr-line">
        <select v-model="entry.kind" aria-label="Person or place">
          <option value="character">Person</option>
          <option value="location">Place</option>
        </select>
        <input v-model="entry.name" type="text" :placeholder="entry.kind === 'character' ? 'Mara' : 'The harbour'" aria-label="Name" />
        <select v-model="entry.from" aria-label="From">
          <option value="library">From the library</option>
          <option value="picture">A picture of mine</option>
        </select>
        <button type="button" class="btn mini" @click="remove(index)">Remove</button>
      </div>
      <FormField v-if="entry.from === 'library'" label="Of the library">
        <select v-model="entry.library" @change="picked(entry)">
          <option value="" disabled>{{ ofKind(entry.kind).length ? 'Choose…' : `no ${entry.kind}s in the library` }}</option>
          <option v-for="asset in ofKind(entry.kind)" :key="asset.id" :value="asset.id">{{ asset.name }} ({{ asset.id }})</option>
        </select>
      </FormField>
      <template v-else>
        <div class="cr-line">
          <button type="button" class="btn" :disabled="sending === index" @click="choose(index)">
            {{ sending === index ? 'Sending…' : entry.picture ? 'Another picture…' : 'Choose a picture…' }}
          </button>
          <span v-if="entry.picture" class="muted">{{ entry.picture.name }} · sent</span>
        </div>
        <FormField label="Description (empty: written from the picture)"><textarea v-model="entry.description" rows="2" /></FormField>
      </template>
    </div>
    <div class="cr-line">
      <button type="button" class="btn mini" @click="add('character')">Add a person</button>
      <button type="button" class="btn mini" @click="add('location')">Add a place</button>
    </div>
    <input ref="fileInput" class="cr-file" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" aria-label="Choose the picture" @change="chosen" />
    <p v-if="sendError" class="cr-error" role="alert">{{ sendError }}</p>
  </fieldset>
</template>

<style scoped>
.cr-field {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
}
.cr-note {
  margin: 0;
  font-size: var(--text-s);
}
.cr-row {
  display: grid;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--line);
}
.cr-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.cr-line input {
  flex: 1;
  min-width: 8em;
}
.cr-file {
  display: none;
}
.cr-error {
  color: var(--bad, #c33);
  margin: 0;
}
</style>
