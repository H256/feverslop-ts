export const REFINISH_PRESET_NAMES = ['grade', 'smooth', 'fullhd'] as const
export type RefinishPreset = (typeof REFINISH_PRESET_NAMES)[number]

export const REFINISH_UPSCALE_VALUES = ['none', 'refine', 'latent', 'model'] as const
export type RefinishUpscale = (typeof REFINISH_UPSCALE_VALUES)[number]
