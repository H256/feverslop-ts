import {parseSolos, restsText, withSolos} from '../rests.ts'
import {computeMemberCounts} from '../compose.ts'
import {formatTime} from '../frames.ts'
import {ask, askJson, llmMap} from '../llm.ts'
import {LOOP_LIMIT, repeatedBeats} from '../beat-repeats.ts'
import {log, styles} from '../log.ts'
import {buildTimeline} from '../music.ts'
import {type Fact, KEPT_FACT_KINDS, type StoryBeat} from '../project.ts'
import {characterDescriptionPrompt, characterVariantLookPrompt} from '../prompts.ts'
import {pictureProp, propMissing} from '../prop-check.ts'
import {resolveUnknownTokens} from '../refs.ts'
import {reviewed} from '../review.ts'
import {beatsPrompt, musicStretches} from '../shot-planner.ts'
import {asDrawn} from '../props.ts'
import type {ProjectConfig} from '../config.ts'
import type {Character, Location, LyricSection, LyricsTiming, MusicMap, ProjectStore, PropStem, Singing} from '../project.ts'
import {energyBar} from './energy-bar.ts'
import {playerStemPowers} from './stem-power.ts'
import {leadSpans} from '../instrument-parts.ts'
import {performanceRules} from './singers-choice.ts'
import {textOf} from '../text.ts'
import {bandPartsPrompt, readBandParts} from '../band-parts.ts'

// The beats of a music video (index.ts steps 9-10, #841): the story broken into beats along the song, the looks and descriptions of
// the members of a group, and the song cut into clips. The steps are the project's (project.step): cached, redone by --redo, the
// same as when they were part of index.ts.

/** What the beats are made from: the run, the song and its lyrics, the story, the cast and its looks. */
type BeatsRun = {
    project: ProjectStore
    config: ProjectConfig
    args: {review: boolean}
    maxClipSec: number
    music: MusicMap
    lyrics: string
    lyricSections: LyricSection[]
    lyricsTiming: LyricsTiming | undefined
    propActivity: Partial<Record<PropStem, {start: number; end: number}[]>> | undefined
    singing: Singing | undefined
    storyBase: string
    cast: {characters: Character[]; locations: Location[]}
}

export async function planBeats(run: BeatsRun) {
    const {project, config, args, maxClipSec, music, lyrics, lyricSections, lyricsTiming, propActivity, singing, storyBase, cast} = run
    ////////// CUTTING THE SONG INTO CLIPS
    // switched alignLyrics on or off since the timeline was built
    if (project.data.timeline && (project.data.timeline.aligned ?? false) !== Boolean(lyricsTiming)) project.invalidate('timeline')
    const timeline = await project.step('timeline', '9 · CUTTING THE SONG INTO CLIPS', async () =>
        buildTimeline(music, lyricSections, maxClipSec, lyricsTiming, config.vocalGap),
    )
    log.step(
        'Clips',
        `${timeline.slots.length} clips of ${timeline.barsPerSlot} bars (${((timeline.barsPerSlot * 240) / music.bpm).toFixed(1)}s) - max ${timeline.maxClipSec}s`,
    )
    if (timeline.aligned) {
        log.step('Sections', styles.muted('from the lyrics timing (estimate from the audio in brackets)'))
        timeline.sections.forEach((s, i) => {
            const estimate = music.sections[i]
            log.line(
                `   ${styles.name(s.label.padEnd(12))} ${formatTime(s.start, true)} – ${formatTime(s.end, true)} ${styles.muted(estimate ? `(${formatTime(estimate.start, true)} – ${formatTime(estimate.end, true)})` : '')}`,
            )
        })
        log.step('Sung in clips', `${timeline.slots.filter(s => s.vocals?.length).length} of ${timeline.slots.length}`)
    }
    ////////// WHERE THE BAND PLAYS ON SCREEN
    // decided before the beats (#1428): a beat written without it put the band into a verse and a player off their spot in a chorus
    const bandParts =
        // beats written before stay as they are: a new step here would redo them
        propActivity && cast.characters.some(c => c.propStem) && (project.data.bandParts !== undefined || project.data.beats === undefined)
            ? await project.step('bandParts', '9a · WHERE THE BAND PLAYS ON SCREEN', async () => {
                  const parts = readBandParts(await askJson(bandPartsPrompt(timeline.sections, lyrics)), timeline.sections)
                  log.step(
                      'Band on screen',
                      Object.entries(parts)
                          .map(([part, band]) => `${part} ${band ? 'band' : 'story'}`)
                          .join(', '),
                  )
                  return parts
              })
            : undefined

    ////////// BREAKING THE STORY INTO BEATS
    // one beat per ~15 s of the song, so that no beat has to be stretched over far more clips than it has story for
    const beatCount = Math.max(6, Math.round(music.durationSec / 15))
    // where the last sung word ends - the singer is on screen until then
    const vocalsEnd = Math.max(0, ...(lyricsTiming?.lines.flatMap(l => l.words.map(w => w.end)) ?? []))
    const beats = await reviewed(
        project,
        args.review,
        'beats',
        () =>
            project.step('beats', '9b · BREAKING THE STORY INTO BEATS', async () => {
                // what the beats must do so the singers can be lip-synced - the singers are on screen until the last sung word
                const performance = `${singing ? performanceRules(singing, {cast, lyricSections}) : ''}
    ${
        singing && vocalsEnd
            ? `The singer${singing.singers.length > 1 ? 's sing' : ' sings'} on screen until ${formatTime(vocalsEnd)} of the ${formatTime(music.durationSec)} song and ${singing.singers.length > 1 ? 'are' : 'is'} in the picture while singing - also from behind, walking away with the others: the voice goes on - singing is part of what they do, not a number for the camera: a singer in a fight sings through it, at the opponent, between and over the blows. So nobody who sings leaves, vanishes, dies or is swallowed before ${formatTime(vocalsEnd)}: such an ending happens gradually while they keep singing, or only after the last vocal - the beats after that show the place without them.
    `
            : ''
    }`
                // the music along the way - loudness and whose instrument is heard - so the story's curve follows the song's
                const playing = cast.characters.filter((c): c is Character & {prop: string; propStem: PropStem} =>
                    Boolean(c.prop && c.propStem && propActivity?.[c.propStem]),
                )
                // where an instrument carries the part (a solo), among the stems somebody plays - the beat that falls there is theirs
                const powers = playing.length
                    ? await playerStemPowers(
                          project.dir,
                          {...project.data.stems, ...project.data.instrumentStems},
                          [...new Set(playing.map(c => c.propStem))],
                          music,
                      )
                    : {}
                const found = Object.keys(powers).length > 1 ? leadSpans(powers, music.downbeats, music.durationSec) : {}
                // a solo set by hand (#1256) wins over what the stems found there
                const leads = withSolos(found, parseSolos(restsText(project.dir)))
                const players = playing.map(c => ({
                    name: c.name,
                    prop: c.prop,
                    ranges: propActivity![c.propStem]!,
                    ...(leads[c.propStem] ? {leads: leads[c.propStem]} : {}),
                }))
                const stretches = musicStretches(music, beatCount, players, bandParts && {sections: timeline.sections, band: bandParts})
                const askBeats = () =>
                    askJson<{beats: Omit<StoryBeat, 'id' | 'order'>[]}>(
                        beatsPrompt({
                            durationSec: music.durationSec,
                            beatCount,
                            characters: cast.characters,
                            locations: cast.locations,
                            lyrics,
                            story: storyBase,
                            performance,
                            stretches,
                            // the looks come after the beats; a redo of the beats has them: a role that keeps the story's "black wet hair" no longer wins
                            looks: project.data.characterDescriptions ?? {},
                        }),
                    )
                let extracted = await askBeats()
                // the model sometimes repeats a few beats word for word to the end of the song (#1305): asked once more, the fewer repeats win
                const repeats = repeatedBeats(extracted.beats.map(b => String(b.summary ?? '')))
                if (repeats > LOOP_LIMIT) {
                    log.warn(`${repeats} of ${extracted.beats.length} beats repeat an earlier one - asking again`)
                    const again = await askBeats()
                    if (repeatedBeats(again.beats.map(b => String(b.summary ?? ''))) < repeats) extracted = again
                }

                const BEAT_KINDS: string[] = ['establish', 'build', 'hit', 'release']
                const characterIds = new Set(cast.characters.map(c => c.id))
                const groupIds = new Set(cast.characters.filter(c => c.isGroup).map(c => c.id))
                const locationIds = cast.locations.map(l => l.id)
                const built = extracted.beats.map((beat, i) => {
                    if (!locationIds.includes(beat.locationId)) {
                        log.warn(`beat ${i + 1} uses unknown location "${beat.locationId}" - using ${locationIds[0]}`)
                    }
                    const beatCharacterIds = (Array.isArray(beat.characterIds) ? beat.characterIds : []).filter(id => characterIds.has(id))
                    const summary = String(beat.summary ?? '')
                    const groupSize = Object.fromEntries(
                        Object.entries(beat.groupSize ?? {})
                            .filter(([id]) => groupIds.has(id) && beatCharacterIds.includes(id))
                            .map(([id, count]) => [id, Math.min(20, Math.max(1, Math.round(Number(count)) || 1))]),
                    )
                    return {
                        ...beat,
                        // written with {Name} tokens (lib/refs.ts) - a beat from before them has plain names
                        tokens: true,
                        kind: BEAT_KINDS.includes(beat.kind) ? beat.kind : ('build' as const),
                        summary,
                        id: `beat-${String(i + 1).padStart(2, '0')}`,
                        order: i + 1,
                        locationId: locationIds.includes(beat.locationId) ? beat.locationId : locationIds[0]!,
                        characterIds: beatCharacterIds,
                        moments: Array.isArray(beat.moments) && beat.moments.length ? beat.moments.map(String) : [summary],
                        intensity: Math.min(1, Math.max(0, Number(beat.intensity) || 0.5)),
                        weight: Math.max(1, Number(beat.weight) || 1),
                        continuous: beat.continuous === true,
                        entrance: beat.entrance === true,
                        // only a band video is asked; anything but a boolean is dropped
                        // never the planner's: a band or story beat is the user's choice only (beat-choices.json, #1414)
                        performance: undefined,
                        // each fact with whether it is one of the place and the earlier facts it ends; a plain string (the model
                        // forgot the object) is read as written. A fact without words is kept when it ends earlier ones.
                        stateAfter: (Array.isArray(beat.stateAfter) ? beat.stateAfter : []).map(parseFact).filter(f => f.fact.trim() || f.ends?.length),
                        ...(Object.keys(groupSize).length ? {groupSize} : {}),
                    }
                })
                // a token that is nobody of the cast ({Aldric} for "Aldric Thorne") is mapped by one short call, not by matching words
                const texts = built.flatMap(b => [
                    b.summary,
                    ...b.moments,
                    ...b.stateAfter.flatMap(f => [f.fact, ...(f.ends ?? []), ...(f.about ? [f.about] : [])]),
                ])
                const {texts: fixed, mapped} = await resolveUnknownTokens(texts, cast.characters)
                if (Object.keys(mapped).length)
                    log.step(
                        'Names',
                        Object.entries(mapped)
                            .map(([token, name]) => `{${token}} → ${name ? `{${name}}` : 'nobody of the cast'}`)
                            .join(', '),
                    )
                let next = 0
                return built.map(b => ({
                    ...b,
                    summary: fixed[next++]!,
                    moments: b.moments.map(() => fixed[next++]!),
                    stateAfter: b.stateAfter.map(f => ({
                        ...f,
                        fact: fixed[next++]!,
                        ...(f.ends ? {ends: f.ends.map(() => fixed[next++]!)} : {}),
                        ...(f.about ? {about: fixed[next++]!} : {}),
                    })),
                }))
            }),
        beats => {
            for (const beat of beats) {
                log.line(
                    `   ${styles.name(beat.id)} ${styles.muted(`${beat.kind.padEnd(9)} ${energyBar(beat.intensity)} @${beat.locationId}${beat.lyricAnchor ? ` ♪${beat.lyricAnchor}` : ''}`)}`,
                )
                log.line(`      ${beat.summary}`)
                for (const moment of beat.moments) log.line(styles.muted(`        · ${moment}`))
            }
        },
    )

    return {beats, timeline, bandParts}
}

/** Whether the looks of a group before the redo start with the ones asked so far - then the next one was asked from the same input. */
export const sameStart = (before: string[] | undefined, now: string[]) => !!before && before.length > now.length && now.every((look, n) => before[n] === look)

/**
 * One fact of a beat's "stateAfter" as the planner wrote it: whether it is of the place, the earlier facts it ends. A plain
 * string (the model forgot the object) is read as written. A fact of where someone is, what they do or a sound is not kept
 * (its words are dropped), it may still end earlier ones; a fact from before "kind" says "place" itself. `about`: the thing it
 * describes, kept only with a kept fact.
 */
export function parseFact(f: unknown): Fact {
    if (!f || typeof f !== 'object') return {fact: String(f), place: false}
    const raw = f as Record<string, unknown>
    const ends = (Array.isArray(raw.ends) ? raw.ends : []).map(textOf).filter(e => e.trim())
    const kind = typeof raw.kind === 'string' ? raw.kind : undefined
    const kept = kind === undefined || KEPT_FACT_KINDS.includes(kind)
    const about = kept && typeof raw.about === 'string' ? raw.about.trim() : ''
    return {
        fact: kept ? textOf(raw.fact) : '',
        place: kind === undefined ? raw.place === true : kind === 'place',
        ...(ends.length ? {ends} : {}),
        ...(about ? {about} : {}),
    }
}

/** What the members of a group are made from: the beats (how many are seen at once) and the looks of the cast. */
type MembersRun = {
    project: ProjectStore
    config: ProjectConfig
    cast: {characters: Character[]; locations: Location[]}
    beats: StoryBeat[]
    lookBrief: string
    characterLooks: Record<string, string>
    characterDescriptions: Record<string, string>
}

/** The members of each group (steps 9c, 9d): after the looks - the beats say how many are seen at once, the group's look is the first member's. */
export async function planMembers(run: MembersRun) {
    const {project, config, cast, beats, lookBrief, characterLooks, characterDescriptions} = run
    ////////// GENERATING GROUP MEMBER VARIANT LOOKS
    // group characters (cast.characters[].isGroup) that ever show more than one individual on screen at once (beats
    // groupSize) get one extra look prompt per member here, so they don't all render from the same shared reference
    // picture - see computeMemberCounts/groupMemberId in lib/compose.ts for how a shot picks which member to show.
    const memberCounts = computeMemberCounts(beats, cast.characters)
    // a redo of the beats redoes this step too, while a member's look is asked from the same input as before: the group's own look,
    // the look of the video and the members before it. Such a look is taken as it was - asked again, every member of the audience
    // came out another person and their pictures were drawn anew, the references the clips were made with lost
    const lookVariantsBefore = project.before('characterLookVariants') ?? {}
    const characterLookVariants = await project.step('characterLookVariants', '9c · GENERATING GROUP MEMBER VARIANTS', async () => {
        const variants: Record<string, string[]> = {}
        for (const char of cast.characters) {
            const count = memberCounts[char.id] ?? 1
            if (count <= 1) continue
            log.step('Group', `${styles.name(char.id)} ${styles.muted(`${count} members`)}`)
            const looks = [characterLooks[char.id] ?? '']
            for (let i = 1; i < count; i++) {
                log.step(`Member ${i + 1}/${count}`, styles.name(char.id))
                const options = characterVariantLookPrompt(lookBrief, asDrawn(char, config.propPictures), looks)
                const old = sameStart(lookVariantsBefore[char.id], looks) ? lookVariantsBefore[char.id]?.[i] : undefined
                if (old) log.step('Kept', styles.muted(`characterLookVariants · ${char.id}/${i} - the same as before the redo`))
                looks.push(await project.each('characterLookVariants', `${char.id}/${i}`, options, () => (old ? Promise.resolve(old) : ask(options))))
            }
            variants[char.id] = looks
            const shown = config.propPictures ? undefined : pictureProp(char)
            if (shown)
                looks.forEach((look, i) => {
                    if (propMissing(look, shown)) log.warn(`${char.id} member ${i + 1}: the look does not show the prop "${shown}"`)
                })
        }
        return variants
    })

    ////////// DESCRIBING THE GROUP MEMBER VARIANTS
    // each member has its own look image, so it needs its own description too - reusing the group's shared
    // characterDescriptions entry (derived from member 0's look alone) described every other member's anchor image
    // with member 0's text, which reads as the video model fighting itself and drifting the whole sequence toward
    // whichever member the text actually described.
    // a member's description is read from its look: the same look, the same description as before the redo
    const descriptionVariantsBefore = project.before('characterDescriptionVariants') ?? {}
    const characterDescriptionVariants = await project.step('characterDescriptionVariants', '9d · DESCRIBING THE GROUP MEMBER VARIANTS', async () => {
        const descriptions: Record<string, string[]> = {}
        for (const [id, looks] of Object.entries(characterLookVariants)) {
            log.step('Group', `${styles.name(id)} ${styles.muted(`${looks.length} members`)}`)
            descriptions[id] = [
                characterDescriptions[id] ?? '',
                ...(await llmMap(looks.slice(1), (look, i) => {
                    const options = characterDescriptionPrompt(look)
                    const old = lookVariantsBefore[id]?.[i + 1] === look ? descriptionVariantsBefore[id]?.[i + 1] : undefined
                    return project.each('characterDescriptionVariants', `${id}/${i + 1}`, options, () => (old ? Promise.resolve(old) : ask(options)))
                })),
            ]
        }
        return descriptions
    })

    return {memberCounts, characterLookVariants, characterDescriptionVariants}
}
