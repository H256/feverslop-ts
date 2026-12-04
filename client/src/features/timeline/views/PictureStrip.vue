<script setup lang="ts">
import {computed, nextTick, ref, watch} from 'vue'
import {mediaUrl, thumbUrl} from '../../../api/urls'
import ModalDialog from '../../../components/ModalDialog.vue'
import {useTimeline} from '../context'

/** Every picture of the project to look through (#1275): anchors and sheets, then the first and last frames - ← → move, Esc closes. */
const emit = defineEmits<{close: []}>()
const {project, playback, session} = useTimeline()
const roots = session.roots
const pictures = computed(() => {
  const own = (project.value.pictures ?? []).filter(p => p.exists).map(p => ({file: p.file, v: p.v, caption: `${p.kind} · ${p.name}`}))
  const frames = project.value.clips.flatMap(c => [
    ...(c.firstFrame ? [{...c.firstFrame, caption: `${c.id} · first frame`}] : []),
    ...(c.lastFrame ? [{...c.lastFrame, caption: `${c.id} · last frame`}] : []),
  ])
  return [...own, ...frames]
})
// it opens on the clip at the playhead, else on the first
const at = ref(
  Math.max(
    0,
    pictures.value.findIndex(p => p.caption.startsWith(`${playback.clip.value?.id} `)),
  ),
)
const shown = computed(() => pictures.value[Math.min(at.value, pictures.value.length - 1)])
const move = (by: number) => {
  at.value = (at.value + by + pictures.value.length) % pictures.value.length
}
const strip = ref<HTMLElement>()
watch(at, () => void nextTick(() => strip.value?.querySelector('[aria-current="true"]')?.scrollIntoView({block: 'nearest', inline: 'center'})))
const key = (event: KeyboardEvent) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  event.stopPropagation()
  move(event.key === 'ArrowLeft' ? -1 : 1)
}
</script>

<template>
  <ModalDialog label="The project's pictures" backdrop-closes @close="emit('close')">
    <div class="ps" tabindex="-1" @keydown="key">
      <form method="dialog" class="ps-top">
        <b>{{ shown?.caption ?? 'No pictures yet' }}</b>
        <span class="muted">{{ pictures.length ? `${at + 1} of ${pictures.length}` : '' }}</span>
        <button class="btn mini" aria-label="Close">✕</button>
      </form>
      <div v-if="shown" class="ps-main">
        <button type="button" class="btn" aria-label="The picture before" autofocus @click="move(-1)">‹</button>
        <img :src="mediaUrl(shown, roots)" :alt="shown.caption" />
        <button type="button" class="btn" aria-label="The next picture" @click="move(1)">›</button>
      </div>
      <div ref="strip" class="ps-strip">
        <button v-for="(picture, i) in pictures" :key="picture.file" type="button" :aria-current="i === at" :aria-label="picture.caption" @click="at = i">
          <img :src="thumbUrl(picture, roots)" alt="" loading="lazy" decoding="async" />
        </button>
      </div>
    </div>
  </ModalDialog>
</template>

<style scoped>
.ps {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: min(1100px, 90vw);
}
.ps-top {
  display: flex;
  gap: var(--space-3);
  align-items: center;
}
.ps-top button {
  margin-left: auto;
}
.ps-main {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  min-width: 0;
}
.ps-main img {
  flex: 1;
  min-width: 0;
  max-height: 65vh;
  object-fit: contain;
}
.ps-strip {
  display: flex;
  gap: var(--space-1);
  overflow-x: auto;
}
.ps-strip button {
  flex: 0 0 96px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: var(--radius-s);
  background: none;
  cursor: pointer;
}
.ps-strip button[aria-current='true'] {
  border-color: var(--accent);
}
.ps-strip img {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  display: block;
}
</style>
