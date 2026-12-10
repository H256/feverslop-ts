<script setup lang="ts">
import HelpTip from '../../components/HelpTip.vue'
import AppIcon from '../../components/AppIcon.vue'
import {computed, reactive, ref} from 'vue'
import type {DirectionEdit, DirectionSize} from '../../../../shared/direction'
import ResourceState from '../../components/ResourceState.vue'
import {clock, withNames} from '../../lib/format'
import ShotInstructions from './ShotInstructions.vue'
import ShotPeople from './ShotPeople.vue'
import type {ShotDirection} from './useShotDirection'

/**
 * The direction part of the shot panel (#1278): shot size and camera, the people by their faces, the direct edits, instructions with
 * the proposal inline as before and after. No dialog: the player stays in view while the shot is changed.
 */
const props = defineProps<{director: ShotDirection; face: (id: string) => string | undefined}>()
defineEmits<{card: [string]}>()
const d = reactive(props.director)
const SIZES: DirectionSize[] = ['wide', 'medium', 'close', 'extreme']
const CAMERAS = [
  'the camera holds still',
  'the camera pushes in slowly',
  'the camera pulls back slowly',
  'the camera drifts sideways',
  'the camera tilts up',
  'the camera follows',
]
const camera = ref('')
const setCamera = async () => {
  if (camera.value.trim() && (await d.set({camera: camera.value.trim()}))) camera.value = ''
}
const plain = (text: unknown) => (typeof text === 'string' ? withNames(text) : text)
const instructions = ref<InstanceType<typeof ShotInstructions>>()
const describeEdit = (e: DirectionEdit) =>
  e.brief
    ? `what happens: ${withNames(e.brief)}`
    : e.remove
      ? `${d.nameOf(e.remove)} out of the shot`
      : e.add
        ? `${d.nameOf(e.add)} into the shot`
        : e.camera
          ? `camera: ${e.camera}`
          : e.type
            ? `type: ${e.type}`
            : `size: ${e.size}`
const framing = computed(() => [d.data.framing, d.data.camera].filter(Boolean).map(plain).join(' · '))
</script>

<template>
  <div class="sdn" aria-label="Direction of the shot">
    <ResourceState :loading="d.loading" :error="d.error" :loaded="!!d.view" @retry="d.reload" />
    <template v-if="d.view">
      <template v-if="d.shot">
        <p class="muted">{{ framing }}</p>
        <p v-if="d.data.view" class="muted">{{ plain(d.data.view) }}</p>

        <div class="btn-row size" role="group" aria-label="Shot size">
          <span class="muted">Shot size</span>
          <button
            v-for="size in SIZES"
            :key="size"
            :class="['btn', 'mini', {primary: !d.film && d.data.size === size}]"
            :aria-pressed="d.data.size === size"
            :disabled="d.blocked"
            @click="d.sized(size)"
          >
            {{ size }}
          </button>
          <HelpTip id="Timeline/Shot size" />
        </div>
        <div class="btn-row size">
          <label class="muted" for="sdn-camera">Camera</label>
          <input id="sdn-camera" v-model="camera" type="text" list="sdn-cameras" placeholder="the camera holds still" @keydown.enter="setCamera" />
          <datalist id="sdn-cameras"><option v-for="c in CAMERAS" :key="c" :value="c" /></datalist>
          <button class="btn mini" :disabled="d.blocked || !camera.trim()" @click="setCamera">Set</button>
          <HelpTip id="Timeline/Camera" />
        </div>

        <h3>In the picture</h3>
        <ShotPeople
          :key="d.shot.id"
          :shot="d.shot"
          :view="d.view"
          :blocked="d.blocked"
          :name="d.nameOf"
          :face="face"
          :take-out="d.takeOut"
          :bring-in="d.bringIn"
          :rest="d.rest"
          :solo="d.solo"
          @instruct="instructions?.focusFor($event)"
          @card="$emit('card', $event)"
        />
        <p v-if="d.data.rest && plain(d.data.rest) !== 'none'" class="muted rest">Others: {{ plain(d.data.rest) }}</p>

        <section v-if="d.rests.length" class="list">
          <h3>Instrument pauses and solos set by hand</h3>
          <p class="muted">In input/rests.txt - the next plan run plans the shots again with them.</p>
          <div v-for="(r, n) in d.rests" :key="n" class="row">
            <span>{{ r.stem }} {{ clock(r.start) }}–{{ clock(r.end) }}{{ r.solo ? ' · solo' : '' }}</span
            ><button class="btn mini" :disabled="d.blocked" @click="d.unrest(r)"><AppIcon name="undo" />Remove</button>
          </div>
        </section>

        <section v-if="d.edits.length || d.issues.length" class="list">
          <h3>Direct edits</h3>
          <div v-for="e in d.edits" :key="e.id" class="row">
            <span>{{ describeEdit(e) }}</span
            ><button class="btn mini" :disabled="d.blocked" @click="d.unedit(e)"><AppIcon name="undo" />Undo</button>
          </div>
          <div v-for="(issue, n) in d.issues" :key="n" class="row sd-issue">
            <span>{{ issue.message }}</span>
            <button v-if="issue.mentions" class="btn mini" :disabled="d.blocked" @click="d.proposeAgain">
              {{ issue.idle ? 'Write them in' : 'Rewrite the words' }}
            </button>
          </div>
        </section>

        <ShotInstructions
          ref="instructions"
          :key="d.shot.id"
          :shot-id="d.shot.id"
          :shot="d.shot"
          :rules="d.rules"
          :blocked="d.blocked"
          :busy="d.busy"
          :write-ins="d.writeIns"
          :name="d.nameOf"
          :save="d.saveRule"
          @remove="d.removeRule"
          @propose="d.proposeAgain"
        />
      </template>
      <p v-else class="muted">This shot is not in the plan. Open Direction to see the shots there are.</p>
    </template>
  </div>
</template>

<style scoped>
/* class names of their own: .person and .notice are taken by the timeline's styles (workspace.css) */
.sdn {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.sdn p {
  margin: 0;
}
.size input {
  flex: 1;
  min-width: 0;
}
h3 {
  margin: 22px 0 8px;
  font-size: var(--text-s);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.size {
  margin-top: 14px;
  align-items: center;
}
.size > .muted {
  margin-right: 4px;
}
.rest {
  margin-top: 4px;
}
.list .row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 7px 0;
  border-top: 1px solid var(--line);
  line-height: 1.4;
}
.list .row:first-of-type {
  border-top: 0;
}
.list .row > span {
  flex: 1;
}
.sd-issue {
  color: var(--text);
  border-left: 3px solid var(--stale);
  padding-left: 10px;
  margin: 6px 0;
}
.list .row.sd-issue {
  border-top: 0;
  padding: 6px 0 6px 10px;
}
</style>
