<script setup lang="ts">
import HelpTip from '../../../components/HelpTip.vue'
import {computed, ref, watch} from 'vue'
import {RouterLink} from 'vue-router'
import type {EditorClip, EditorPicture, EditorReference} from '../../../../../shared/workspace'
import {thumbUrl} from '../../../api/urls'
import FactList from '../../../components/FactList.vue'
import MediaThumb from '../../../components/MediaThumb.vue'
import {TERMS} from '../../../lib/terms'
import {useToasts} from '../../../services/toasts'
import {useViewer} from '../../../services/viewer'
import {OWN_ANCHOR_TYPES} from '../../references/ownAnchor'
import ReferenceDetail from '../../references/ReferenceDetail.vue'
import {useReferenceActions} from '../../references/useReferenceActions'
import {useTimeline} from '../context'
import OverridePanel from '../inspector/OverridePanel.vue'

/**
 * The pictures of the clip (#1278): the place, the people, the frames - and the sound it is made from. A picture picked shows its
 * reference with everything that can be done with it: render it again, take another version, your own picture. A picture file dragged
 * onto a tile becomes that reference's anchor, asked first.
 */
const props = defineProps<{clip: EditorClip; references: EditorReference[]; referenceOf: (picture: EditorPicture) => EditorReference | undefined}>()
const emit = defineEmits<{changed: []; card: [string]}>()
const {project, fresh, session} = useTimeline()
const viewer = useViewer()
const toasts = useToasts()

const why = (picture: EditorPicture) => {
  const views = props.clip.views
  if (picture.kind === 'location') return views?.chosen ? `view ${views.chosen}: ${views.options[views.chosen - 1]?.name}` : 'the place'
  return picture.kind === 'frame' ? 'the frame it goes on from' : picture.kind
}
const freshOf = (picture: EditorPicture) => {
  const job = project.value.pictures.find(p => p.file === picture.file)
  return job ? fresh.value.pictures[job.id] : undefined
}
const picked = ref<string>()
const chosen = computed(() => props.references.find(r => r.id === picked.value))
watch(
  () => props.clip.id,
  () => (picked.value = undefined),
)
function pick(picture: EditorPicture) {
  const reference = props.referenceOf(picture)
  if (reference) picked.value = picked.value === reference.id ? undefined : reference.id
  else if (picture.exists) viewer.open(picture, session.roots, picture.label, picture.name, picture.description)
}
const frames = computed(() =>
  (
    [
      ['First frame', props.clip.firstFrame],
      ['Last frame', props.clip.lastFrame],
    ] as const
  ).filter(([, frame]) => frame),
)

// a picture file dragged onto a tile: the user's own anchor of that reference
const target = ref<EditorReference>()
const actions = useReferenceActions(
  computed(() => target.value!),
  async () => emit('changed'),
)
const over = ref<string>()
const takes = (picture: EditorPicture) => {
  const reference = props.referenceOf(picture)
  return !!reference && !reference.library && reference.kind !== 'prop'
}
function drag(event: DragEvent, picture: EditorPicture) {
  if (!takes(picture) || !event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  over.value = picture.label
}
const drop = toasts.guard(async (event: DragEvent, picture: EditorPicture) => {
  over.value = undefined
  const file = event.dataTransfer?.files[0]
  if (!takes(picture) || !file) return
  event.preventDefault()
  if (!OWN_ANCHOR_TYPES.split(',').includes(file.type)) {
    toasts.show('A picture is a PNG, JPEG or WebP file.')
    return
  }
  const reference = props.referenceOf(picture)!
  target.value = reference
  picked.value = reference.id
  await actions.putOwnAnchor(reference.editedPrompt ?? reference.prompt, file)
})
</script>

<template>
  <div class="section">
    <h3>Pictures <HelpTip id="Timeline/Pictures" /></h3>
    <div class="refs">
      <button
        v-for="picture in clip.pictures"
        :key="picture.label"
        :class="['ref', {chosen: !!picked && referenceOf(picture)?.id === picked, over: over === picture.label}]"
        :title="picture.description"
        :aria-expanded="referenceOf(picture) ? referenceOf(picture)!.id === picked : undefined"
        @click="pick(picture)"
        @dragover="drag($event, picture)"
        @dragleave="over = undefined"
        @drop="drop($event, picture)"
      >
        <MediaThumb :media="picture.exists ? picture : undefined" :roots="session.roots" :width="640" :alt="picture.name" cls="" missing="Missing" />
        <div>
          <b>{{ picture.name || picture.label }}</b>
          <small
            >{{ picture.label.replace(/[<>]/g, '') }} · {{ why(picture)
            }}<span v-if="freshOf(picture) === 'stale'" class="stale" :title="TERMS.Stale">stale</span
            ><span v-if="freshOf(picture) === 'pinned'" :title="TERMS.Pinned">pinned</span></small
          >
        </div>
      </button>
    </div>
    <p v-if="clip.pictures.length" class="muted">Pick a picture to change it here, or drag a picture file onto it.</p>
    <div v-if="frames.length" class="frames">
      <figure v-for="[name, frame] in frames" :key="name">
        <button type="button" class="frame" :aria-label="`${name} larger`" @click="viewer.open(frame!, session.roots, name, clip.id)">
          <img :src="thumbUrl(frame!, session.roots, 640)" :alt="name" loading="lazy" decoding="async" />
        </button>
        <figcaption>{{ name }}</figcaption>
      </figure>
    </div>
  </div>
  <div v-if="chosen" class="section chosen-reference">
    <div class="btn-row">
      <button class="btn mini" @click="picked = undefined">Close the picture</button>
      <button v-if="chosen.kind === 'character'" class="btn mini" @click="emit('card', chosen.look?.base ?? chosen.id)">Character card</button>
      <RouterLink class="link" :to="`${session.root}/references#${chosen.id}`">On the References page</RouterLink>
    </div>
    <ReferenceDetail :key="chosen.id" :reference="chosen" :fresh="fresh.pictures[chosen.id]" @changed="emit('changed')" />
  </div>
  <div v-if="clip.audio.length" class="section">
    <h3>Sound</h3>
    <FactList
      :facts="
        clip.audio.map(a => ({
          name: a.label.replace(/[<>]/g, ''),
          value: `${a.stem ?? ''} · ${a.songStart.toFixed(1)}s – ${a.songEnd.toFixed(1)}s of the song`,
        }))
      "
    />
  </div>
  <OverridePanel v-if="project.kind === 'film'" :clip="clip" />
</template>

<style scoped>
.ref.over {
  border-color: var(--accent);
  border-style: dashed;
}
.frame {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
.frame img {
  display: block;
  width: 100%;
}
.chosen-reference {
  border: 1px solid var(--accent);
  border-radius: var(--radius-m);
  padding: var(--space-2);
}
</style>
