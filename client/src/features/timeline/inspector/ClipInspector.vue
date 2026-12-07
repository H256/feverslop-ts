<script setup lang="ts">
import {computed, ref, watch} from 'vue'
import CalloutBox from '../../../components/CalloutBox.vue'
import TabBar from '../../../components/TabBar.vue'
import {thumbUrl} from '../../../api/urls'
import type {EditorPicture} from '../../../../../shared/workspace'
import {useResource} from '../../../composables/useResource'
import {clock} from '../../../lib/format'
import {useRunDock} from '../../../services/run'
import {useShotDirection} from '../../direction/useShotDirection'
import {useProject} from '../../project/session'
import {STATE_CHIPS, stateOf} from '../clips'
import {useTimeline} from '../context'
import BriefBox from '../panel/BriefBox.vue'
import CharacterCard from '../panel/CharacterCard.vue'
import MarkedPanel from '../panel/MarkedPanel.vue'
import ShotPanel from '../panel/ShotPanel.vue'
import type {Tab} from '../useTimeline'
import RenderPanel from './RenderPanel.vue'
import VersionsPanel from './VersionsPanel.vue'

/**
 * The shot panel beside the player (#1278): the clip at the playhead - its brief always in view, then the shot (pictures, direction),
 * rendering and versions. Several clips marked: what can be done with all of them. A face opens the character card.
 */
const {project, fresh, playback, tab, versions, session, marked, card} = useTimeline()
const {api, reload: reloadProject} = useProject()
const clip = computed(() => playback.clip.value)

// the shot of the clip the playhead is in: a button goes to another one, so there is one place that says which shot it is
const shots = computed(() => clip.value?.shots ?? [])
const shot = computed(() => {
  const inClip = playback.t.value - (clip.value?.start ?? 0)
  return shots.value.findLast(s => s.at <= inClip + 0.05) ?? shots.value[0]
})
const director = useShotDirection(computed(() => shot.value?.directionId))
const goto = (at: number) => playback.seek(clip.value!.start + at + 0.01)

const references = useResource(async signal => (await api.references(signal)).references)
const reread = () => Promise.all([references.reload(), director.reload(), reloadProject()])
watch(project, () => {
  void references.reload()
  void director.reload()
})
useRunDock().onEnd(() => {
  void references.reload()
})
const list = computed(() => references.data.value ?? [])
const referenceOf = (picture: EditorPicture) => list.value.find(r => r.file === picture.file) ?? list.value.find(r => r.id === picture.id)
const face = (id: string) => {
  const media = list.value.find(r => r.id === id)?.picture
  return media && thumbUrl(media, session.roots)
}

// the people of the clip, once each, with a picture that is there: the place, props and the frame it goes on from are not cast
const cast = computed(() => {
  const seen = new Set<string>()
  return (clip.value?.pictures ?? []).filter(p => {
    if (!p.exists || ['location', 'frame', 'prop'].includes(p.kind) || seen.has(p.name)) return false
    seen.add(p.name)
    return true
  })
})
const openCard = (id: string) => {
  card.value = id
  panel.value?.scrollTo({top: 0})
}
const openFace = (picture: EditorPicture) => {
  const reference = referenceOf(picture)
  if (reference) openCard(reference.look?.base ?? reference.id)
}
const state = computed(() => clip.value && STATE_CHIPS[stateOf(clip.value, fresh.value)])
const group = computed(() => clip.value && (project.value.groups.find(g => g.id === clip.value!.group)?.label ?? clip.value.group))
// no clip: no tabs, the bar stays
const tabs = computed(() =>
  clip.value
    ? [
        {id: 'shot' as Tab, label: 'Shot', count: shots.value.length > 1 ? shots.value.length : undefined},
        {id: 'render' as Tab, label: 'Render', count: undefined},
        {id: 'versions' as Tab, label: 'Versions', count: versions.value?.clip === clip.value.id ? versions.value.list.length || undefined : undefined},
      ]
    : [],
)
const several = computed(() => marked.size > 1)
const panel = ref<HTMLElement>()
const choose = (id: Tab) => {
  tab.value = id
  card.value = undefined
  panel.value?.scrollTo({top: 0})
}
watch(
  () => clip.value?.id,
  () => panel.value?.scrollTo({top: 0}),
)
</script>

<template>
  <aside class="inspector" aria-label="Shot panel">
    <div v-if="several" ref="panel" class="panel all">
      <MarkedPanel />
    </div>
    <template v-else>
      <div class="ihead">
        <template v-if="clip && state">
          <h2>
            {{ clip.id }}<span :class="state.cls" :title="state.title" class="u-sans">{{ state.label }}</span>
          </h2>
          <p class="num">{{ clock(clip.start) }} – {{ clock(clip.end) }} · {{ (clip.end - clip.start).toFixed(1) }}s · {{ group }}</p>
          <!-- who is in the clip at a glance (#1195): a round picture per person, which opens their card (#1278) -->
          <div v-if="cast.length" class="icast" aria-label="Cast in this clip">
            <button v-for="person in cast" :key="person.id" type="button" class="icast-chip" :title="`The card of ${person.name}`" @click="openFace(person)">
              <img :src="thumbUrl(person, session.roots)" alt="" decoding="async" draggable="false" />{{ person.name }}
            </button>
          </div>
          <div v-if="shots.length > 1" class="btn-row ishots" role="group" aria-label="Shot of the clip">
            <button v-for="(s, n) in shots" :key="s.label" class="btn mini" :aria-pressed="s === shot" @click="goto(s.at)">
              Shot {{ n + 1 }} · {{ s.at }}s
            </button>
          </div>
          <CalloutBox v-for="mark in clip.marks" :key="mark.text" :kind="mark.kind === 'failed' || mark.kind === 'backdrop' ? 'error' : 'warn'" as="div">{{
            mark.text
          }}</CalloutBox>
        </template>
        <template v-else
          ><h2>No clip</h2>
          <p>Nothing at the playhead</p></template
        >
      </div>
      <BriefBox v-if="clip" :director="director" @asked="choose('shot')" />
      <TabBar :model-value="tab" :tabs="tabs" inset @update:model-value="choose" />
      <div ref="panel" class="panel" role="tabpanel">
        <CharacterCard v-if="card" :id="card" :key="card" :references="list" @changed="reread" @close="card = undefined" />
        <template v-else-if="clip">
          <ShotPanel
            v-if="tab === 'shot'"
            :clip="clip"
            :current="shot"
            :director="director"
            :references="list"
            :reference-of="referenceOf"
            :face="face"
            @changed="reread"
            @card="openCard"
          />
          <RenderPanel v-else-if="tab === 'render'" :key="`render:${clip.id}`" :clip="clip" />
          <VersionsPanel v-else :key="`versions:${clip.id}`" :clip="clip" />
        </template>
        <div v-else-if="project.clips.length" class="empty">Pick a clip on the timeline.</div>
        <template v-else>
          <div class="section">
            <h3>The plan</h3>
          </div>
          <p class="muted">
            There are no clips yet. Plan it stage by stage, as a film is made: the story, then the cast, then the look, then the shots - each one looked at and
            changed before the next is built on it. All of it is the language model; nothing is rendered before you ask on this timeline.
          </p>
          <p class="muted">In the terminal: {{ project.command }} --until=story|cast|look</p>
        </template>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.ishots {
  margin-top: var(--space-2);
}
.ishots [aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
}
button.icast-chip {
  cursor: pointer;
  color: inherit;
}
</style>
