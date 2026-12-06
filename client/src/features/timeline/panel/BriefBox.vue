<script setup lang="ts">
import HelpTip from '../../../components/HelpTip.vue'
import {computed, reactive, watch} from 'vue'
import {useUnsavedChanges} from '../../../composables/useUnsavedChanges'
import {withNames} from '../../../lib/format'
import type {ShotDirection} from '../../direction/useShotDirection'
import {useTimeline} from '../context'

/**
 * The brief of the shot (#1278): what happens in it, always in view. Improve, Another version and Rewrite ask the language model and
 * show before and after; your own words kept as they are pin them - both survive a new plan, as everything of Direction does.
 */
const props = defineProps<{director: ShotDirection}>()
const emit = defineEmits<{asked: []}>()
const d = reactive(props.director)
const {playback} = useTimeline()

// words typed and not kept yet stay with their shot while the playhead moves on
const drafts = reactive(new Map<string, {text: string; submitted?: boolean}>())
useUnsavedChanges(() => drafts.size > 0, 'a brief you wrote')
const current = computed(() => (typeof d.data.action === 'string' ? withNames(d.data.action) : ''))
const text = computed({
  get: () => drafts.get(d.shot?.id ?? '')?.text ?? current.value,
  set: value => {
    const id = d.shot?.id
    if (!id) return
    value === current.value ? drafts.delete(id) : drafts.set(id, {text: value})
  },
})
const changed = computed(() => !!d.shot && drafts.has(d.shot.id))
const pinned = computed(() => d.edits.find(e => e.brief !== undefined))
const undo = () => drafts.delete(d.shot?.id ?? '')
const keep = async () => {
  const id = d.shot?.id
  if (id && text.value.trim() && (await d.set({brief: text.value.trim()}))) drafts.delete(id)
}
const ask = async (what: 'improve' | 'another' | 'rewrite') => {
  const id = d.shot?.id
  if (!id) return
  emit('asked')
  if (what !== 'rewrite') {
    await d.assist(what)
    return
  }
  const draft = drafts.get(id)
  if (draft && (await d.assist(what, draft.text))) draft.submitted = true
}
watch(
  () => d.view,
  (view, previous) => {
    const proposal = previous?.proposal
    if (!proposal || view?.activeVersion !== proposal.id) return
    for (const {shotId} of proposal.changes) {
      if (drafts.get(shotId)?.submitted) drafts.delete(shotId)
    }
  },
)
const hint = computed(() => {
  if (d.busy) return 'A run is going on…'
  if (d.change && drafts.get(d.change.shotId)?.submitted) return 'Review the proposed rewrite below.'
  if (changed.value) return 'Keep: pin your words. Rewrite: adapt this shot’s action and staging to your edit.'
  return pinned.value ? 'Your own words, pinned: they survive a new plan.' : 'Asks the language model; nothing is rendered.'
})
</script>

<template>
  <div v-if="d.shot" class="brief">
    <textarea
      v-model="text"
      rows="2"
      aria-label="What happens"
      aria-describedby="brief-hint"
      placeholder="What happens in the shot"
      @focus="playback.setPlaying(false)"
    />
    <div class="btn-row">
      <template v-if="changed">
        <button class="btn mini primary" :disabled="d.blocked || !text.trim()" @click="keep">Keep my words</button>
        <button class="btn mini" :disabled="d.blocked || !text.trim()" @click="ask('rewrite')">Rewrite</button>
        <button class="btn mini" @click="undo">Undo typing</button>
      </template>
      <template v-else>
        <button class="btn mini" :disabled="d.blocked" @click="ask('improve')">Improve</button>
        <button class="btn mini" :disabled="d.blocked" @click="ask('another')">Another version</button>
        <button v-if="pinned" class="btn mini" :disabled="d.blocked" @click="d.unedit(pinned)">Unpin my words</button>
      </template>
      <HelpTip id="Timeline/Brief" />
    </div>
    <p id="brief-hint" class="muted">{{ hint }}</p>
  </div>
</template>

<style scoped>
.brief {
  display: grid;
  gap: var(--space-1);
  padding: 0 14px var(--space-2);
}
.brief textarea {
  width: 100%;
  resize: vertical;
  font-family: inherit;
}
.brief p {
  margin: 0;
  font-size: var(--text-s);
}
</style>
