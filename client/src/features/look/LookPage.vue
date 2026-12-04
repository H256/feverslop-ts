<script setup lang="ts">
import {computed} from 'vue'
import AppIcon from '../../components/AppIcon.vue'
import PanelCard from '../../components/PanelCard.vue'
import StyleTagsField from '../../components/StyleTagsField.vue'
import LookChoice from './LookChoice.vue'
import ResourceState from '../../components/ResourceState.vue'
import {useDraft} from '../../composables/useDraft'
import {usePending} from '../../composables/usePending'
import {useUnsavedChanges} from '../../composables/useUnsavedChanges'
import {listSteps} from '../../lib/format'
import {useAsk} from '../../services/ask'
import {useToasts} from '../../services/toasts'
import {useProject} from '../project/session'
import {usePageData} from '../project/usePageData'
import LookElementCard from './LookElementCard.vue'
import {useLookEdits} from './lookEdits'

/** The look of the whole, and how every character and place looks: read, changed by hand, written anew one by one. */
const {project, api, start} = useProject()
const ask = useAsk()
const toasts = useToasts()
const {data: look, loading, error, reload, refresh} = usePageData(signal => api.look(signal), {live: true})
const brief = useDraft(() => look.value?.lookBrief)
const style = useDraft(() => look.value?.style)
const edits = useLookEdits()
useUnsavedChanges(() => style.dirty.value || brief.dirty.value || edits.dirty.value, 'looks')
// while saving the page is not to be changed: the edits sent are let go after it, and with them whatever was typed meanwhile
const saving = usePending()

// a new style (#1225): input/style.txt, the same file as init --style. The plan run writes the look of the whole from it and
// every look again; the pictures stay, and References offers to redraw the stale ones in the new look (image edit, #1228)
const saveStyle = toasts.guard(async () => {
  const planned = look.value?.lookBrief !== undefined
  const yes = await ask({
    title: 'Change the style?',
    lines: [
      planned
        ? 'The look of the whole is written again from the new style, and every look from it. A plan run does it and stops after the look: the language model only.'
        : 'The look of the whole is written from it when the look is planned.',
    ],
    warnings: [
      planned && brief.dirty.value && 'The look of the whole changed by hand on this page goes.',
      project.value.pictures.some(p => p.exists) && 'The pictures stay. On References, "Redraw in the look" draws them again in the new look.',
    ],
    confirm: planned ? 'Change it and plan' : 'Change it',
  })
  if (!yes) return
  await saving.during(async () => {
    await api.saveStyle(style.text.value)
    await refresh()
  })
  if (planned) await start({type: 'plan', until: 'look'})
  else toasts.show('The style is saved')
})
const saveBrief = toasts.guard(async () => {
  const goes = look.value?.briefBuiltOn ?? []
  const yes = await ask({
    title: 'Save the look of the whole?',
    lines: ['Every look is written from it: the next plan run writes them all again, and what is built on them. The language model only, nothing is rendered.'],
    warnings: goes.length ? [`What goes: ${listSteps(goes, project.value.kind)}.`, 'Texts changed by hand on this page go too.'] : [],
    confirm: 'Save it',
  })
  if (!yes) return
  const result = await saving.during(async () => {
    const result = await api.saveLook({lookBrief: brief.text.value})
    // a new look of the whole has every look written again: the texts changed here go with it - once the page shows what was saved
    if (await refresh()) edits.clear()
    return result
  })
  toasts.show(result.changed ? 'The look is saved' : 'Nothing changed')
})
const saveLooks = toasts.guard(async () => {
  const goes = look.value?.builtOn ?? []
  const yes = await ask({
    title: 'Save the looks?',
    lines: [
      `${edits.pending.value}.`,
      "What is written from a changed text is written again for that character or place only - a changed look: its description; a place's look: its description, background and floor plan. Everyone else keeps their texts. The next plan run does it: the language model only.",
    ],
    warnings: [
      goes.length && `What is planned from the looks goes: ${listSteps(goes, project.value.kind)}.`,
      project.value.pictures.some(p => p.exists) && 'A picture made from an old look stays, and is stale: render it again on References.',
    ],
    confirm: 'Save it',
  })
  if (!yes) return
  const result = await saving.during(async () => {
    const result = await api.saveLook(edits.change())
    if (await refresh()) edits.clear()
    return result
  })
  if (!result.changed) return toasts.show('Nothing changed')
  // the texts to write are written by the next plan run - right away, if wanted, stopping after the look
  const now =
    result.remade.length > 0 &&
    (await ask({
      title: 'Write them now?',
      lines: [...result.remade, 'A plan run writes these and stops after the look. The language model only.'],
      confirm: 'Write them now',
    }))
  if (now) await start({type: 'plan', until: 'look'})
})
// one save for the page (#1143): a changed look of the whole is saved first - it writes every look again, so the texts changed by hand
// below go with it, and the question says so; else the looks changed by hand
const dirty = computed(() => brief.dirty.value || edits.dirty.value)
const save = () => (brief.dirty.value ? saveBrief() : saveLooks())
const saveNote = computed(() =>
  brief.dirty.value
    ? `The look of the whole is changed: saving writes every look again${edits.dirty.value ? ', and the texts changed below go with it' : ''}.`
    : edits.dirty.value
      ? edits.pending.value
      : 'Change a text by hand, or tick "Write anew" for the language model to write it again.',
)
</script>

<template>
  <div class="scrollpage view" :inert="saving.pending.value" :aria-busy="saving.pending.value">
    <ResourceState :loading="loading" :error="error" :loaded="!!look" @retry="reload" />
    <template v-if="look">
      <LookChoice v-if="project.kind === 'music'" />
      <PanelCard class="lk-whole" title="The style" note="What the look of the whole is written from." :bar="style.dirty.value ? 'accent' : 'line'">
        <StyleTagsField v-model="style.text.value" />
        <div class="lk-style-bar">
          <button class="btn" :disabled="!style.dirty.value" @click="saveStyle"><AppIcon name="save" />Change the style</button>
        </div>
      </PanelCard>
      <div v-if="look.lookBrief === undefined" class="empty">No look yet - plan it with the button above.</div>
      <template v-else>
        <PanelCard
          class="lk-whole"
          title="The look of the whole"
          note="Format, style, palette and camera language - every look below is written from it."
          :bar="brief.dirty.value ? 'accent' : 'line'"
        >
          <textarea v-model="brief.text.value" rows="5" aria-label="The look of the whole" />
        </PanelCard>

        <!-- one save for everything changed on the page, always in reach -->
        <div class="lk-bar">
          <button class="btn primary" :disabled="!dirty" @click="save"><AppIcon name="save" />Save the looks</button>
          <span class="muted">{{ saveNote }}</span>
        </div>

        <section v-if="look.characters.length">
          <h2 class="lk-title">
            Characters <span class="muted">{{ look.characters.length }}</span>
          </h2>
          <div class="lk-grid">
            <LookElementCard v-for="element in look.characters" :key="element.id" :element="element" :edits="edits" />
          </div>
        </section>
        <section v-if="look.locations.length">
          <h2 class="lk-title">
            Places <span class="muted">{{ look.locations.length }}</span>
          </h2>
          <div class="lk-grid">
            <LookElementCard v-for="element in look.locations" :key="element.id" :element="element" :edits="edits" />
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
/* where the card stands and how its text fills it; the card itself is PanelCard */
.lk-whole {
  margin: 12px 0;
}
.lk-whole textarea {
  width: 100%;
  font: var(--text-m)/1.5 var(--sans);
  resize: vertical;
}
.lk-style-bar {
  margin-top: var(--space-2);
}
.lk-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 8px 12px;
  margin-bottom: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  background: var(--bg);
}
.lk-title {
  font-size: var(--text-l);
  font-weight: 600;
  margin: 16px 0 8px;
}
.lk-title .muted {
  font-weight: normal;
  margin-left: 4px;
}
.lk-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(560px, 100%), 1fr));
  gap: var(--space-3);
}
</style>
