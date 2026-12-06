import {MAX_REFERENCE_IMAGES} from '../comfy/helpers.ts'
import {boundaryFrameAsset, locationViewAsset, pictureAsset, trackAsset, type MixStem} from './compose-assets.ts'
import {buildAudio, type Part, type Track} from './compose-audio.ts'
import {buildShots, buildShotTexts, idlePropPoses, idlePropPosesDefault, type ShotSequence} from './compose-shots.ts'
import {buildSubjects} from './compose-subjects.ts'
import {joinAnd, layoutLine, legacyNames, playedFrom, styleOpening, the} from './compose-text.ts'
import {isActive} from './compose-timing.ts'
import type {ClipRequest, Input} from './compose.ts'
import {CONTEXT_SETTLE, formatTimestamp, FPS, frameAt, round} from './frames.ts'
import {type PropStem, type ShotPlan, type Slot, type StoryBeat} from './project.ts'
import {replaceTokens} from './refs.ts'
import {escapeRegExp} from './shot-plan.ts'
import {splitBySinger} from './singing-parts.ts'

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

        // performance mode: the parts of lines sung in this clip, each with its singer(s) - split where a singer changes within a line
        const lineOf = new Map(singing?.lines.map(l => [l.line, l]))
        const performed =
            singing && slot.vocals
                ? slot.vocals
                      .flatMap(v => splitBySinger(v, slot.start, lineOf.get(v.line), input.lyricsTiming, singing.singers))
                      .map(({singers, ...v}) => ({...v, singerIds: singers.filter(id => characters.some(c => c.id === id))}))
                      .filter(v => v.singerIds.length)
                : []
        // the singers are always on screen, first, in the order they sing - even if the beat forgot them
        const singerIds = [...new Set(performed.flatMap(v => v.singerIds))]
        // a clip has only the people of its own shots as references - a piece of a fight clip as any other: fewer pictures,
        // nobody to strike by mistake. The whole cast of the beat gave a clip of a band's drummer and singer all four players
        // and their instruments: the singer came out at the drum kit. A plan whose shots don't say who they show (from before
        // shot people) keeps the beat's cast, as does one that shows nobody at all
        const inShots =
            flatShotMoments?.length && (slot.micro || flatShotMoments.every(s => Array.isArray(s.characters)))
                ? new Set(flatShotMoments.flatMap(s => s.characters ?? []))
                : undefined
        const shotIds = inShots && (slot.micro || inShots.size > 0) ? inShots : undefined
        // a shot plan can stage a character the beat's own list forgot: named in the prompt without a picture, the video
        // model invents one - so whoever a shot shows is in the cast, with the picture made for them
        const plannedIds = flatShotMoments?.flatMap(s => s.characters ?? []) ?? []
        // the same goes for the layout of the place and the continuity facts: "Runa and Floki sit at the fire" with no picture
        // for them drew two more copies of the singer. A character the text names is in the clip, with its picture
        const namedIds = shotIds ? [] : [...new Set([...idsIn(staging ?? '', planTokens), ...state.flatMap(fact => idsIn(fact, beatTokens))])]
        const wanted = [
            ...singerIds,
            ...[...beat.characterIds, ...plannedIds, ...namedIds].filter(id => !singerIds.includes(id) && (!shotIds || shotIds.size === 0 || shotIds.has(id))),
        ]
            .filter((id, n, all) => all.indexOf(id) === n)
            .map(id => characters.find(c => c.id === id))
            .filter(c => c !== undefined)
        // the workflow takes MAX_REFERENCE_IMAGES pictures: whoever does not fit has no picture in this clip - said in the request
        const cast = wanted.slice(0, MAX_REFERENCE_IMAGES - (location ? 1 : 0) - (startsFrom && !pinStartFrame ? 1 : 0))
        const dropped = wanted.slice(cast.length).map(c => c.id)
        // a clip of its shots' people names nobody else: the model fills a name it has no picture for with a copy of one it has
        const namesOnlyCast = (text: string, tokens: boolean) => !shotIds || idsIn(text, tokens).every(id => cast.some(c => c.id === id))
        const placeLayout = location && locationLayouts?.[location.id]?.layout
        const placeSet = location ? locationLayouts?.[location.id]?.set : undefined

        const clipSubjects = buildSubjects({
            slot,
            beat,
            location,
            startsFrom,
            cast,
            memberCounts,
            performed,
            singerIds,
            characterDescriptions,
            characterDescriptionVariants,
            locationDescriptions,
            pinStartFrame,
            propActivity,
            props: input.props,
        })
        const {droppedProps, subjects, locationSubject, castSubjects, propSubjects, singerSubjects, speakerOf, voice, vocals, performing, voices} = clipSubjects
        // the last frame of the previous clip, after the subjects' pictures: a standalone <Picture N>, the first frame of [Shot 1]
        // Pinned: the frame is the video's real first frame, no longer a picture of its own. Given as a reference
        // picture as well, the model blended the same image in a second time, shifted - a ghost double of the
        // people and displaced wall patches that grew over the clip - so then the prompt only says that the
        // shot goes on from its first frame, without a `<Picture N>` to point at
        const framePicture = startsFrom && !pinStartFrame ? `<Picture ${subjects.length + 1}>` : undefined
        const pinnedFrame = startsFrom !== undefined && pinStartFrame === true

        const clipAudio = buildAudio({slot, propActivity, stemsAvailable, singerIds, plannedIds, clipSubjects})
        const {tracks, anchorTrack, vocalsTrack, vocalsWindow, instrumentSpans} = clipAudio

        // "from 02:40.287 to 02:42.650 and from 02:46.450 to 02:48.229", and the same as "02:40.287-02:42.650 and 02:46.450-02:48.229"
        const spanText = (spans: {start: number; end: number}[]) =>
            spans.map(r => `from ${formatTimestamp(r.start)} to ${formatTimestamp(r.end)}`).join(' and ')
        const spanRanges = (spans: {start: number; end: number}[]) => spans.map(r => `${formatTimestamp(r.start)}-${formatTimestamp(r.end)}`).join(' and ')
        const stillText = (spans: {start: number; end: number}[]) => (spans.length > 1 ? 'between and outside these spans' : 'outside that span')

        // Shots: more cuts with more energy, cut on downbeats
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

        function buildPromptText() {
            const appearsIn = (label: string) =>
                shots
                    .filter(s => s.subjects.includes(label))
                    .map(s => s.label)
                    .join(', ')
            const songPosition = `${formatTimestamp(slot.start)} to ${formatTimestamp(slot.end)} of the song`
            const seconds = String(Math.round(duration * 10) / 10)
            const stemName: Record<Exclude<Track['stem'], MixStem>, string> = {
                drums: 'drum',
                vocals: 'vocal',
                bass: 'bass',
                guitar: 'guitar',
                piano: 'piano',
                other: 'instrumental',
                song: 'full mix',
            }
            // a mixed track: who plays which of its stems, and in which span of the song
            const playersOf = (p: Part) => joinAnd(p.subjects.map(s => s.label))
            const partSpans = (parts: Part[]) =>
                parts.flatMap(p => {
                    const spans = instrumentSpans(p.stem)
                    return spans ? [`${playersOf(p)} ${spanText(spans)}`] : []
                })
            // the drummer's own spans, as for any other player - the drum track is there for the cuts in any case
            const drumSpans = (t: Track) => (t.subjects.length ? instrumentSpans('drums') : undefined)
            // beat.summary is written once for the whole scene and often describes how it opens (a character
            // arriving, emerging, appearing) - correct for the first clip of the scene, but repeating it verbatim
            // in later clips of the same scene tells the model everyone re-enters/re-appears each time, which
            // reads as the subjects vanishing and popping back in mid-scene. Only the opening clip gets it as-is.
            // a piece of a fight clip tells what ITS shot does: the beat's summary names everybody ("seven hammers against a
            // dozen orcs"), and the video model fills the people it has no picture for with copies of the ones it has
            // a clip nobody sings in does not open on a beat summary that has someone sing (#755): the intro of a verse beat got
            // "sings while walking forward", and the model turned the walker seen from behind to the lens - its first shot says it instead
            const silentOpening = opensScene && !vocals.length && castSubjects.some(s => singing?.singers.includes(s.id))
            // compact (#824): the summary is the first shot's action - the beat's summary told the same in other words, and differed
            // a beat summary naming people the clip has no picture for is not its opening either: the first shot's action is
            const sceneClause =
                (slot.micro || silentOpening || input.clipPrompt === 'compact' || !namesOnlyCast(beat.summary, beatTokens)) && flatShotMoments?.[0]?.action
                    ? withLabels(flatShotMoments[0].action, planTokens)
                    : opensScene
                      ? withLabels(beat.summary, beatTokens)
                      : !startsFrom
                        ? `The scene goes on at the same time and place, after a cut: ${castSubjects.length ? `${joinAnd(castSubjects.map(s => s.label))} ${castSubjects.length > 1 ? 'are' : 'is'}` : 'everything is'} already present${locationSubject ? ` in ${locationSubject.label}` : ''} from the very first frame.`
                        : `The scene continues directly from the previous clip, at the same time and place: ${castSubjects.length ? `${joinAnd(castSubjects.map(s => s.label))} ${castSubjects.length > 1 ? 'are' : 'is'}` : 'everything is'} already present and mid-action${locationSubject ? ` in ${locationSubject.label}` : ''} from the very first frame.${lead ? ` Its first ${lead.toFixed(2)} seconds are the end of the previous clip, given as its frames: the picture, the people and their movement go on from them in one continuous take, and [Shot 1] continues from there.` : ''}${framePicture ? ` The video begins on ${framePicture} and goes on from it in one continuous take.` : pinnedFrame ? ' The video begins on the frame the previous clip ended on and goes on from it in one continuous take.' : ''}`
            // reference-to-video models default to fading/popping subjects in over the first second unless told
            // otherwise. beat.summary is free to describe a genuine entrance (a rider appears on the horizon, a
            // ghost materializes) when the story calls for it - but most opening clips just start a new beat/shot
            // in the same ongoing performance, with no entrance word in the summary, and still need telling that
            // frame 1 already shows everyone. Continuation clips (sceneClause above) already say this explicitly.
            // beat.entrance is the planner's own reading of the summary (a beat of an older project has none: everybody is there)
            // with the people of the shots only, "everyone from the very first frame" put the one of [Shot 2] into [Shot 1] as well
            const alreadyPresentNote =
                opensScene && beat.entrance !== true
                    ? shotIds && shots.length > 1
                        ? 'Each listed subject is already fully visible, in position and mid-action, from the first frame of the shots it appears in - unless a shot below explicitly describes it entering, arriving or emerging.'
                        : 'Every listed subject is already fully visible, in position and mid-action, starting from the very first frame - unless a shot below explicitly describes a subject entering, arriving or emerging.'
                    : undefined

            // beat.summary is free story text and often describes the whole scene as an ongoing performance
            // ("the musicians are already playing") for flavor - true only for whoever's stem is actually
            // active in this exact clip. Left uncorrected, that claim outweighs the per-shot idle notes below
            // (see shotTexts) since it comes first. Only opensScene gets beat.summary verbatim, so only there
            // does this correction apply - affirmative phrasing throughout, same as idlePropPoses above.
            const idleAtOpen = opensScene
                ? castSubjects
                      .filter(
                          s =>
                              s.propStem &&
                              s.prop &&
                              propActivity?.[s.propStem]?.length &&
                              !isActive({start: slot.start, end: slot.end}, propActivity[s.propStem]!),
                      )
                      .map(s => `${s.label} ${(idlePropPoses[s.propStem!] ?? idlePropPosesDefault)[0]!(s.prop!, s.hands)}`)
                : []
            const sceneClauseFull = sceneClause + (idleAtOpen.length ? ` ${joinAnd(idleAtOpen)}.` : '')

            // subject_definitions line per track: what it is and, for an instrument/vocal track, who it drives
            const trackDefinition = (t: Track) =>
                t.stem === 'drums'
                    ? (() => {
                          const spans = drumSpans(t)
                          return `${t.label} is the isolated drum layer of the ${slot.section} section (${songPosition})${t.subjects.length ? `, the performance reference for ${joinAnd(t.subjects.map(s => s.label))}'s drumming` : ''} - used to time the cuts and blocking to the beat${t.subjects.length ? ' as well' : ''}${spans ? `; ${joinAnd(t.subjects.map(s => s.label))} only actually play${t.subjects.length > 1 ? '' : 's'} ${spanText(spans)} of the song, ${stillText(spans)} the drums are held still` : ''}.`
                      })()
                    : t.stem === 'song'
                      ? `${t.label} is the ${slot.section} section (${songPosition}) of the song's full mix - used to time the cuts and blocking to the beat.`
                      : t.stem === 'vocals'
                        ? `${t.label} is the isolated lead vocal of the ${slot.section} section (${songPosition}), the voice-timbre reference for ${voices} - but ${voices} only actually sings from ${formatTimestamp(vocalsWindow!.start)} to ${formatTimestamp(vocalsWindow!.end)} of the song; outside that span within ${t.label}, keep lips closed and still.`
                        : t.parts
                          ? (() => {
                                const spans = partSpans(t.parts)
                                return `${t.label} is the ${joinAnd(t.parts.map(p => stemName[p.stem]))} layers of the ${slot.section} section (${songPosition}), mixed into one track: the performance reference for ${joinAnd(t.parts.map(p => `${playersOf(p)} (the ${stemName[p.stem]})`))}${spans.length ? ` - but each only actually plays within their own spans of the song: ${spans.join('; ')}; outside them, that one keeps the instrument still` : ''}.`
                            })()
                          : (() => {
                                const spans = instrumentSpans(t.stem as PropStem)
                                return `${t.label} is the isolated ${stemName[t.stem as PropStem]} layer of the ${slot.section} section (${songPosition}), the performance reference for ${joinAnd(t.subjects.map(s => s.label))}${spans ? ` - but ${joinAnd(t.subjects.map(s => s.label))} only actually play${t.subjects.length > 1 ? '' : 's'} ${spanText(spans)} of the song; ${stillText(spans)} within ${t.label}, keep the instrument still` : ''}.`
                            })()
            // retention_analysis line per track
            const trackRetention = (t: Track) =>
                t.stem === 'drums'
                    ? t.subjects.length
                        ? (() => {
                              const spans = drumSpans(t)
                              return `${t.label}: partially_copy - its rhythm and hits drive the drumming motion of ${joinAnd(t.subjects.map(s => s.label))}${spans ? `, confined to ${spanRanges(spans)}; ${stillText(spans)} ${joinAnd(t.subjects.map(s => s.label))} keeps the drums still` : ''}; it also grounds the cut and blocking timing for the whole scene.`
                          })()
                        : `${t.label}: weak_reference - only grounds the cut and blocking timing for the whole scene.`
                    : t.stem === 'song'
                      ? `${t.label}: weak_reference - only grounds the cut and blocking timing for the whole scene.`
                      : t.stem === 'vocals'
                        ? `${t.label}: partially_copy - its timbre and phrasing drive the lip movements of ${voices}, confined to ${formatTimestamp(vocalsWindow!.start)}-${formatTimestamp(vocalsWindow!.end)}; elsewhere in the clip ${voices} keeps lips closed and still.`
                        : t.parts
                          ? `${t.label}: partially_copy - ${t.parts.map(p => `its ${stemName[p.stem]} drives the instrument motion of ${playersOf(p)}`).join(', ')}${partSpans(t.parts).length ? ', each confined to their own span' : ''}.`
                          : (() => {
                                const spans = instrumentSpans(t.stem as PropStem)
                                return `${t.label}: partially_copy - its timbre and playing pattern drive the instrument motion of ${joinAnd(t.subjects.map(s => s.label))}${spans ? `, confined to ${spanRanges(spans)}; ${stillText(spans)} ${joinAnd(t.subjects.map(s => s.label))} keeps the instrument still` : ''}.`
                            })()

            return [
                'subject_definitions:',
                ...subjects.map(s =>
                    s.kind === 'location'
                        ? `${s.label} is ${the(s.name)} environment in ${s.picture}: ${s.description}`.trim()
                        : s.kind === 'prop'
                          ? `${s.label} is ${the(s.name)} of ${s.owner}, the object in ${s.picture}, at the real size such an object has next to ${s.owner}: ${s.description}`.trim()
                          : s.companionOf
                            ? `${s.label} is another one of ${s.name} (the group ${s.companionOf}), the individual in ${s.picture}, clearly a different person from the others of the group; keep facial identity, build, hair, costume and colors from the picture, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                            : s.isGroup && s.companions.length
                              ? `${s.label} is ${s.name}, a group of ${s.count} different individuals (${s.label} is the one in ${s.picture}, ${joinAnd(s.companions.map(c => `${c} the one in ${c.replace('Subject', 'Picture')}`))}${s.count! > s.companions.length + 1 ? `; each of the others looks clearly different from these and from each other - another face, hair, build and clothing${s.others.length ? `; among the others are ${joinAnd(s.others)}` : ''}` : ''}; there are ${s.count} of them in all, never more); keep their build, skin, face, costume and colors from the pictures, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                              : // role ("plays warped rusted guitar behind the vocalist") describes behavior, not
                                // appearance - a subject definition that says a character "plays" something reads as a
                                // standing trait to the video model, and it keeps them miming that action even in shots
                                // that explicitly stage them as idle. Only look/identity belongs here; role stays out.
                                s.isGroup
                                ? // several individuals, not one: a group is never described as a single person
                                  `${s.label} is ${s.name}, a group of ${s.count && s.count > 1 ? `${s.count}` : 'several'}${s.alike ? '' : ' different individuals'} (${s.alike ? `every one of them looks like the one in ${s.picture}` : `${s.picture} shows one of them; each of the others looks clearly different from it and from each other - another face, hair, build and clothing - and they share only the general style of the group${s.others.length ? `; among the others are ${joinAnd(s.others)}` : ''}`}${s.count && s.count > 1 ? `; there are ${s.count} of them in all, never more` : ''}); ${s.alike ? 'keep their build, skin, face, costume and colors from the picture' : 'keep the style and colors of their clothing from the picture, each with a face, hair and build of their own'}, but let facial expression follow the action and emotion described in this shot: ${s.description}`.trim()
                                : `${s.label} is ${s.name}, the character in ${s.picture}; keep facial identity, build, hair, costume and colors from the picture, but let facial expression follow the action and emotion described in this shot: ${s.description}${s.kind === 'character' && s.stationary ? ` In the video ${s.label} is only ever at the ${s.stationary}, where it stands, to ${s.propStem ? 'play' : 'use'} it - one person, never also a standing figure like the one in ${s.picture}.` : ''}`.trim(),
                ),
                ...(framePicture
                    ? [
                          `${framePicture} is the first frame of [Shot 1], the last frame of the previous clip, showing the scene at the moment that clip ends: ${joinAnd([locationSubject, ...castSubjects].filter(s => s !== undefined).map(s => s.label))}.`,
                      ]
                    : []),
                ...tracks.map(trackDefinition),
                '',
                'summary:',
                `[reference generation${framePicture ? ' + keyframe completion' : ''} + audio reuse${performing ? ' + audio reference' : ''}] The target video is ${seconds.startsWith('8') || seconds.startsWith('11') ? 'an' : 'a'} ${seconds}-second music-video clip${locationSubject ? ` set in ${locationSubject.label}` : ''}${castSubjects.length ? ` with ${joinAnd(castSubjects.map(s => s.label))}` : ''}: ${sceneClauseFull}${vocalsTrack ? ` ${voices} ${singerSubjects.length > 1 ? 'sing' : 'sings'} the lyrics on screen, lip-synced to the vocals of ${vocalsTrack.label}.` : ''} It is cut in ${shots.length} shot${shots.length > 1 ? 's' : ''} on the downbeats of ${anchorTrack ? anchorTrack.label : 'the music'}.`,
                '',
                'retention_analysis:',
                ...subjects.map(
                    s =>
                        `${s.label} (appears in ${appearsIn(s.label)}): fully_preserved - ${
                            s.kind === 'location'
                                ? `the layout, materials, colors and lighting of ${the(s.name)} are retained.`
                                : s.kind === 'prop'
                                  ? `the shape, size, colors and material of ${the(s.name)} are retained; the plain grey backdrop of its picture is discarded - it is only where the shots put it, with ${s.owner}.`
                                  : `the facial identity, build, hair and costume of ${s.name} are retained; the plain grey studio backdrop and the sheet layout of its picture are discarded${s.stationary ? `, and so is its standing pose - ${s.name} is only at the ${s.stationary}` : ''}, but expression is free to follow the shot's action.`
                        }`,
                ),
                ...(framePicture
                    ? [
                          `${framePicture} ([Shot 1] first frame): fully_preserved - the composition, camera position, lighting and the positions of everyone in it are kept at the start; the action then goes on from it.`,
                      ]
                    : []),
                // the guide: no (Sx) in retention_analysis
                ...tracks.map(trackRetention),
                '',
                'detailed_description:',
                styleOpening(lookBrief),
                ...(locationSubject
                    ? [
                          `The place stays as it is in ${locationSubject.label}: its features and props keep their place and shape, unless the action below changes them.`,
                      ]
                    : []),
                // a reference picture is identity only - without this a shot can come out as the pictures lined up on their own grey backdrop
                ...(locationSubject && castSubjects.length
                    ? [
                          `The whole picture is ${locationSubject.label}: every figure stands inside it, at the positions described below, surrounded by the place itself.`,
                      ]
                    : []),
                // not in a piece of a fight clip: the layout is the whole beat's and names everybody, pictures or not.
                // It is where everyone is when the beat begins - said as a floor plan, not a shot: read as one, the model opened the clip
                // on it, a wide shot of the singer walking down the corridor before [Shot 1] at the window (#740). A later clip of the beat
                // gets the place's floor plan without people: by then they are where its shots put them.
                // A staging that names people without a picture in this clip gives way to the place's floor plan without people, or to nothing
                ...(staging && !slot.micro
                    ? namesOnlyCast(staging, planTokens)
                        ? [layoutLine(opensScene, withLabels(staging, planTokens), placeLayout)]
                        : placeLayout
                          ? [layoutLine(false, '', placeLayout)]
                          : []
                    : []),
                // the fixed spots of this clip's people in the place (#1119): where the drum kit stands, where the audience watches from -
                // with the kit drawn as a picture of its own and no spot for it in the place, every clip put it and the crowd elsewhere
                ...(() => {
                    const spotted = castSubjects.filter(s => (s.stationary || s.isGroup) && placeSet?.spots[s.id])
                    if (!spotted.length) return []
                    const said = spotted.map(
                        s =>
                            `${s.label}, ${s.name}${s.stationary ? `, at the ${s.stationary}, ${playedFrom}` : ''}: ${placeSet!.spots[s.id]!.replace(/[.\s]+$/, '')}`,
                    )
                    return [`Fixed places in ${locationSubject?.label ?? 'the place'}, the same in every shot: ${said.join('; ')}.`]
                })(),
                ...(alreadyPresentNote ? [alreadyPresentNote] : []),
                // a fact that names somebody without a picture in this clip is left out
                ...(state.length
                    ? [
                          `Continuity from earlier scenes: ${state
                              .filter(f => namesOnlyCast(f, beatTokens))
                              .map(f => withLabels(f, beatTokens))
                              .join('; ')}.`,
                      ]
                    : []
                ).filter(line => !line.endsWith(': .')),
                ...shotTexts,
                '',
                'overall_soundscape:',
                `Low ambience of ${the(location?.name ?? 'scene')} sits under the music; footsteps, cloth and prop sounds follow the on-screen action.`,
                '',
                // no single track is "the complete audience-only score" any more - each <Audio N> is just one
                // isolated stem, not a mix. Nothing meaningful to say here.
                'non_diegetic_music:',
                'N/A',
            ].join('\n')
        }

        const prompt = buildPromptText()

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
