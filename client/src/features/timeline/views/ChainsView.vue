<script setup lang="ts">
import {computed, ref} from 'vue'
import {chainsOf, isPinned} from '../../../../../shared/clip-views'
import type {EditorClip} from '../../../../../shared/workspace'
import {mediaUrl, thumbUrl} from '../../../api/urls'
import {fileOf, standIn, stateOf} from '../clips'
import {useTimeline} from '../context'

/**
 * The clips as chains (#1275): a row per clip that starts one, with the clips that go on from it - rendering one again drags the
 * ones after it along. The margin marks the whole chain. A card shows its clip's last frame and plays it with sound on ▶.
 */
const {project, fresh, playback, clickClip, marked, session} = useTimeline()
const roots = session.roots
const chains = computed(() =>
  chainsOf(project.value.clips).map(chain => ({
    ...chain,
    about: chain.clips[0]!.context.text ?? chain.clips[0]!.context.label,
    start: chain.clips[0]!.start,
    seconds: chain.clips.reduce((sum, c) => sum + c.end - c.start, 0),
    rendered: chain.clips.filter(c => c.video).length,
    all: chain.clips.every(c => marked.has(c.id)),
  })),
)
const mark = (clips: EditorClip[], all: boolean) => {
  for (const clip of clips) all ? marked.delete(clip.id) : marked.add(clip.id)
}
const playing = ref<string>()
const videoOf = (clip: EditorClip) => {
  const file = fileOf(clip, 'clips')
  return file ? mediaUrl(file, roots) : undefined
}
const picture = (clip: EditorClip) => clip.lastFrame ?? standIn(clip)
// made before the last run that rendered began: taken over, not rendered by it
const takenOver = (clip: EditorClip) => {
  const run = project.value.lastRun
  return !!clip.video && !!run && run.command.includes('--render') && clip.video.v < Date.parse(run.startedAt)
}
const tags = (clip: EditorClip) =>
  [
    !clip.video && 'not rendered',
    stateOf(clip, fresh.value) === 'stale' && 'stale',
    isPinned(clip, fresh.value, clip.id) && 'pinned',
    clip.marks.length && 'flagged',
    clip.versions ? `${clip.versions + (clip.video ? 1 : 0)} takes` : '',
    clip.video?.took ? `${clip.video.took} s render` : '',
    takenOver(clip) && 'already shot',
  ].filter((t): t is string => !!t)
</script>

<template>
  <div class="cv">
    <div v-for="chain in chains" :key="chain.number" class="cv-row">
      <button class="cv-margin" :aria-pressed="chain.all" :title="chain.all ? 'Let the chain go' : 'Mark the chain'" @click="mark(chain.clips, chain.all)">
        <strong>Chain {{ chain.number }}</strong>
        <span class="cv-about">{{ chain.about }}</span>
        <span class="muted"
          >{{ Math.floor(chain.start / 60) }}:{{ String(Math.floor(chain.start % 60)).padStart(2, '0') }} · {{ chain.seconds.toFixed(1) }} s</span
        >
        <span class="muted">{{ chain.rendered }} of {{ chain.clips.length }} rendered</span>
      </button>
      <div class="cv-clips">
        <figure v-for="clip in chain.clips" :key="clip.id" :class="['cv-card', {marked: marked.has(clip.id), selected: playback.clip.value?.id === clip.id}]">
          <video v-if="playing === clip.id && videoOf(clip)" :src="videoOf(clip)" controls autoplay @ended="playing = undefined" />
          <button v-else class="cv-picture" :aria-label="`Go to ${clip.id}`" @click="clickClip($event, clip)">
            <img v-if="picture(clip)" :src="thumbUrl(picture(clip)!, roots, 320)" alt="" loading="lazy" decoding="async" />
            <span v-else class="muted">{{ clip.shots[0]?.action ?? clip.id }}</span>
          </button>
          <figcaption>
            <strong>{{ clip.id }}</strong>
            <button v-if="clip.video" class="btn mini" :aria-label="`Play ${clip.id} with sound`" @click="playing = playing === clip.id ? undefined : clip.id">
              {{ playing === clip.id ? '■' : '▶' }}
            </button>
            <span v-for="tag in tags(clip)" :key="tag" class="cv-tag">{{ tag }}</span>
          </figcaption>
        </figure>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cv {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}
.cv-row {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
}
.cv-margin {
  flex: 0 0 180px;
  display: flex;
  flex-direction: column;
  gap: var(--space-half);
  text-align: left;
  background: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  padding: var(--space-2);
  color: inherit;
  font: inherit;
  font-size: var(--text-s);
  cursor: pointer;
}
.cv-margin[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.cv-about {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cv-clips {
  display: flex;
  gap: var(--space-2);
  overflow-x: auto;
  min-width: 0;
  flex: 1;
}
.cv-card {
  flex: 0 0 220px;
  margin: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  padding: var(--space-1);
}
.cv-card.selected {
  border-color: var(--accent);
}
.cv-card.marked {
  background: var(--accent-soft);
}
.cv-picture,
.cv-card video {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  padding: 0;
  border: 0;
  border-radius: var(--radius-s);
  background: var(--raised);
  overflow: hidden;
  cursor: pointer;
  font-size: var(--text-xs);
}
.cv-picture img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.cv-card figcaption {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  align-items: center;
  margin-top: var(--space-1);
  font-size: var(--text-s);
}
.cv-tag {
  font-size: var(--text-xs);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  padding: 0 6px;
  color: var(--muted);
}
@media (max-width: 700px) {
  .cv-row {
    flex-direction: column;
  }
  .cv-margin {
    flex-basis: auto;
    width: 100%;
  }
  .cv-clips {
    width: 100%;
  }
}
</style>
