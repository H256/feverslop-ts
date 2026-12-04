<script setup lang="ts">
import {computed} from 'vue'
import {RouterLink} from 'vue-router'
import type {EditorReference} from '../../../../../shared/workspace'
import {clock, withNames} from '../../../lib/format'
import {useResource} from '../../../composables/useResource'
import {useProject} from '../../project/session'
import ReferenceDetail from '../../references/ReferenceDetail.vue'
import {useTimeline} from '../context'

/**
 * One character in one place (#1278): who they are (casting), their look text, their reference pictures with everything that can be
 * done with them, and what they sing or say. Reached from any face on the timeline; the pages it comes from are one link away.
 */
const props = defineProps<{id: string; references: EditorReference[]}>()
const emit = defineEmits<{changed: []; close: []}>()
const {api} = useProject()
const {session, project, fresh, playback} = useTimeline()
const film = computed(() => project.value.kind === 'film')
const casting = useResource(signal => api.casting(signal))
const look = useResource(signal => api.look(signal))
const singing = useResource(async signal => (project.value.kind === 'film' ? null : (await api.singing(signal)).singing))

const own = computed(() => props.references.filter(r => r.id === props.id || r.look?.base === props.id))
const role = computed(() => casting.data.value?.roles.find(r => r.kind === 'character' && r.id === props.id))
const element = computed(() => look.data.value?.characters.find(c => c.id === props.id))
const name = computed(() => role.value?.name ?? element.value?.name ?? own.value[0]?.name ?? props.id)
const lines = computed(() => {
  if (film.value) return project.value.clips.flatMap(c => c.lines.filter(l => l.who === name.value).map(l => ({at: c.start + l.at, text: l.text, clip: c.id})))
  return (singing.data.value?.lines ?? [])
    .filter(l => !l.off && (l.singers.includes(props.id) || l.parts?.some(p => p.singers.includes(props.id))))
    .map(l => ({at: l.start, text: l.text, clip: project.value.clips.find(c => l.start !== undefined && c.start <= l.start && l.start < c.end)?.id}))
})
</script>

<template>
  <div class="chcard" :aria-label="`Character card of ${name}`" role="region">
    <div class="btn-row">
      <button class="btn mini" @click="emit('close')">Back to the shot</button>
    </div>
    <h2>{{ name }}</h2>
    <div class="section">
      <h3>Who</h3>
      <p v-if="role?.role">{{ withNames(role.role) }}</p>
      <p class="muted">{{ role?.libraryId ? `Played by library:${role.libraryId}` : 'Made for this project' }}</p>
      <p v-for="warning in [...(role?.errors ?? []), ...(role?.warnings ?? [])]" :key="warning" class="muted">{{ warning }}</p>
      <RouterLink class="link" :to="`${session.root}/casting`">Change who plays them (Casting)</RouterLink>
    </div>
    <div class="section">
      <h3>Look</h3>
      <p>{{ element?.description || element?.look || own[0]?.description || 'No look yet' }}</p>
      <RouterLink class="link" :to="`${session.root}/look`">Change the text (Look)</RouterLink>
    </div>
    <div v-for="reference in own" :key="reference.id" class="section">
      <h3>{{ reference.look ? 'Another look' : 'Reference picture' }}</h3>
      <ReferenceDetail :reference="reference" :fresh="fresh.pictures[reference.id]" @changed="emit('changed')" />
    </div>
    <p v-if="!own.length" class="muted">No reference picture yet.</p>
    <div class="section">
      <h3>{{ film ? 'Dialogue' : 'Sings' }}</h3>
      <p v-if="!lines.length" class="muted">{{ film ? 'Says nothing in the clips.' : 'Sings no line.' }}</p>
      <div v-for="(line, n) in lines" :key="n" class="line">
        <time class="num">{{ line.at === undefined ? '' : clock(line.at) }}</time>
        <button v-if="line.at !== undefined" type="button" class="link" @click="playback.seek(line.at)">{{ line.text }}</button>
        <span v-else>{{ line.text }}</span>
      </div>
      <RouterLink v-if="project.sings" class="link" :to="`${session.root}/singers`">Change singers</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.chcard h2 {
  margin: var(--space-2) 0 0;
  font-size: var(--text-l);
}
</style>
