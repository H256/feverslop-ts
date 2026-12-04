<script setup lang="ts">
import {reactive, ref, shallowRef} from 'vue'
import AppIcon from '../../components/AppIcon.vue'
import CalloutBox from '../../components/CalloutBox.vue'
import FormField from '../../components/FormField.vue'
import PanelCard from '../../components/PanelCard.vue'
import {errorText} from '../../lib/format'
import {useProject} from '../project/session'
import {colourAsk, finishRequest, LOOKS, newFinish, SLIDERS} from './finishForm'

/**
 * Colour and sound of the finished video (#1274): `bun run finish`, ffmpeg only - no clip is rendered. What is asked is kept in
 * the project. The preview is one frame of the final video before and after.
 */
const {project, api, start} = useProject()
const {postwork, kind} = project.value
const draft = reactive(newFinish(postwork.finish!, postwork, kind))
const at = ref<number>()
const still = shallowRef<{before: string; after: string; at: number; seconds: number}>()
const failed = ref('')
const asking = ref(false)

const preview = async () => {
  asking.value = true
  failed.value = ''
  try {
    still.value = await api.finishStill({...colourAsk(draft, kind), ...(at.value === undefined ? {} : {at: at.value})})
    at.value = Math.round(still.value.at)
  } catch (e) {
    failed.value = errorText(e)
  } finally {
    asking.value = false
  }
}
const ready = () => project.value.finals.some(f => f.file === `${project.value.id}.mp4`)
</script>

<template>
  <PanelCard title="Colour" note="Applied to the final video with ffmpeg - no clip is rendered again.">
    <div class="u-row">
      <FormField label="Look">
        <select v-model="draft.look">
          <option v-for="[value, label] in LOOKS" :key="value" :value="value">{{ label }}</option>
        </select>
      </FormField>
      <FormField label="Own LUT (.cube, path)"><input v-model="draft.lut" type="text" placeholder="input/my-look.cube" /></FormField>
    </div>
    <FormField v-if="kind === 'music'" label="Match the clips' colours to each other" check><input v-model="draft.matchColour" type="checkbox" /></FormField>
    <div class="fs-sliders">
      <FormField v-for="[field, label, min, max, step] in SLIDERS" :key="field" :label="`${label}: ${draft[field]}`">
        <input v-model.number="draft[field]" type="range" :min="min" :max="max" :step="step" />
      </FormField>
    </div>
    <div class="u-row fs-preview">
      <button type="button" class="btn" :disabled="asking || !ready()" @click="preview">Before and after</button>
      <FormField v-if="still" :label="`At second ${at} of ${Math.round(still.seconds)}`">
        <input v-model.number="at" type="range" min="0" :max="Math.floor(still.seconds)" step="1" @change="preview" />
      </FormField>
    </div>
    <CalloutBox v-if="failed" kind="warn">{{ failed }}</CalloutBox>
    <div v-if="still" class="fs-stills">
      <figure>
        <img :src="still.before" alt="The frame as it is" />
        <figcaption>Before</figcaption>
      </figure>
      <figure>
        <img :src="still.after" alt="The frame with the finish" />
        <figcaption>After{{ kind === 'music' && draft.matchColour ? ' (without the colour match)' : '' }}</figcaption>
      </figure>
    </div>
  </PanelCard>

  <PanelCard
    title="Sound"
    :note="kind === 'music' ? 'The song is the clock: its timing never moves.' : 'The sound of the clips, and music of your own under it.'"
  >
    <div class="u-row">
      <FormField :label="kind === 'music' ? 'Song volume (1 = as it is)' : 'Music volume'"
        ><input v-model.number="draft.musicVolume" type="number" min="0" max="4" step="0.05"
      /></FormField>
      <FormField :label="kind === 'music' ? 'Clip sound under the song (0 = none)' : 'Clip sound'"
        ><input v-model.number="draft.clipVolume" type="number" min="0" max="4" step="0.05"
      /></FormField>
    </div>
    <div v-if="kind === 'film'" class="u-row">
      <FormField label="Music file (path)"><input v-model="draft.music" type="text" placeholder="input/score.mp3" /></FormField>
      <FormField label="Begins at second"><input v-model.number="draft.musicOffset" type="number" min="0" step="0.5" /></FormField>
    </div>
    <div class="u-row">
      <FormField label="Fade in (seconds)"><input v-model.number="draft.fadeIn" type="number" min="0" max="60" step="0.5" /></FormField>
      <FormField label="Fade out (seconds)"><input v-model.number="draft.fadeOut" type="number" min="0" max="60" step="0.5" /></FormField>
    </div>
    <FormField label="Extra sounds, one per line: file@second or file@second@volume">
      <textarea v-model="draft.sounds" rows="2" placeholder="input/bell.wav@12.5" />
    </FormField>
    <FormField :label="kind === 'music' ? 'Song quieter under the extra sounds (ducking)' : 'Music quieter under the clips\' sound (ducking)'" check
      ><input v-model="draft.duck" type="checkbox"
    /></FormField>
    <template #foot>
      <button type="button" class="btn primary" :disabled="!ready()" @click="start(finishRequest(draft, kind))"><AppIcon name="save" />Finish the video</button>
      <span class="muted fs-note">Writes {{ project.id }}-finished.mp4 and keeps these settings: a new final video gets them too. Minutes on the CPU.</span>
    </template>
  </PanelCard>
</template>

<style scoped>
.fs-sliders {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--space-2) var(--space-3);
}
.fs-sliders input,
.fs-preview input[type='range'] {
  width: 100%;
}
.fs-preview {
  align-items: flex-end;
}
.fs-stills {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.fs-stills figure {
  margin: 0;
}
.fs-stills img {
  width: 100%;
  border-radius: var(--radius-s);
  display: block;
}
.fs-stills figcaption,
.fs-note {
  color: var(--muted);
  font-size: var(--text-s);
}
</style>
