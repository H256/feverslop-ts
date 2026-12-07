<script setup lang="ts">
import {computed, nextTick, reactive, ref, watch} from 'vue'
import {RouterLink} from 'vue-router'
import type {EditorClip, EditorPicture, EditorReference, EditorShot} from '../../../../../shared/workspace'
import {withNames} from '../../../lib/format'
import ShotDirection from '../../direction/ShotDirection.vue'
import ShotProposal from '../../direction/ShotProposal.vue'
import type {ShotDirection as Director} from '../../direction/useShotDirection'
import {useProject} from '../../project/session'
import {useTimeline} from '../context'
import ShotPictures from './ShotPictures.vue'

/**
 * The shot at the playhead (#1278): what is proposed for it, its pictures, its direction, and what is sung or said in it. Everything
 * is changed here, beside the player.
 */
const props = defineProps<{
  clip: EditorClip
  current?: EditorShot
  director: Director
  references: EditorReference[]
  referenceOf: (picture: EditorPicture) => EditorReference | undefined
  face: (id: string) => string | undefined
}>()
const emit = defineEmits<{changed: []; card: [string]}>()
const {project, session, directed} = useTimeline()
const d = reactive(props.director)
const part = ref<HTMLElement>()
// a link or button that says "direct this shot": the direction comes into view
watch(
  directed,
  async asked => {
    if (!asked) return
    await nextTick()
    part.value?.scrollIntoView({block: 'start'})
    part.value?.focus({preventScroll: true})
    directed.value = false
  },
  {immediate: true},
)
const directable = computed(() => props.clip.shots.some(s => s.directionId))

// the striking hand of a guitar or bass player in this shot (#1411): the project's setting, or the shot's own
const {api} = useProject()
const hand = computed(() => props.current?.strikingHand)
const saving = ref(false)
async function chooseHand(value: string) {
  const shotId = props.current?.directionId
  if (!shotId) return
  saving.value = true
  try {
    await api.shotChoice(shotId, value === 'hidden' || value === 'shown' ? {strikingHand: value} : null)
    emit('changed')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ShotProposal
    v-if="d.change && d.view"
    :change="d.change"
    :view="d.view"
    :other-changes="d.otherChanges"
    :blocked="d.blocked"
    :name="d.nameOf"
    :direction-url="`${session.root}/direction`"
    @take="d.take"
    @drop="d.drop"
  />
  <p v-if="d.view?.proposal && !d.change" class="muted">
    A proposal for other shots is waiting - see <RouterLink class="link" :to="`${session.root}/direction`">Direction</RouterLink>.
  </p>
  <div v-if="hand && current?.directionId" class="section">
    <h3>Striking hand</h3>
    <label class="u-sans">
      Guitar and bass in a medium or close shot
      <select :value="hand.choice ?? 'project'" :disabled="saving" @change="chooseHand(($event.target as HTMLSelectElement).value)">
        <option value="project">As the project says ({{ hand.project }})</option>
        <option value="hidden">Hidden: from the chest up</option>
        <option value="shown">Shown: the whole pose</option>
      </select>
    </label>
    <p class="muted u-mt-1">The video model strikes in even strokes, never in the song's rhythm. A change makes this clip stale.</p>
  </div>
  <ShotPictures :clip="clip" :references="references" :reference-of="referenceOf" @changed="emit('changed')" @card="emit('card', $event)" />
  <div ref="part" class="section" tabindex="-1">
    <h3>
      Direction
      <RouterLink class="link u-sans u-plain u-ml-2" :to="`${session.root}/direction`">Instructions for several shots</RouterLink>
    </h3>
    <ShotDirection v-if="directable" :director="director" :face="face" @card="emit('card', $event)" />
    <p v-else class="muted">This clip's shots cannot be directed one by one: its plan is from an older version. Plan its beat again.</p>
  </div>
  <div v-if="clip.context.text || clip.context.staging" class="section">
    <h3>{{ clip.context.label }}</h3>
    <p v-if="clip.context.text">{{ withNames(clip.context.text) }}</p>
    <p v-if="clip.context.staging" class="muted u-mt-1">{{ withNames(clip.context.staging) }}</p>
  </div>
  <div v-if="!directable" class="section">
    <h3>Shots</h3>
    <article v-for="shot in clip.shots" :key="shot.label" class="shot">
      <header>
        <span>{{ shot.label.replace(/^\[|\]$/g, '') }}</span
        ><span class="num">{{ shot.at }}s</span>
      </header>
      <p class="how">{{ [shot.framing, shot.camera].filter(Boolean).join(' · ') }}</p>
      <p v-if="shot.action">{{ withNames(shot.action) }}</p>
      <div v-for="person in shot.people" :key="person.name" class="person">
        <b>{{ person.name }}</b> {{ withNames(person.text) }}
      </div>
    </article>
  </div>
  <div v-if="clip.lines.length" class="section">
    <h3>
      {{ project.kind === 'film' ? 'Dialogue' : 'Sung' }}
      <RouterLink v-if="project.sings" class="link u-sans u-plain u-ml-2" :to="`${session.root}/singers#line-${clip.lines[0]!.line}`"
        >Change singers</RouterLink
      >
    </h3>
    <div v-for="(line, n) in clip.lines" :key="n" class="line">
      <time>{{ line.at.toFixed(1) }}s</time>
      <div>
        {{ line.text }}<small v-if="line.who">{{ line.who }}</small>
      </div>
    </div>
  </div>
</template>
