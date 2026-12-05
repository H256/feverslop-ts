/** Filename endings appended by post-work video commands. */
export const POSTWORK_STEP_ENDINGS = {label: 'labeled', credits: 'credits', intro: 'intro'} as const
export const PUBLISHED_ENDING = 'published'
export const POSTWORK_ENDING_NAMES = [...Object.values(POSTWORK_STEP_ENDINGS), PUBLISHED_ENDING] as const
export type PostworkEnding = (typeof POSTWORK_ENDING_NAMES)[number]
