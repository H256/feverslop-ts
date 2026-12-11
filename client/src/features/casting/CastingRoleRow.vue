<script setup lang="ts">
import AppIcon from '../../components/AppIcon.vue'
import CalloutBox from '../../components/CalloutBox.vue'
import {computed} from 'vue'
import {RouterLink} from 'vue-router'
import type {CastingRole} from '../../../../shared/workspace'
import MediaThumb from '../../components/MediaThumb.vue'
import NoticeList from '../../components/NoticeList.vue'
import {plural} from '../../lib/format'
import {useViewer} from '../../services/viewer'
import {useProject} from '../project/session'

/**
 * A role and who plays it, as a card: rendered in this project, or an asset of the library. A choice is asked for by the page. Where
 * the cast can shrink the role can be taken out - marked here (`out`), and saved by the page with whatever else is taken out.
 */
const props = defineProps<{role: CastingRole; options: string[]; removable: boolean; out?: boolean}>()
const emit = defineEmits<{choose: [value: string, select: HTMLSelectElement]; remove: []; putBack: []; take: []; replace: []}>()
const {roots, project, root} = useProject()
const viewer = useViewer()
const own = computed(() => `project:${props.role.id}`)
const value = computed(() => props.role.entry ?? own.value)
// an entry the library does not have (any more) is still shown as what casting.json says
const unknown = computed(() => props.role.entry && props.role.entry !== own.value && !props.options.some(id => `library:${id}` === props.role.entry))
const about = computed(() => (props.role.kind === 'character' ? props.role.role || 'Character' : 'Place'))
</script>

<template>
  <article :class="['role', {out}]">
    <MediaThumb
      :media="role.picture"
      :roots="roots"
      cls=""
      :style="role.picture ? {cursor: 'zoom-in'} : undefined"
      @click="role.picture && viewer.open(role.picture, roots, role.name, role.id)"
    />
    <div class="player">
      <div>
        <b>{{ role.name }}</b> <span class="muted">{{ role.id }}</span>
        <RouterLink
          v-if="role.kind === 'character' && !out"
          class="link u-ml-2"
          :to="{path: `${root}/`, query: {card: role.id}}"
          :aria-label="`Character card of ${role.name}`"
          >Card</RouterLink
        >
      </div>
      <div class="muted about" :title="about">{{ about }}</div>
      <div v-if="role.prop" data-prop>
        <span class="muted">Prop:</span> {{ role.prop }}<span v-if="role.propPlace" class="muted"> · stands in {{ role.propPlace }}</span>
      </div>
      <div class="muted">{{ plural(role.clips.length, 'clip') }}<template v-if="!role.picture"> · no picture yet</template></div>
      <CalloutBox v-if="out" kind="warn" as="div">{{
        project.kind === 'film' ? 'Out of the screenplay told anew.' : 'Out of the cast when saved.'
      }}</CalloutBox>
      <CalloutBox v-else-if="role.libraryId && !role.copied" kind="warn" as="div">Not copied yet: the next run takes it from the library.</CalloutBox>
      <NoticeList v-if="!out" :errors="role.errors" :warnings="role.warnings" />
    </div>
    <div class="choice">
      <template v-if="out">
        <button class="btn" :aria-label="`Put back ${role.name}`" :title="`Keep ${role.name} in the cast`" @click="emit('putBack')">
          <AppIcon name="undo" />Put back
        </button>
      </template>
      <template v-else>
        <select
          :aria-label="`Who plays ${role.name}`"
          :value="value"
          @change="emit('choose', ($event.target as HTMLSelectElement).value, $event.target as HTMLSelectElement)"
        >
          <option :value="own">Rendered in this project</option>
          <option v-for="id in options" :key="id" :value="`library:${id}`">library: {{ id }}</option>
          <option v-if="unknown" :value="role.entry">{{ role.entry }}</option>
        </select>
        <button
          v-if="project.kind === 'music'"
          class="link"
          :aria-label="`${role.name} from another project`"
          title="Take over a finished character or place of another music video - its picture and its whole reference sheet: bun run import-asset"
          @click="emit('take')"
        >
          From another project…
        </button>
        <button
          v-if="role.kind === 'character'"
          class="link"
          :aria-label="`Replace the picture of ${role.name}`"
          title="A picture of your own for this character, in what is planned: bun run replace-character - what it would do is shown first"
          @click="emit('replace')"
        >
          Replace in what is planned…
        </button>
        <button
          v-if="removable"
          class="btn danger"
          :aria-label="`Remove ${role.name}`"
          :title="
            project.kind === 'film'
              ? 'Out of the film: the screenplay is told anew without them, as a proposal. Asked for with the bar below'
              : role.kind === 'character'
                ? 'Out of the cast: the beats and shots are planned without them. Saved with the bar below'
                : 'Out of the cast: the beats are planned without it. Saved with the bar below'
          "
          @click="emit('remove')"
        >
          <AppIcon name="remove" />Remove
        </button>
      </template>
    </div>
  </article>
</template>
