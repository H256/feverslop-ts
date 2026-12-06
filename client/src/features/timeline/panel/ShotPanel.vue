<script setup lang="ts">
import {computed, nextTick, reactive, ref, watch} from 'vue'
import {RouterLink} from 'vue-router'
import type {EditorClip, EditorPicture, EditorReference} from '../../../../../shared/workspace'
import {withNames} from '../../../lib/format'
import ShotDirection from '../../direction/ShotDirection.vue'
import ShotProposal from '../../direction/ShotProposal.vue'
import type {ShotDirection as Director} from '../../direction/useShotDirection'
import {useTimeline} from '../context'
import ShotPictures from './ShotPictures.vue'

/**
 * The shot at the playhead (#1278): what is proposed for it, its pictures, its direction, and what is sung or said in it. Everything
 * is changed here, beside the player.
 */
const props = defineProps<{
  clip: EditorClip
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
