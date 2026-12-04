import type {FinishAsk, FinishView, PostworkView, ProjectKind, RunRequest} from '../../../../shared/workspace'

export const LOOKS = [
  ['none', 'None'],
  ['film', 'Film'],
  ['warm', 'Warm'],
  ['cool', 'Cool'],
  ['teal-orange', 'Teal and orange'],
  ['black-white', 'Black and white'],
] as const

/** The sliders of the colour: field, label, lowest, highest, step. */
export const SLIDERS = [
  ['exposure', 'Exposure (stops)', -2, 2, 0.1],
  ['contrast', 'Contrast', 0.5, 1.5, 0.01],
  ['saturation', 'Saturation', 0, 2, 0.01],
  ['temperature', 'Temperature (cool - warm)', -1, 1, 0.05],
  ['vignette', 'Vignette', 0, 1, 0.05],
  ['sharpen', 'Sharpen', 0, 1, 0.05],
  ['grain', 'Grain', 0, 30, 1],
] as const

export function newFinish(view: FinishView, postwork: Pick<PostworkView, 'mix'>, kind: ProjectKind) {
  const mix = postwork.mix
  return {
    ...view.picture,
    matchColour: view.picture.colorMatch > 0,
    musicVolume: mix.musicVolume,
    clipVolume: mix.clipVolume < 0 ? (kind === 'film' ? 1 : 0) : mix.clipVolume,
    music: mix.music,
    musicOffset: mix.musicOffset,
    fadeIn: mix.fadeIn,
    fadeOut: mix.fadeOut,
    duck: mix.duck,
    sounds: mix.sounds.join('\n'),
  }
}
export type FinishDraft = ReturnType<typeof newFinish>

/** The colour as the page asks it - for the preview and the run. */
export function colourAsk(draft: FinishDraft, kind: ProjectKind): FinishAsk {
  return {
    look: draft.look,
    lut: draft.lut.trim(),
    exposure: draft.exposure,
    contrast: draft.contrast,
    saturation: draft.saturation,
    temperature: draft.temperature,
    vignette: draft.vignette,
    sharpen: draft.sharpen,
    grain: draft.grain,
    // said only when it was switched: a project's own strength of the match stays as it is. A film matches its clips when it is joined
    ...(kind === 'music' && draft.matchColour !== draft.colorMatch > 0 ? {matchColour: draft.matchColour} : {}),
  }
}

export function finishRequest(draft: FinishDraft, kind: ProjectKind): RunRequest {
  return {
    type: 'finish',
    ...colourAsk(draft, kind),
    musicVolume: draft.musicVolume,
    clipVolume: draft.clipVolume,
    ...(kind === 'film' ? {music: draft.music.trim(), musicOffset: draft.musicOffset} : {}),
    fadeIn: draft.fadeIn,
    fadeOut: draft.fadeOut,
    duck: draft.duck,
    sounds: draft.sounds
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean),
  }
}
