import type {MixStem} from './compose-assets.ts'
import type {ClipAudio, Part, Track} from './compose-audio.ts'
import {idlePropPoses, idlePropPosesDefault, type ClipShots} from './compose-shots.ts'
import type {ClipSubjects} from './compose-subjects.ts'
import {joinAnd, layoutLine, playedFrom, styleOpening, the} from './compose-text.ts'
import {isActive} from './compose-timing.ts'
import type {Input} from './compose.ts'
import {formatTimestamp} from './frames.ts'
import type {Location, LocationSet, PropStem, ShotPlan, Slot, StoryBeat} from './project.ts'

interface PromptContext extends Pick<Input, 'clipPrompt' | 'lookBrief' | 'singing' | 'propActivity'> {
    slot: Slot
    beat: StoryBeat
    flatShotMoments: ShotPlan[] | undefined
    state: string[]
    opensScene: boolean
    startsFrom: string | undefined
    staging: string | undefined
    planTokens: boolean
    beatTokens: boolean
    location: Location | undefined
    shotIds: Set<string> | undefined
    placeLayout: string | undefined
    placeSet: LocationSet | undefined
    framePicture: string | undefined
    pinnedFrame: boolean
    lead: number
    duration: number
    clipSubjects: ClipSubjects
    clipAudio: ClipAudio
    shots: ClipShots['shots']
    shotTexts: string[]
}

// "from 02:40.287 to 02:42.650 and from 02:46.450 to 02:48.229", and the same as "02:40.287-02:42.650 and 02:46.450-02:48.229"
const spanText = (spans: {start: number; end: number}[]) => spans.map(r => `from ${formatTimestamp(r.start)} to ${formatTimestamp(r.end)}`).join(' and ')
const spanRanges = (spans: {start: number; end: number}[]) => spans.map(r => `${formatTimestamp(r.start)}-${formatTimestamp(r.end)}`).join(' and ')
const stillText = (spans: {start: number; end: number}[]) => (spans.length > 1 ? 'between and outside these spans' : 'outside that span')

export function buildPromptText({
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
    clipSubjects,
    clipAudio,
    shots,
    shotTexts,
    clipPrompt,
    lookBrief,
    singing,
    propActivity,
}: PromptContext): string {
    const {labels, castSubjects, locationSubject, vocals, voices, subjects, performing, singerSubjects} = clipSubjects
    const {tracks, anchorTrack, vocalsTrack, vocalsWindow, instrumentSpans} = clipAudio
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
    // the first shot's action is [Shot 1] word for word: said here again, a second place in it drew the person twice (slot-033,
    // "her palm on the crystal at the left rack" and "her still form at the centre") - the summary points to the shots instead
    const sceneClause =
        (slot.micro || silentOpening || clipPrompt === 'compact' || !labels.onlyCast(beat.summary, beatTokens)) && flatShotMoments?.[0]?.action
            ? 'What happens is told shot by shot below.'
            : opensScene
              ? labels.replace(beat.summary, beatTokens)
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
                  s => s.propStem && s.prop && propActivity?.[s.propStem]?.length && !isActive({start: slot.start, end: slot.end}, propActivity[s.propStem]!),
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
            ? [`The place stays as it is in ${locationSubject.label}: its features and props keep their place and shape, unless the action below changes them.`]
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
            ? labels.onlyCast(staging, planTokens)
                ? [layoutLine(opensScene, labels.replace(staging, planTokens), placeLayout)]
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
                s => `${s.label}, ${s.name}${s.stationary ? `, at the ${s.stationary}, ${playedFrom}` : ''}: ${placeSet!.spots[s.id]!.replace(/[.\s]+$/, '')}`,
            )
            return [`Fixed places in ${locationSubject?.label ?? 'the place'}, the same in every shot: ${said.join('; ')}.`]
        })(),
        ...(alreadyPresentNote ? [alreadyPresentNote] : []),
        // a fact that names somebody without a picture in this clip is left out
        ...(state.length
            ? [
                  `Continuity from earlier scenes: ${state
                      .filter(f => labels.onlyCast(f, beatTokens))
                      .map(f => labels.replace(f, beatTokens))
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
