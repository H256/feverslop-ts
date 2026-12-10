import {MISSING_WORD_LEAD, voiceLead} from '../shared/timing-fit.ts'
import type {ClipAudio} from './compose-audio.ts'
import type {ClipSubjects} from './compose-subjects.ts'
import {continueWith, joinAnd, normalizeLyric, playedFrom, spread, the} from './compose-text.ts'
import {activeSpans, avoidWords, isActive} from './compose-timing.ts'
import type {Input} from './compose.ts'
import {round} from './frames.ts'
import type {LocationSet, PropStem, ShotPlan, Slot, StoryBeat} from './project.ts'
import {said} from './shot-plan.ts'
import {splitAtCuts} from './singing-parts.ts'

// a sung word at least this long is a held note (see the shot texts)
export const HELD_NOTE_SEC = 1
// a singer's first words at least this long after the cut: the shot says that they do not sing before them
export const LATE_ONSET_SEC = 0.5

// Framings per beat kind, used in order for the shots of a clip
const framings: Record<StoryBeat['kind'], string[]> = {
    establish: ['wide establishing shot', 'medium wide shot', 'medium shot', 'close-up'],
    build: ['medium shot', 'medium close-up', 'over-the-shoulder shot', 'close-up'],
    hit: ['low-angle wide shot', 'close-up', 'medium shot', 'extreme close-up'],
    release: ['medium wide shot', 'medium close-up', 'wide shot', 'close-up'],
}
// a shot in which a line starts frames the singer's face
const singingFramings = ['medium shot', 'medium close-up', 'close-up']

// One camera move per shot, faster with more musical energy. Even "low" energy always keeps a slow, visible drift -
// a genuinely locked-off static frame reads as a still photo, not a shot, on anything longer than a second or two
const cameraMoves = {
    low: [
        'the camera dollies in slowly over the whole shot',
        'the camera creeps almost imperceptibly closer',
        'the camera cranes up slowly',
        'the camera drifts sideways at a slow, even pace',
    ],
    mid: [
        'the camera pushes in steadily',
        'the camera tracks sideways at walking pace',
        'the camera tilts up at a moderate speed',
        'the camera arcs slowly around the subjects',
    ],
    high: [
        'the handheld camera pushes in fast',
        'the camera tracks quickly alongside the action',
        'the camera cranes down fast toward the subjects',
        'the camera arcs quickly around the subjects',
    ],
}

// one distinct label per cast member sharing a shot, front-to-back then left-to-right - covers up to
// MAX_REFERENCE_IMAGES - 1 (the most characters that can ever share one clip's reference set). A shorter
// cycle here used to repeat the same label (e.g. "on the right") for two different subjects in a crowded
// shot, which reads as "these two are the same/interchangeable" and lets the model conflate them - e.g. a
// named combatant and an unrelated background character rendered as if fighting each other.
export const positions = [
    'in the front on the left',
    'in the front, center',
    'in the front on the right',
    'a step behind them on the left',
    'a step behind them, center',
    'a step behind them on the right',
    'further back on the left',
    'further back on the right',
]

// C: how many castSubjects share a non-establishing shot - mostly a solo face or a two-character interaction,
// full-group shots stay rare so blocking doesn't default back to "everyone lined up" every shot
const blockingPattern = ['single', 'single', 'pair', 'group'] as const

// Picks who's in frame for a shot: `required` (e.g. the singers of this shot) always stays in, `named` (a
// character the story moment calls out by name) takes it alone when nobody must be kept in frame, otherwise a
// rotating window of `cast` is added around `required` - the window's start and size (see blockingPattern) both
// advance with `cursor`, a counter shared across the whole song, so the composition keeps changing shot to shot
// instead of resetting with every clip
function pickFocus<T>(cast: T[], required: T[], cursor: number, named: T | undefined): T[] {
    if (!required.length && named) return [named]
    if (cast.length <= 1) return cast.length ? cast : required
    const mode = blockingPattern[cursor % blockingPattern.length]!
    const size = Math.min(cast.length, mode === 'single' ? 1 : mode === 'pair' ? 2 : cast.length)
    const start = cursor % cast.length
    const window = Array.from({length: size}, (_, n) => cast[(start + n) % cast.length]!)
    return [...new Set([...required, ...window])]
}

// D: rotates through the energy level's camera moves but never repeats the immediately preceding shot's move,
// even across a slot or beat boundary - `cursor` and `last` are shared across the whole song
function nextCamera(level: keyof typeof cameraMoves, cursor: Record<keyof typeof cameraMoves, number>, last: string | undefined) {
    const pool = cameraMoves[level]
    let move = pool[cursor[level] % pool.length]!
    if (move === last && pool.length > 1) move = pool[++cursor[level] % pool.length]!
    cursor[level]++
    return move
}

export interface ShotSequence {
    blockingCursor: number
    lastCamera?: string
    lastFraming?: string
    cameraCursor: Record<keyof typeof cameraMoves, number>
}

interface ShotContext {
    slot: Slot
    beat: StoryBeat
    moments: string[]
    flatShotMoments: ShotPlan[] | undefined
    opensScene: boolean
    startsFrom: string | undefined
    planTokens: boolean
    beatTokens: boolean
    idsIn: (text: string, tokens: boolean) => string[]
    clipSubjects: ClipSubjects
    shotSequence: ShotSequence
    initialCuts: number[]
    fixedCuts: number[] | undefined
    duration: number
    bpm: number
    vocalPeaks: number[] | undefined
}

export type ClipShots = ReturnType<typeof buildShots>

export function buildShots({
    slot,
    beat,
    moments,
    flatShotMoments,
    opensScene,
    startsFrom,
    planTokens,
    beatTokens,
    idsIn,
    clipSubjects,
    shotSequence,
    initialCuts,
    fixedCuts,
    duration,
    bpm,
    vocalPeaks,
}: ShotContext) {
    const {labels, vocals, castSubjects, locationSubject} = clipSubjects
    const shotCount = initialCuts.length
    const energyLevel = slot.energy < 0.4 ? 'low' : slot.energy < 0.7 ? 'mid' : 'high'
    // with vocals, a cut never falls into a sung word
    const cuts = avoidWords(
        initialCuts,
        vocals.flatMap(v => v.words),
        120 / bpm,
        duration,
        fixedCuts,
    )
    const inShot = (j: number, t: number) => t >= cuts[j]! && (j === cuts.length - 1 || t < cuts[j + 1]!)
    // each shot sings the words heard in it: a line crossing a cut is split there
    // `heard`: where its singing is heard - before its first word when the sound runs into it (a word the timing lost, #738),
    // never back into the cut or the words sung before it; the timing itself stays as it is
    const shotVocals = vocals
        .flatMap(v => splitAtCuts(v, cuts))
        .map((v, _, all) => {
            const cut = cuts.findLast(c => c <= v.start) ?? 0
            const before = Math.max(cut, ...all.filter(o => o !== v && o.start < v.start).map(o => o.end))
            const lead = vocalPeaks
                ? voiceLead(
                      v.words.map(w => ({start: slot.start + w.start, end: slot.start + w.end})),
                      vocalPeaks,
                      slot.start + before,
                  )
                : 0
            return {...v, heard: lead >= MISSING_WORD_LEAD ? round(v.start - lead) : v.start}
        })

    let singingShots = 0
    const shots = cuts.map((at, j) => {
        const plan = flatShotMoments?.[j]
        const written = plan?.action ? {text: plan.action, tokens: planTokens} : {text: spread(moments, j, shotCount).join(' '), tokens: beatTokens}
        const moment = labels.replace(written.text, written.tokens)
        // the beat's establishing shot shows everyone, later shots vary the blocking (see pickFocus)
        const firstNamed = idsIn(written.text, written.tokens)[0]
        const named = castSubjects.find(s => s.id === firstNamed)
        const starting = shotVocals.filter(v => inShot(j, v.start))
        const continuing = shotVocals.filter(v => v.start < at && v.end > at)
        // while someone sings, they always stay in frame - the establishing shot still shows everyone, singers first
        const singersHeard = [...new Set([...continuing, ...starting].flatMap(v => v.singers))]
        // staged by the planner: who is in the picture is its call - a singer it left out is heard off screen (a shot of the
        // band while she sings). Pulled in anyway, the singer stood "in the frame" without a place, and the video model
        // merged her into the one woman it had a place for: the singer holding the bassist's bass (tides-261115, slot-019/026)
        // and whom its camera line or view sees: "the racks where Jesse stands deep in soft background" with Jesse not among its characters
        // gave him no place and no instrument - the video model drew him with the bass of the shot (#1426, silicon slot-033)
        // the view is written with plain names, the camera line in tokens
        const seen = plan?.characters?.length ? [...idsIn(plan.camera ?? '', planTokens), ...idsIn(plan.view ?? '', false)] : []
        const planned = [...new Set([...(plan?.characters ?? []), ...seen])].map(id => castSubjects.find(s => s.id === id)).filter(s => s !== undefined)
        // a shot of a player's hands on the instrument (plan.hands): that player alone - the face is out of the frame,
        // so the singer of the line is not pulled in
        const player = plan?.hands ? castSubjects.find(s => s.id === plan.hands && s.prop) : undefined
        // the planner put nobody in it: the place alone - a face or a reflection in it would be drawn from whoever's picture the
        // clip has (#1296: the villagers' woman as Narcissus' reflection)
        const placeOnly = !player && plan?.characters !== undefined && !plan.characters.length
        const singersInShot = player || placeOnly ? [] : planned?.length ? singersHeard.filter(s => planned.some(p => p.id === s.id)) : singersHeard
        // a shot of the band playing shows the whole band of the clip (#1429): the others small at their places. A player only in the
        // next shot faded in half-transparent at the edge of the running one, and the cut came late (silicon slot-033)
        const bandShot = !player && planned.some(s => s.propStem && plan?.people?.[s.id]?.playing)
        const backing = bandShot ? castSubjects.filter(s => s.propStem && !planned.includes(s)) : []
        const focus = player
            ? [player]
            : placeOnly
              ? []
              : planned?.length
                ? [...planned, ...backing]
                : opensScene && j === 0
                  ? [...new Set([...singersInShot, ...castSubjects])]
                  : pickFocus(castSubjects, singersInShot, shotSequence.blockingCursor++, named)
        // a shot with a line start frames the singer, with a calmer camera
        // a clip that goes on from the last frame of the one before has no cut at its start: the camera move and the
        // framing of that frame go on too, or the picture is seamless and the motion reverses (dolly in -> crane up)
        const goesOn = j === 0 && startsFrom !== undefined && shotSequence.lastCamera !== undefined && shotSequence.lastFraming !== undefined
        const framing = player
            ? `extreme close-up of the ${player.hands}`
            : goesOn
              ? shotSequence.lastFraming!
              : plan?.framing
                ? plan.framing
                : starting.length
                  ? singingFramings[singingShots++ % singingFramings.length]!
                  : framings[beat.kind][j % 4]!
        const cameraLevel = starting.length ? (energyLevel === 'high' ? 'mid' : 'low') : energyLevel
        const camera = goesOn
            ? shotSequence.lastCamera!
            : plan?.hold
              ? 'the camera is held still, locked off'
              : plan?.camera
                ? labels.replace(plan.camera, planTokens)
                : nextCamera(cameraLevel, shotSequence.cameraCursor, shotSequence.lastCamera)
        shotSequence.lastCamera = camera
        shotSequence.lastFraming = framing
        return {
            label: `[Shot ${j + 1}]`,
            at,
            framing,
            camera,
            plan,
            hands: player,
            subjects: [
                ...(locationSubject ? [locationSubject.label] : []),
                ...focus.flatMap(s => [s.label, ...s.companions, ...(s.propLabel ? [s.propLabel] : [])]),
            ],
            focus,
            // brought in by the camera line alone (#1426)
            seen: [...seen.filter(id => !plan?.characters?.includes(id)), ...backing.map(s => s.id)],
            backing: backing.map(s => s.id),
            // a shot of the band playing: a singer of it sings from her place on the stage too
            band: bandShot,
            // whom the shot shows singing: a singer the plan shows from behind is in the picture, the line heard, not mouthed
            singers: singersInShot.filter(s => !plan?.people?.[s.id]?.faceHidden),
            moment,
            starting,
            continuing,
        }
    })
    return {cuts, inShot, shots}
}

// "not playing" / "hands off it" reads as a negation to the video model, which tends to render the
// negated action anyway (it renders "holding", not "not holding") - a concrete, affirmative hand/prop
// position actually stops the miming. Rotated for variety across shots, never the same phrase twice
// running. Phrased without assuming human anatomy or clothing (no "pocket", no "hip", and the character's own
// "hands" - handsOf: paws, tentacles) - the performer behind a propStem isn't always a person in a jacket. Split
// by whether the instrument is carried (guitar, bass, ...) or stationary (drums, piano - nobody "holds" a drum kit
// at their side).
type Pose = (prop: string, hands: string) => string
export const idlePropPoses: Partial<Record<PropStem, Pose[]>> = {
    drums: [
        (prop, hands) => `sits at ${the(prop)}, ${hands} resting on the heads, motionless`,
        prop => `stands behind ${the(prop)}, sticks resting on it, still`,
        (prop, hands) => `keeps still at ${the(prop)}, ${hands} quiet on the rims`,
    ],
    piano: [
        (prop, hands) => `sits at ${the(prop)}, ${hands} resting on the keys, motionless`,
        (prop, hands) => `stands beside ${the(prop)}, ${hands} resting on its edge, still`,
        (prop, hands) => `keeps still at ${the(prop)}, ${hands} quiet on the keys`,
    ],
}
// The quiet of a player around their playing in a shot, as a pose: `ready` before an entry or between, `after` the last note -
// the hands at rest, never "stops playing"
export function restOf(stem: PropStem, prop: string, hands: string) {
    if (stem === 'drums')
        return {ready: `the sticks are raised and still above ${the(prop)}`, after: `the last hit rings out, the sticks rest still above ${the(prop)}`}
    if (stem === 'piano') return {ready: `the ${hands} rest still on the keys`, after: `the last chord rings out, the ${hands} rest still on the keys`}
    return {ready: `the ${hands} rest still on the strings of ${the(prop)}`, after: `the last note rings out, the ${hands} rest flat on the strings`}
}

// How a player plays when the instrument is heard through the whole shot (#1250 comparison, form "F"): one calm, steady motion
// split by what each hand (and foot) does. The planner's own words ran to "races the fretboard", "arms a blur above the kit" -
// fast hands the video model draws as constant flailing; this calm form won against them in blind tests on two songs.
// The cast's playingForm of a character comes first; a stem without one here keeps the planner's words.
export const calmPlayingForms: Partial<Record<PropStem, (hands: string) => string>> = {
    drums: () =>
        'a steady groove, split by limb: the right stick in small strokes on the hi-hat, the left stick on the snare on every second beat, the right foot on the bass drum pedal; the arms stay low, only the head nods',
    guitar: () => 'short down-strokes near the bridge, the fretting hand holding one position, the head nodding',
    bass: () => 'steady two-finger plucks, the fretting hand moving little, the body rocking gently',
    piano: hands => `steady chords, the ${hands} low over the keys, the wrists still, the shoulders swaying slightly`,
}

export const idlePropPosesDefault: Pose[] = [
    (prop, hands) => `rests the ${hands} flat on the body of ${the(prop)}, motionless`,
    (prop, hands) => `lets ${the(prop)} hang from its strap, the ${hands} resting still on its body`,
    (prop, hands) => `keeps the ${hands} resting quietly on the body of ${the(prop)}, unmoving`,
    (prop, hands) => `holds ${the(prop)} against their side, the ${hands} resting still on its body`,
]

interface ShotTextContext extends Pick<Input, 'clipPrompt' | 'locationAnchors' | 'language' | 'singing' | 'propActivity'> {
    slot: Slot
    planTokens: boolean
    placeSet: LocationSet | undefined
    withLayout?: boolean
    framePicture: string | undefined
    vocalsTrack: ClipAudio['vocalsTrack']
    tracks?: ClipAudio['tracks']
    duration: number
    clipTime: (t: number) => string
    clipSubjects: ClipSubjects
    clipShots: ClipShots
}

export function buildShotTexts({
    slot,
    planTokens,
    placeSet,
    withLayout,
    framePicture,
    vocalsTrack,
    tracks,
    duration,
    clipTime,
    clipSubjects,
    clipShots,
    clipPrompt,
    locationAnchors,
    language,
    singing,
    propActivity,
}: ShotTextContext): string[] {
    const {cuts, inShot, shots} = clipShots
    const {labels, locationSubject, propSubjects, voice, performing} = clipSubjects
    // a person as the prompt names them: "<Subject 2>, Elias," - compact says it once, the label alone (#824)
    const named = (s: {label: string; name: string}) => (clipPrompt === 'compact' ? s.label : `${s.label}, ${s.name},`)
    const namedInList = (s: {label: string; name: string}) => (clipPrompt === 'compact' ? s.label : `${s.label} (${s.name})`)
    // clip mode: the lyrics are a cue in <Audio 1> - with timing in the shot they're sung in, else spread evenly
    const sung = slot.lyrics.filter(l => !l.startsWith('('))
    const cueLines = (j: number) =>
        slot.vocals
            ? slot.vocals.filter(v => inShot(j, v.start) && !v.wordless).map(v => v.text)
            : sung.filter((_, n) => Math.floor((n * shots.length) / sung.length) === j)
    // `seen`: the singers of the shot's picture - a line nobody of them sings is heard off screen, and nobody in the frame mouths it
    const sings = (v: ClipSubjects['vocals'][number] & {continues?: boolean}, seen?: {id: string}[]) => {
        // a wordless sound has no words to mouth: what it is, never quoted as lyrics
        if (v.wordless) {
            const shown = seen ? v.singers.filter(s => seen.some(o => o.id === s.id)) : v.singers
            if (!shown.length) return `the voice of ${joinAnd(v.singers.map(voice))} is heard off screen, a wordless ${v.text}`
            return `${joinAnd(shown.map(voice))} ${shown.length > 1 ? 'let' : 'lets'} out a wordless ${v.text}`
        }
        const words = `<d>[${language}] ${v.continues && !v.text.endsWith('-') ? normalizeLyric(v.text).replace(/\.$/, '') : normalizeLyric(v.text)}</d>`
        const shown = seen ? v.singers.filter(s => seen.some(o => o.id === s.id)) : v.singers
        // nobody in the frame mouths it: the shot's "stays silent, lips together" says so for everyone in it
        if (!shown.length) return `the voice of ${joinAnd(v.singers.map(voice))} is heard off screen, singing ${words}`
        return `${joinAnd(shown.map(voice))} ${shown.length > 1 ? 'sing' : 'sings'} ${words}`
    }

    // The prop's real audio state, stated plainly with the character's own prop name - never a fixed verb per instrument.
    // Whoever's stem is heard in the shot always gets it, whatever the moment says: a moment that names the player
    // can still leave them idle ("presses her palms against the rails" while the drums are heard). The planner's
    // "playing:" phrase - what the hands do on it - is the sentence when there is one. An unheard prop gets a still
    // pose only when the moment does not name its player, whose action the pose would contradict.
    function propNote(focus: ClipSubjects['castSubjects'], start: number, end: number, moment: string, shotIndex: number, people?: ShotPlan['people']): string {
        if (!propActivity) return ''
        const notes = focus
            .filter(s => s.propStem && s.prop && propActivity[s.propStem]?.length)
            .flatMap(s => {
                if (isActive({start, end}, propActivity[s.propStem!]!)) {
                    // heard for part of the shot only: when, in the clip's own time, and held still before or after
                    const spans = activeSpans({start, end}, propActivity[s.propStem!]!)
                    // heard all through: the calm form of the cast or of the stem; for single hits and parts the planner's words
                    const calm = spans ? undefined : s.playingForm?.trim() || calmPlayingForms[s.propStem!]?.(s.hands)
                    // the calm form keeps time with the player's own track: the steady motion is bound to what is heard
                    const track = calm && tracks?.find(t => t.subjects.some(o => o.id === s.id))?.label
                    const plays = (calm ? `${calm.replace(/[.\s]+$/, '')}${track ? `, in time with ${track}` : ''}` : people?.[s.id]?.plays)?.replace(
                        /[.\s]+$/,
                        '',
                    )
                    const when = spans
                        ? spans.map(span => `from ${clipTime(span.start - slot.start)} to ${clipTime(span.end - slot.start)}`).join(' and ')
                        : 'through the whole shot'
                    // the quiet said as a pose, never as "stops playing": the word "playing" in it was drawn as playing on. Before
                    // an entry the player waits ready, after the last note they rest (the comparison of band videos, #1250)
                    const rest = restOf(s.propStem!, s.prop!, s.hands)
                    const before = spans && spans[0]!.start > start + 0.05
                    const after = spans && spans[spans.length - 1]!.end < end - 0.05
                    const still = !spans
                        ? ''
                        : spans.length > 1
                          ? ` - between and around these times ${rest.ready}`
                          : `${before ? ` - before it ${rest.ready}` : ''}${after ? ` - after it ${rest.after}` : ''}`
                    return [
                        plays
                            ? `${named(s)} plays ${the(s.prop!)} ${when}: ${calm ? plays : labels.replace(plays, planTokens)}${still}.`
                            : `${named(s)} ${spans ? `plays ${the(s.prop!)} ${when}${still}` : `is actively using ${the(s.prop!)} right now`}.`,
                    ]
                }
                if (moment.includes(s.label)) return []
                const poses = idlePropPoses[s.propStem!] ?? idlePropPosesDefault
                return [`${named(s)} ${poses[shotIndex % poses.length]!(s.prop!, s.hands)}.`]
            })
        // a keyboard is seen from its player's side (#1241): the picture of it shows the keys toward the viewer, and a player facing
        // the lens was drawn behind it, reaching over from the wrong side - the planner's "from the left of the stage" alone did not turn him
        const sides = focus
            .filter(s => s.propStem === 'piano' && s.prop)
            .map(
                s =>
                    `${named(s)} is seen from the side, in profile, the keys of ${the(s.prop!)} in front of them running across the frame, the ${s.hands} on the keys from their own side.`,
            )
        const all = [...sides, ...notes]
        return all.length ? ` ${all.join(' ')}` : ''
    }

    // The fixed features of the place (step locationAnchors, chosen by the LLM) - repeated in every shot with somebody in
    // it, since a shot with only a location *label* to go on tends to fall back to the characters' own reference pictures'
    // plain grey background instead - observed in practice for solo shots and two-character medium-close-ups, and
    // for groups: three people in a medium close-up and four in a wide shot came out as the reference figures
    // lined up on their grey backdrop (roots-of-the-world), which a group of that size had no anchor against.
    const locationAnchor = locationSubject ? locationAnchors?.[locationSubject.id]?.trim() || undefined : undefined

    return shots.map((shot, j) => {
        const moment = j > 0 && shot.moment === shots[j - 1]!.moment ? `The same action continues, seen closer: ${shot.moment}` : shot.moment
        const propClause = propNote(shot.focus, slot.start + shot.at, slot.start + (cuts[j + 1] ?? duration), moment, j, shot.plan?.people)
        // a singer in frame while nobody sings (an instrumental stretch, or between lines) gets a concrete mouth
        // position, same reasoning as the idle prop poses - the story text may still say they "cry out". Only the
        // lip-sync is ruled out, not the emotion: the retention line keeps expression free. The clause names no face (#755):
        // "the face showing ..." turned a singer seen from behind to the lens, and walking away face first is walking backwards
        // In a wide shot it names no lips either: the faces are small there, and the lips of someone seen from behind
        // (walking away, the back to the lens - a wide shot only) turned him to the lens again, walking backwards
        const onSinger = shot.starting.length > 0 || shot.continuing.length > 0
        // and in a song with a singer, everybody else in frame while nobody sings, too: a guitarist with nothing said of his
        // mouth came out with it open, singing along to the riff (tides, after he was taken out of the singers)
        const silentSingers = shot.focus.filter(s => (singing?.singers.includes(s.id) || (singing?.singers.length && !onSinger)) && !shot.singers.includes(s))
        const silentWho = silentSingers.length > 1 ? joinAnd(silentSingers.map(namedInList)) : silentSingers[0] ? named(silentSingers[0]) : ''
        const silentClause = !silentSingers.length
            ? ''
            : shot.plan?.size === 'wide'
              ? ` ${silentWho} ${silentSingers.length > 1 ? 'are' : 'is'} silent.`
              : ` ${silentWho} ${silentSingers.length > 1 ? 'keep' : 'keeps'} their lips together and still, silent.`
        // while the singer sings, everyone else in the frame (a shadow, a creature of fog) sits it out - the video
        // model otherwise gives the lip-sync to them too, and the singer ends up in a duet with them
        const others = onSinger ? shot.focus.filter(s => !singing?.singers.includes(s.id)) : []
        const othersClause = others.length
            ? ` ${others.length > 1 ? joinAnd(others.map(namedInList)) : named(others[0]!)} ${others.length > 1 ? 'stay' : 'stays'} silent, lips together and still, while the singing goes on.`
            : ''
        const focusLabels = joinAnd(shot.focus.map(s => s.label))
        // "medium shot, three-quarter angle from behind Elias" + " of <Subject 2> in <Subject 1>": the size first, then who and
        // where, then the angle - joined as it was, the sentence read "… from behind Elias of <Subject 2>" (#824, compact only)
        // a name in the framing ("from behind Elias") is the label of this clip - here, not in shot.framing, which the next clip
        // goes on from with labels of its own (#824)
        const framing = labels.replaceBareNames(shot.framing)
        const framed = (rest: string) => {
            const cut = clipPrompt === 'compact' ? framing.indexOf(', ') : -1
            return cut < 0 ? `${framing}${rest}` : `${framing.slice(0, cut)}${rest}${rest ? ',' : ''} ${framing.slice(cut + 2)}`
        }
        const where = (still: boolean) => (locationSubject ? `${still ? ', still' : ''} in ${locationSubject.label}, ${the(locationSubject.name)}` : '')
        // a shot of a player's hands: both hands at work and the instrument between them, never the face - the hands
        // fill the frame, where the playing is easiest to keep in time with its track
        const opening = shot.hands
            ? `${shot.label} ${j === 0 ? 'An' : `At ${clipTime(shot.at)}, the shot cuts to an`} extreme close-up of the ${shot.hands.hands} of ${shot.hands.label}, ${shot.hands.name}, on the ${shot.hands.prop}${where(j > 0)}; ${shot.camera}. ${shot.hands.hands === 'hands' ? 'The hand that strikes, picks or strums, the hand that holds, frets or presses,' : `The ${shot.hands.hands} - what strikes, picks or strums and what holds, frets or presses -`} and the body of the ${shot.hands.prop} fill the frame; the face is out of the frame.`
            : j === 0
              ? onSinger
                  ? `${shot.label} A ${framed(` of ${focusLabels}${locationSubject ? ` in ${locationSubject.label}, ${the(locationSubject.name)}` : ''}`)}; ${shot.camera}.`
                  : `${shot.label} A ${framed(locationSubject ? ` of ${locationSubject.label}, ${the(locationSubject.name)}` : '')}; ${shot.camera}.`
              : // repeats the location on every cut, not just the first shot - otherwise a shot with no location
                // callout tends to fall back to the character reference pictures' plain grey background
                `${shot.label} At ${clipTime(shot.at)}, the shot cuts to a ${framed(`${shot.focus.length === 1 || onSinger ? ` of ${focusLabels}` : ''}${locationSubject ? `, still in ${locationSubject.label}, ${the(locationSubject.name)}` : ''}`)}; ${shot.camera}.`
        const fromFrame = j === 0 && framePicture ? ` The shot begins from ${framePicture} and goes on from there.` : ''
        // staged: each person's place, posture and movement as the planner wrote them (one position each); a shot without a
        // plan keeps the fixed positions
        const stagedPeople = shot.plan?.people
        // the other members of a group the frame shows several of (see buildSubjects), right next to it
        const together = (s: (typeof shot.focus)[number]) =>
            s.companions.length
                ? `, with ${joinAnd(s.companions)} beside ${s.companions.length > 1 ? 'them' : 'it'} - ${s.companions.length > 1 ? `${s.companions.length} more` : 'another one'} of ${the(s.name)}, each the one in their own picture`
                : ''
        const personInFrame = (s: (typeof shot.focus)[number], n: number) => `${personAlone(s, n)}${together(s)}`
        // a crowd with its fixed place and the band in one shot, told as the picture is built from the lens: the crowd first, nearest,
        // backs to the camera; then the band as one group far beyond it, each by where they are and what they do - no place in the
        // frame of their own. With every player placed in the frame on their own ("sharp, right of centre") the singer was drawn big
        // among the crowd in three renders of tides-261115 slot-028, and the crowd faced the camera (slot-025); told this way she
        // stayed small on the stage in two of two
        const crowd = placeSet?.stage ? shot.focus.find(s => s.isGroup && placeSet.spots[s.id]) : undefined
        const onStage = crowd ? shot.focus.filter(s => !s.isGroup && (s.prop || singing?.singers.includes(s.id))) : []
        const personAlone = (s: (typeof shot.focus)[number], n: number) => {
            const p = stagedPeople?.[s.id]
            // compact: the token only - the name next to it called one person twice in one sentence (#824)
            const who = clipPrompt === 'compact' ? s.label : `${s.label}, ${s.name}`
            const far = crowd !== undefined && onStage.includes(s)
            // not for a singer the plan shows from behind (#822): "three-quarter back view" and "the face clearly visible" cannot both hold
            const face = shot.singers.includes(s) && !p?.faceHidden && !far ? ', the face clearly visible' : ''
            if (!shot.plan) return `${who}, ${shot.focus.length === 1 ? 'filling the frame' : positions[n % positions.length]}${face}`
            // somebody in the picture the planner gave no entry of their own: the shot's "rest" says what they do
            // A fixed place of theirs (#1119) is where they are: "The audience, in the frame" put the crowd on the stage between
            // the band in a wide shot of everyone (tides-261115, slot-040)
            // a player the camera line brought in (#1426) has no entry either: their spot on the stage, not "in the frame"
            const spot = s.stationary || s.isGroup || shot.seen.includes(s.id) ? placeSet?.spots[s.id]?.replace(/[.\s]+$/, '') : undefined
            if (s === crowd && onStage.length)
                return `${who}, nearest to the camera, their backs to it, facing the band${spot ? ` - in their fixed place: ${spot}` : ''}`
            if (!p)
                return `${who}, ${spot ? `${s.stationary ? `at the ${s.stationary}, ${playedFrom}` : 'in their fixed place'}: ${spot}` : 'in the frame'}${shot.backing.includes(s.id) ? ', small in the background, keeping the groove small' : ''}${face}`
            // experimental (#1250): a player who plays in the shot stands at their spot on the stage - the code says it, no check
            // asks; the planner's state then goes, it may name another place: "in their fixed place: at the dais, centre; standing at
            // the left walkway" drew the singer twice (#1421). Who does not play goes where the planner put them - a singer of a band shot sings from her place
            // on the stage too: without an instrument #1422 had taken it from her
            const ownSpot =
                !s.stationary && !s.isGroup && (p.playing || (shot.band && shot.singers.includes(s)))
                    ? placeSet?.spots[s.id]?.replace(/[.\s]+$/, '')
                    : undefined
            return `${who}, ${ownSpot ? `in their fixed place: ${ownSpot}; ` : ''}${
                // compact: the movement is told by the shot's action - told again here, the two differed in detail (#824)
                [ownSpot ? undefined : p.state, far ? undefined : p.frame, clipPrompt === 'compact' && shot.plan.action ? undefined : p.motion]
                    .filter(Boolean)
                    .map(t => labels.replace(t!, planTokens))
                    .join('; ') || 'in the frame'
            }${face}`
        }
        // who is in the frame without a line of their own is busy with the event too, each in their own way - never
        // standing by: the video model otherwise lets them wait in their reference pose while the shot's two or
        // three people act
        const unstaged = shot.plan ? shot.focus.filter(s => !stagedPeople?.[s.id]) : []
        const rest = said(shot.plan?.rest)
        const restClause = unstaged.length
            ? ` ${joinAnd(unstaged.map(s => s.label))} ${unstaged.length > 1 ? 'are' : 'is'} in it as well: ${rest && !slot.micro && labels.onlyCast(rest, planTokens) ? labels.replace(rest, planTokens).replace(/[.\s]+$/, '') : `${unstaged.length > 1 ? 'each takes' : 'takes'} part in what happens in the shot in their own way, busy with something of their own`}.`
            : ''
        const viewClause = shot.plan?.view ? ` Camera position: ${labels.replace(shot.plan.view, planTokens)}.` : ''
        const holdClause = shot.plan?.hold
            ? ' The framing stays the same from the first frame to the last: the same size of the faces, everyone keeps their distance to the camera, and the camera stays locked in place.'
            : ''
        // A close-up of one person says that nobody else is in it: the model fills the empty background of a close-up with people -
        // a stranger, or the same person again (epa-streikt-261104, slot-003). Only what the planner classed as close, never a wide shot,
        // where the others of the scene may stand behind; a group character's companions are in the frame by design
        const alone = shot.focus.length === 1 && !shot.focus[0]!.companions.length && (shot.plan?.size === 'close' || shot.plan?.size === 'extreme')
        const behind = locationAnchor
            ? alone
                ? ` Behind ${shot.focus[0]!.label}, out of focus: ${locationAnchor}; no other person is in the frame.`
                : withLayout
                  ? // with the floor plan of the place in the clip, the anchor in every shot was said twice (shorter prompt)
                    ''
                  : ` Behind them: ${locationAnchor}.`
            : alone
              ? ' No other person is in the frame.'
              : ''
        // config.propPictures: the prop of everybody in the frame is the one of its picture - drawn from the words alone, it came out
        // another guitar, another kit in every clip (#944)
        // the same object in every frame: Kael's picture has a sword at his hip, and the guitar he lowered became it (tides-261115)
        const shownProps = shot.focus.flatMap(s => propSubjects.filter(p => p.label === s.propLabel))
        const propPictureClause = shownProps.length
            ? ` In the shot: ${shownProps.map(p => `${p.label}, ${the(p.name)} of ${p.owner}, exactly as in ${p.picture}`).join('; ')} - ${shownProps.length > 1 ? 'each the same object' : 'the same object'} in every frame, never turned into anything else ${shownProps.length > 1 ? 'they carry' : `${shownProps[0]!.owner} carries`}.`
            : ''
        const stageClause =
            crowd && onStage.length
                ? ` ${onStage.length > 1 ? (onStage.length === 2 ? 'Both are' : `All ${onStage.length} are`) : `${onStage[0]!.label} is`} on the stage, far from the camera and small in the picture; nobody of the band is among ${crowd.label} or near the camera.`
                : ''
        const at = (s: (typeof shot.focus)[number]) => personInFrame(s, shot.focus.indexOf(s))
        // without an entry, a fixed place or a face to show, "in the frame" says nothing, and next to "is in it as well" it named
        // one person twice - the video model drew them twice (aus-draht-wird-haut, slot-023)
        const onlyInRest = (s: (typeof shot.focus)[number]) =>
            unstaged.includes(s) &&
            !s.companions.length &&
            !shot.singers.includes(s) &&
            !((s.stationary || s.isGroup || shot.seen.includes(s.id)) && placeSet?.spots[s.id])
        const framedList =
            crowd && onStage.length
                ? [
                      at(crowd),
                      `far beyond ${crowd.label}, small on the stage: ${onStage.map(at).join('; ')}`,
                      ...shot.focus.filter(s => s !== crowd && !onStage.includes(s)).map(at),
                  ].join('; ')
                : shot.focus
                      .filter(s => !onlyInRest(s))
                      .map(at)
                      .join('; ')
        // the cast often writes the prop with its article ("a black bass guitar"): "the a black bass guitar" read wrong
        const bare = (prop: string) => prop.replace(/^(a|an|the)\s+/i, '')
        // who is who, once per shot with more than one player (#1411): by the label alone the model put the drummer at the bass
        const players = shot.focus.filter(s => s.kind === 'character' && s.prop && !s.isGroup)
        const identityClause =
            players.length > 1 && shot.focus.length > 1
                ? ` Who is who in this shot: ${players.map(s => `${s.label} is ${s.name}, ${s.stationary ? `the band's only player of the ${bare(s.prop!)}, only ever at it` : `who plays the ${bare(s.prop!)} and no other instrument`}`).join('; ')}.`
                : ''
        // a guitar or bass in a medium or close shot (#1411): the video model strikes in even strokes, never in the song's rhythm
        // (triplets, a gallop) - unless the project or this shot says "shown", the striking hand is out of the frame
        const strummers =
            shot.plan?.strikingHand === 'hidden' && (shot.plan.size === 'medium' || shot.plan.size === 'close')
                ? players.filter(s => s.propStem === 'guitar' || s.propStem === 'bass')
                : []
        const strikeClause = strummers.length
            ? ` ${joinAnd(strummers.map(s => s.label))} ${strummers.length > 1 ? 'are' : 'is'} seen from the chest up: the hand that strikes the strings stays below the frame, the fretting hand and the neck may be in view; the head, shoulders and upper body move with the drum beat, the head nodding on it.`
            : ''
        const inFrame = shot.focus.length
            ? `${viewClause}${framedList ? ` In frame: ${framedList}.${restClause}` : restClause.replace(' in it as well:', ' in it:')}${identityClause}${strikeClause}${stageClause}${behind}${propPictureClause}${holdClause}`
            : `${viewClause}${holdClause}`

        if (performing) {
            // only who is in the picture sings in it: a singer the plan left out is a voice off screen
            const seen = (s: {id: string}) => shot.singers.some(o => o.id === s.id)
            const continuingSingers = [...new Set(shot.continuing.flatMap(v => v.singers))].filter(seen)
            const keepsSinging = continuingSingers.length
                ? ` ${joinAnd(continuingSingers.map(voice))} ${continuingSingers.length > 1 ? 'keep' : 'keeps'} singing.`
                : ''
            // a singer whose first words come later in the shot: the time before them said in words - the model otherwise
            // starts the lip-sync with the shot (schwarzer-flur slot-018: a quick flutter of the lips at its start). Only the
            // lip-sync is held back, the face stays free to show the moment (a laugh, a shout)
            const notYet = [...new Set(shot.starting.flatMap(v => v.singers))]
                .filter(s => seen(s) && !continuingSingers.includes(s))
                .map(s => ({s, from: Math.min(...shot.starting.filter(v => v.singers.includes(s)).map(v => v.heard))}))
                .filter(({from}) => from - shot.at >= LATE_ONSET_SEC)
                .map(
                    ({s, from}) => ` Until ${clipTime(from)}, ${voice(s)} does not sing yet: no lip-sync to ${vocalsTrack?.label ?? 'the vocals'} before then.`,
                )
                .join('')
            // "From 00:02.300 to 00:03.700, <Subject 2> (S1) sings <d>[English] ...</d> while <the story moment>": the span, not
            // just the onset - with only the onset the model placed the words anywhere after it
            const lines = shot.starting
                .map(
                    (v, n) =>
                        ` From ${clipTime(v.heard)} to ${clipTime(Math.min(v.end, duration))}, ${sings(v, shot.singers)}${n === 0 ? ` while ${continueWith(moment)}` : '.'}`,
                )
                .join('')
            // a long held note: the mouth flaps open and shut on it unless told to hold one shape
            const shotEnd = cuts[j + 1] ?? duration
            const held = [...shot.continuing, ...shot.starting]
                .map(v => ({...v, singers: v.singers.filter(seen)}))
                .filter(v => v.singers.length)
                .flatMap(v =>
                    v.words
                        .filter(w => w.end - w.start >= HELD_NOTE_SEC && w.start < shotEnd && w.end > shot.at)
                        .map(
                            w =>
                                ` From ${clipTime(Math.max(w.start, shot.at))} to ${clipTime(Math.min(w.end, shotEnd))}, ${joinAnd(v.singers.map(voice))} ${v.singers.length > 1 ? 'hold' : 'holds'} the long note of "${w.text.replace(/[^\p{L}\p{N}]+$/u, '')}": one open vowel shape held, the mouth staying open in it for the whole note, only the jaw and the throat moving slightly.`,
                        ),
                )
                .join('')
            return `${opening}${fromFrame}${inFrame}${keepsSinging}${notYet}${lines || ` ${moment}`}${held}${silentClause}${othersClause}${propClause}`.trim()
        }
        // In performance mode the assigned vocals above are the only source of lyrics.
        const lines = singing ? [] : cueLines(j)
        const lyrics = lines.length
            ? ` When <Audio 1> reaches the phrase <d>[${language}] ${lines.map(normalizeLyric).join(' ')}</d>, the movement lands on the beat of the music.`
            : ''
        return `${opening}${fromFrame}${inFrame} ${moment}${lyrics}${silentClause}${propClause}`.trim()
    })
}
