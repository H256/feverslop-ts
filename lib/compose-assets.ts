import type {PropStem} from './project.ts'
import {sequenceSheetDir, sheetFrame} from './sequenceSheet.ts'

// Asset paths, relative to the project folder. The pictures are placeholders -
// generate them from the Krea 2 prompts (output/assets.json) and drop them in these paths
export const pictureAsset = (kind: 'character' | 'location' | 'prop', id: string) => `assets/${kind}s/${id}.png`
// one view of a location's reference sheet - the frame the sheet's panel was made from, not a crop of the small panel
export const locationViewAsset = (id: string, view: number) => sheetFrame(sequenceSheetDir('location', id), view)
// one reference image per member of a group character, instead of the single shared id - see computeMemberCounts
export const groupMemberId = (characterId: string, member: number) => `${characterId}-v${member}`

export const boundaryFrameAsset = (clipId: string, which: 'ff' | 'lf') => `assets/clips/${clipId}_${which}.png`
// one file per stem per clip, e.g. output/audio/slot-006.guitar.wav - a clip can have anywhere from 1 to
// MAX_REF_AUDIOS tracks, not a fixed Audio 1/Audio 2, so this isn't a fixed pair of names any more
export const trackAsset = (clipId: string, stem: string) => `output/audio/${clipId}.${stem}.wav`

// a track mixed of several instrument stems (more players heard in a clip than ref_audio slots): its name, the same for the
// same stems in any order - also the file it is mixed into (stems/<name>.wav, lib/music.ts mixStems)
export type MixStem = `mix-${string}`
export const mixStem = (stems: PropStem[]): MixStem => `mix-${[...stems].sort().join('-')}`
