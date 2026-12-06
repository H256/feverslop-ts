import {boundaryFrameAsset, locationViewAsset, pictureAsset, trackAsset} from './compose-assets.ts'
import {buildAudio} from './compose-audio.ts'
import {buildPromptText} from './compose-prompt.ts'
import {buildShots, buildShotTexts, type ShotSequence} from './compose-shots.ts'
import {buildSubjects} from './compose-subjects.ts'
import {legacyNames} from './compose-text.ts'
import type {ClipRequest, Input} from './compose.ts'
import {CONTEXT_SETTLE, formatTimestamp, FPS, frameAt, round} from './frames.ts'
import {type ShotPlan, type Slot, type StoryBeat} from './project.ts'
import {replaceTokens} from './refs.ts'
import {escapeRegExp} from './shot-plan.ts'

// Builds MiniMax H3 full-reference (ref2v) requests deterministically from the project data.
// Format: https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md

interface CompositionContext {
    input: Input
    beatTokens: boolean
    idsIn: (text: string, tokens: boolean) => string[]
    memberCounts: Record<string, number>
    cutsOf: Map<string, number[]>
    fixedCuts: Map<string, number[]>
}

export interface ClipContext {
    slot: Slot
    beat: StoryBeat
    moments: string[]
    flatShotMoments: ShotPlan[] | undefined
    state: string[]
    opensScene: boolean
    startsFrom: string | undefined
    staging: string | undefined
    locationView: number | undefined
    planTokens: boolean
}

export class ClipBuilder {
    // Blocking and camera state are shared across the whole song.
    private readonly shotSequence: ShotSequence = {
        blockingCursor: 0,
        cameraCursor: {low: 0, mid: 0, high: 0},
    }

    constructor(private readonly composition: CompositionContext) {}

    build({slot, beat, moments, flatShotMoments, state, opensScene, startsFrom, staging, locationView, planTokens}: ClipContext): ClipRequest {
        const {input, beatTokens, idsIn, memberCounts, cutsOf, fixedCuts} = this.composition
        const shotSequence = this.shotSequence
        const {
            characters,
            locations,
            characterDescriptions,
            characterDescriptionVariants,
            locationDescriptions,
            locationAnchors,
            locationLayouts,
            lookBrief,
            language,
            singing,
            propActivity,
            stemsAvailable,
            pinStartFrame,
            contextFrames,
        } = input
        const location = locations.find(l => l.id === beat.locationId)

        const placeLayout = location && locationLayouts?.[location.id]?.layout
        const placeSet = location ? locationLayouts?.[location.id]?.set : undefined

        const clipSubjects = buildSubjects({
            slot,
            beat,
            location,
            startsFrom,
            staging,
            state,
            flatShotMoments,
            planTokens,
            beatTokens,
            idsIn,
            memberCounts,
            characters,
            characterDescriptions,
            characterDescriptionVariants,
            locationDescriptions,
            pinStartFrame,
            propActivity,
            props: input.props,
            singing,
            lyricsTiming: input.lyricsTiming,
        })
        const {dropped, droppedProps, subjects, castSubjects, speakerOf, vocals, performing, shotIds, namesOnlyCast} = clipSubjects
        // the last frame of the previous clip, after the subjects' pictures: a standalone <Picture N>, the first frame of [Shot 1]
        // Pinned: the frame is the video's real first frame, no longer a picture of its own. Given as a reference
        // picture as well, the model blended the same image in a second time, shifted - a ghost double of the
        // people and displaced wall patches that grew over the clip - so then the prompt only says that the
        // shot goes on from its first frame, without a `<Picture N>` to point at
        const framePicture = startsFrom && !pinStartFrame ? `<Picture ${subjects.length + 1}>` : undefined
        const pinnedFrame = startsFrom !== undefined && pinStartFrame === true

        const clipAudio = buildAudio({slot, propActivity, stemsAvailable, clipSubjects})
        const {tracks, vocalsTrack} = clipAudio

        // with context frames the video starts that much earlier: the frames of the clip before, then this clip's own time
        const lead = startsFrom && contextFrames ? (contextFrames + CONTEXT_SETTLE) / FPS : 0
        // a line that starts a moment before the clip is sung from its start - never at a time before it ("-1:59.998", #968)
        const clipTime = (t: number) => formatTimestamp(Math.max(0, t + lead))
        const duration = round(slot.end - slot.start + lead)
        // a character of the clip becomes its <Subject N>, anybody else their plain name: from the {Name} tokens of the text,
        // or - in a beat or plan from before them - from the name or id ("Der Mann", "der-mann") written in it
        // a name the planner wrote without its braces ("keeping Elias centred" in a camera line) is the same person: the label too
        // (#824) - the name as the cast spells it, a whole word, the case kept, so that a name that is also a word is not hit
        const bareNames = (text: string) =>
            castSubjects.reduce((t, s) => t.replace(new RegExp(`(?<![\\w{])${escapeRegExp(s.name)}(?![\\w}])`, 'g'), s.label), text)
        const withLabels = (text: string, tokens: boolean) =>
            tokens
                ? bareNames(replaceTokens(text, characters, c => castSubjects.find(s => s.id === c.id)?.label ?? c.name))
                : castSubjects.reduce((t, s) => t.replace(legacyNames(s), s.label), text)

        const clipShots = buildShots({
            slot,
            beat,
            moments,
            flatShotMoments,
            opensScene,
            startsFrom,
            planTokens,
            beatTokens,
            idsIn,
            withLabels,
            clipSubjects,
            shotSequence,
            initialCuts: cutsOf.get(slot.id)!,
            fixedCuts: fixedCuts.get(slot.id),
            duration,
            bpm: input.music.bpm,
            vocalPeaks: input.vocalPeaks,
        })
        const {shots} = clipShots
        const shotTexts = buildShotTexts({
            slot,
            planTokens,
            placeSet,
            framePicture,
            vocalsTrack,
            duration,
            clipTime,
            namesOnlyCast,
            withLabels,
            bareNames,
            clipSubjects,
            clipShots,
            clipPrompt: input.clipPrompt,
            locationAnchors,
            language,
            singing,
            propActivity,
        })

        const prompt = buildPromptText({
            slot,
            beat,
            flatShotMoments,
            state,
            opensScene,
            startsFrom,
            staging,
            planTokens,
            beatTokens,
            location,
            shotIds,
            placeLayout,
            placeSet,
            framePicture,
            pinnedFrame,
            lead,
            duration,
            namesOnlyCast,
            withLabels,
            clipSubjects,
            clipAudio,
            shots,
            shotTexts,
            clipPrompt: input.clipPrompt,
            lookBrief,
            singing,
            propActivity,
        })

        return {
            id: slot.id,
            index: slot.index,
            start: slot.start,
            end: slot.end,
            duration,
            frameStart: frameAt(slot.start),
            frames: frameAt(slot.end) - frameAt(slot.start),
            section: slot.section,
            beatId: beat.id,
            ...(startsFrom ? {startsFrom} : {}),
            ...(dropped.length ? {dropped} : {}),
            ...(droppedProps.length ? {droppedProps} : {}),
            shots: shots.map(({focus, singers, moment, starting, continuing, ...shot}) => shot),
            ...(performing
                ? {
                      vocals: vocals.map(v => ({
                          at: v.start,
                          end: v.end,
                          line: v.line,
                          text: v.text,
                          singers: v.singers.map(s => ({id: s.id, subject: s.label, speaker: speakerOf(s.id)})),
                      })),
                  }
                : {}),
            assets: {
                // pictureId was resolved once in buildSubjects, together with the description bound to it - see the
                // comment there for why they have to be resolved as one pair, not separately
                pictures: [
                    ...subjects.map(s => ({
                        label: s.picture,
                        file:
                            s.kind === 'location' && locationView !== undefined && locationView >= 0
                                ? locationViewAsset(s.pictureId, locationView)
                                : pictureAsset(s.kind, s.pictureId),
                        subject: s.label,
                        kind: s.kind,
                        id: s.id,
                        name: s.name,
                        description: s.description,
                    })),
                    ...(startsFrom
                        ? [
                              {
                                  label: `<Picture ${subjects.length + 1}>`,
                                  file: boundaryFrameAsset(startsFrom, 'lf'),
                                  subject: '',
                                  kind: 'frame' as const,
                                  id: startsFrom,
                                  name: `last frame of ${startsFrom}`,
                                  description: '',
                              },
                          ]
                        : []),
                ],
                // one whole-clip-length file per track, cut from that stem alone - see the Track comment above
                audio: tracks.map(t => ({
                    label: t.label,
                    file: trackAsset(slot.id, t.stem),
                    songStart: slot.start,
                    songEnd: slot.end,
                    stem: t.stem,
                    ...(t.parts ? {mix: t.parts.map(p => p.stem)} : {}),
                })),
            },
            prompt,
        }
    }
}
