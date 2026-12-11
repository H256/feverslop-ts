import type {Articulation} from './instrument-parts.ts'
import type {BeatShots, Character, ShotPlan, StoryBeat} from './project.ts'
import {handsOf} from './project.ts'
import {readTokens, tokenCharacter} from './refs.ts'

// Reads what the shot planner (step 11b) answered for a beat. Nothing here understands words beyond the cast's own names:
// the planner reads the story and says who is in each shot and where they stand, the code resolves names to ids, counts,
// and asks again where the answer breaks a rule that can be counted.

export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// "the" before a name, unless it has an article already ("a black bass guitar")
export const the = (name: string) => (/^(the|a|an)\s/i.test(name) ? name : `the ${name}`)
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const SIZES = ['wide', 'medium', 'close', 'extreme'] as const
/**
 * How many people a shot of a size class holds - the planner prompt takes its numbers from here (lib/shot-planner.ts). The class is the
 * planner's own reading of its framing: it classed a "medium close-up" as medium, so three people passed in it, and an
 * extreme close-up held as many as a close shot - 27 crowded close shots in tribal-261019 (#339). The prompt now says
 * what each class is, and an extreme close-up is a class of its own.
 */
export const SHOT_ROOM: Record<(typeof SIZES)[number], number | undefined> = {extreme: 1, close: 2, medium: 3, wide: undefined}
/** A flag the planner answered: true, or "yes" in the line format. */
/** A free-text field the planner may leave out, answered with the format's own empty word ("rest: no") instead: nothing. Taken as
 * it was, "<Subject 2> is in it as well: no." went into the clip (tides-261115, slot-019). */
export const said = (value: unknown) => {
    const t = text(value)
    return /^["'(]*(no|none|nobody|nothing|n\/a|-)["'.)]*$/i.test(t) ? '' : t
}
const yes = (value: unknown) => value === true || (typeof value === 'string' && /^\s*(yes|true)\b/i.test(value))
/** The planner's "playing:" - what the hands do on the instrument (a phrase), a bare "yes", or "no" / nothing. */
function playingOf(value: unknown): {playing?: true; plays?: string} {
    if (value === true) return {playing: true}
    const t = text(value)
        .replace(/^["']+|["'.]+$/g, '')
        .trim()
    if (!t || /^(no|not|none|false)\b/i.test(t)) return {}
    const plays = t.replace(/^(yes|true)\b[\s,;:-]*/i, '')
    return plays ? {playing: true, plays} : {playing: true}
}

/** A plan from before the staging was a list of actions - it still works, with only the actions. */
export const asBeatShots = (value: BeatShots | string[]): BeatShots => (Array.isArray(value) ? {shots: value.map(action => ({action}))} : value)

/** The character the planner meant by this name (exact, case-insensitive), or by the id - braces around it are the token's. */
const characterOf = (characters: Character[], who: string) => tokenCharacter(characters, who.trim().replace(/^\{(.*)\}$/, '$1'))

/**
 * problems: what asking again can fix and a shot cannot do without (a name that is not in the cast, a singing shot without
 * its singer, three people in unison). notes: what the code repaired or what is only worth a line in the log - they never
 * cost another planner call, so a rule that is nice to have can not keep the run from going on.
 */
type ReadPlan = {plan: BeatShots; problems: string[]; notes: string[]; issues: Issue[]}
/**
 * A problem with the shot it is in (0-based) - none for a problem of the whole beat (its shot count): asked again for those shots only.
 * `leave`: the ids an overfull shot has to lose - a shot still overfull after the second answer is rewritten without them.
 */
export type Issue = {shot?: number; message: string; leave?: string[]}

/** The most people a shot gives an own entry to, and shows at once unless it is a wide shot. */
export const MAX_FOREGROUND = 4
/** From how many people with the same motion in one shot the planner is asked again. */
const UNISON_ASKS = 3
const normalized = (value: string | undefined) =>
    (value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
const nameOfId = (characters: Character[], id: string) => characters.find(c => c.id === id)?.name ?? id

/**
 * Two named people of one shot who are given the same motion (or the same state and the same frame) are in unison -
 * the video model then plays one movement five times, in the same beat. A crowd entry (isGroup) is one entry for
 * several bodies and is not compared; what it does is the prompt's to say.
 */
function unisonChecks(j: number, people: NonNullable<ShotPlan['people']>, characters: Character[]): {problems: string[]; notes: string[]} {
    const named = Object.entries(people).filter(([id]) => !characters.find(c => c.id === id)?.isGroup)
    const byMotion = new Map<string, string[]>()
    for (const [id, p] of named) {
        const same = normalized(p.motion)
        const key = same.split(' ').length >= 2 ? `motion:${same}` : p.state && p.frame ? `place:${normalized(p.state)}|${normalized(p.frame)}` : ''
        if (key) byMotion.set(key, [...(byMotion.get(key) ?? []), id])
    }
    const problems: string[] = []
    const notes: string[] = []
    for (const ids of byMotion.values()) {
        if (ids.length < 2) continue
        const line = `shot ${j + 1}: ${ids.map(id => nameOfId(characters, id)).join(', ')} have the same motion or place`
        // three or more is a chorus line and is asked again; two alike is a note
        if (ids.length >= UNISON_ASKS) problems.push(`${line} - give each of them their own action, direction and timing`)
        else notes.push(line)
    }
    return {problems, notes}
}

/** Who sings in shot j: the singers of the lines sung in it - all of the beat's singers for an input from before singersPerShot. */
type ShotSingers = {singerIds: string[]; singingPerShot: boolean[]; singersPerShot?: string[][]}
/**
 * Whose instrument is heard in which shot of a beat. `heardPerShot[j]`: when in shot j it is heard, in seconds of the shot - only
 * where that is not (nearly) the whole shot (#968).
 */
/** How the instrument of a player is heard in a shot, from its stem (lib/instrument-parts.ts): through the shot, in single hits with silence between or for part of it, quietly under the others, and whether it carries the part (#1024). */
export type ShotHow = {articulation: Articulation; leads?: boolean; quiet?: boolean}
export type ShotProps = {
    characterId: string
    prop: string
    activePerShot: boolean[]
    heardPerShot?: ({start: number; end: number}[] | undefined)[]
    howPerShot?: (ShotHow | undefined)[]
}[]
const sungBy = (singers: ShotSingers | undefined, j: number) => singers?.singersPerShot?.[j] ?? (singers?.singingPerShot[j] ? singers.singerIds : [])

/**
 * What the music says against the people of shot j, by their own "singing:" and "playing:" fields - never by the words of
 * the text: who sings in it is "singing: yes" and nobody else, whose instrument is heard says in "playing:" what the hands
 * do on it (a bare "yes" is asked again: the flag alone came with an idle motion in about half of the shots) and nobody
 * else plays. Asked again once: the clip prompt follows the music, and a plan that says otherwise (a verse of the lead sung "in
 * tight harmony", a guitar "resting on his thigh" while it is heard) wins over it in the picture.
 */
// experimental (#1250): the song decides the singing and playing flags - the code sets them instead of asking the model
// again; only what the code cannot write (a hidden face, the words of a playing phrase) stays a problem
function musicChecks(
    j: number,
    people: NonNullable<ShotPlan['people']>,
    characters: Character[],
    singers?: ShotSingers,
    props?: ShotProps,
): {problems: string[]; notes: string[]} {
    const problems: string[] = []
    const notes: string[] = []
    const singing = sungBy(singers, j)
    for (const [id, p] of Object.entries(people)) {
        const name = nameOfId(characters, id)
        if (p.singing === true && !singing.includes(id)) {
            delete p.singing
            notes.push(`shot ${j + 1}: ${name} does not sing in it - singing: no`)
        }
        if (p.singing !== true && singing.includes(id)) {
            p.singing = true
            notes.push(`shot ${j + 1}: ${name} sings in it - singing: yes`)
        }
        // a singer seen from behind is not turned to the lens: walking away with the others, turned round he walked backwards
        // (well-of-yout); compose has the line heard off screen instead of mouthed
        const instrument = props?.find(e => e.characterId === id)
        if (!instrument) {
            // measured, and the beat has no players: a story part of a band video (#1414) - nobody plays, whatever was written
            if (props && characters.find(c => c.id === id)?.propStem && p.playing) {
                delete p.playing
                delete p.plays
                notes.push(`shot ${j + 1}: ${name} plays in no shot of this beat - playing: no`)
            }
            continue
        }
        const heard = instrument.activePerShot[j] === true
        const hands = handsOf(characters.find(c => c.id === id) ?? {})
        if (heard && (p.playing !== true || !p.plays)) {
            p.playing = true
            // shortcut: one steady phrase for every instrument - the planner's own words read better; upgrade if the clips look generic
            p.plays ??= `the ${hands} play ${the(instrument.prop)} in one calm, steady motion`
            notes.push(`shot ${j + 1}: ${name}'s ${instrument.prop} is heard in it - playing set`)
        }
        if (!heard) {
            if (p.playing === true) notes.push(`shot ${j + 1}: ${name}'s ${instrument.prop} is not heard in it - playing: no`)
            delete p.playing
            delete p.plays
            // a fixed pose instead of an invented action ("grips the rails" on an open stage) - the instrument held still
            p.motion = `keeps the ${hands} resting still on ${the(instrument.prop)}`
        }
    }
    return {problems, notes}
}

/**
 * More own entries than MAX_FOREGROUND in a shot: the code keeps the ones the shot is about - the singers of the shot
 * first, then in the order the shot's action names them - and drops the rest of the entries. The dropped stay in the
 * shot's characters, in the picture without a direction of their own, instead of costing another planner call.
 */
/** Who a shot is about first: by tier (lower first), then in the order the action names them, then as they came. */
function rankForeground(ids: string[], action: string, characters: Character[], tier: (id: string) => number): string[] {
    const named = readTokens(action, characters).ids
    const at = (id: string) => (named.includes(id) ? named.indexOf(id) : Number.MAX_SAFE_INTEGER)
    return [...ids].sort((a, b) => tier(a) - tier(b) || at(a) - at(b) || ids.indexOf(a) - ids.indexOf(b))
}

function trimForeground(
    people: NonNullable<ShotPlan['people']>,
    action: string,
    characters: Character[],
    singing: string[],
): {people: NonNullable<ShotPlan['people']>; dropped: string[]} {
    const ids = Object.keys(people)
    if (ids.length <= MAX_FOREGROUND) return {people, dropped: []}
    // the singers first, then in the order of the action's tokens: who it names first, it is about first
    const ranked = rankForeground(ids, action, characters, id => (singing.includes(id) ? 0 : 1))
    const keep = new Set(ranked.slice(0, MAX_FOREGROUND))
    return {people: Object.fromEntries(ids.filter(id => keep.has(id)).map(id => [id, people[id]!])), dropped: ids.filter(id => !keep.has(id))}
}

/** Whose instrument is heard in shot j. */
const heardIn = (props: ShotProps | undefined, j: number) => (props ?? []).filter(p => p.activePerShot[j] === true).map(p => p.characterId)

/**
 * A shot with more people than its size holds. "Leave out who the shot is not about" was not enough - the planner kept all
 * four of a band in medium shots, and a singer in a guitar solo sang in it with her mouth wide open. So the code picks who
 * stays, from the data alone: who sings in the shot, whose instrument is heard, then who the action names first - and the
 * problem names the others, heard off camera. If someone who sings or is heard has to go, a wide shot is offered instead.
 */
function crowdedShot(
    j: number,
    ids: string[],
    size: string,
    room: number,
    action: string,
    characters: Character[],
    singing: string[],
    heard: string[],
): {message: string; leave: string[]} {
    const rank = (id: string) => (singing.includes(id) ? 0 : heard.includes(id) ? 1 : 2)
    const ranked = rankForeground(ids, action, characters, rank)
    const names = (list: string[]) => list.map(id => nameOfId(characters, id)).join(', ')
    const keep = ids.filter(id => ranked.indexOf(id) < room)
    const leave = ids.filter(id => ranked.indexOf(id) >= room)
    const needed = leave.filter(id => rank(id) < 2)
    const message =
        `shot ${j + 1}: ${ids.length} people (${names(ids)}) in ${size === 'extreme' ? 'an extreme close-up' : `a ${size} shot`}, which holds at most ${room} - the shot is about ${names(keep)}: ` +
        `take ${names(leave)} out of its "characters" and "people" and do not name them in its "action" or "rest" - heard is not seen, they are off camera` +
        (needed.length ? `; or make it a wide shot, since ${names(needed)} ${needed.length > 1 ? 'are' : 'is'} heard in it` : '')
    return {message, leave}
}

/**
 * Experimental (#1250): who is in shot j of a beat and how big the shot is, from the song alone - the model writes what they
 * do. A shot that opens a clip is wide with everyone heard (the clip starts on the place); a part one player leads with
 * nobody singing is a close shot of that player; otherwise close, medium and wide take turns, the singers first and one
 * player heard in it after them (#1411), turned by the shot's number so not always the same player is in front. Undefined where
 * nobody sings or plays, and in a video without players (a story video): the model's own choice.
 * shortcut: a fixed close / medium / wide turn - upgrade to the song's loudness (quiet holds close, loud goes wide) if the cuts feel mechanical
 */
export function shotCast(j: number, singers?: ShotSingers, props?: ShotProps, opens: number[] = []): {size: (typeof SIZES)[number]; ids: string[]} | undefined {
    const turn = turnCast(j, singers, props, opens)
    if (!turn) return undefined
    const {focus, band, ...cast} = turn
    // a shot that goes on the clip of the one before is never its size: two medium shots in one clip, the same place and
    // two players alike, and the video model morphed one into the other - the guitarist kept the bass (#1452)
    if (j === 0 || opens.includes(j + 1) || shotCast(j - 1, singers, props, opens)?.size !== cast.size) return cast
    return cast.size === 'wide' ? {size: 'medium', ids: focus} : {size: 'wide', ids: band}
}

function turnCast(j: number, singers?: ShotSingers, props?: ShotProps, opens: number[] = []) {
    const sing = sungBy(singers, j)
    const heard = (props ?? []).filter(p => p.activePerShot[j])
    const players = heard.map(p => p.characterId).filter(id => !sing.includes(id))
    const turned = players.map((_, k) => players[(k + j) % players.length]!)
    // a wide shot shows the whole band on the stage - the silent ones too, at rest (the model named them all, and rightly)
    const band = [...new Set([...sing, ...players, ...(singers?.singerIds ?? []), ...(props ?? []).map(p => p.characterId)])]
    // only a band video: in a story video the singer is one of the story's people, and a shot of the singer alone pushed the
    // others out (herz-aus-blut: the doctor in 27 shots instead of 53) - there the model chooses
    if (!props?.length || (!sing.length && !players.length)) return undefined
    // a clip opens on the place: wide or medium, never closer (the planner's opensClip rule) - medium, or nearly every shot was wide
    // a medium shot is about one player (#1411): with all of them sharp, everyone played at once and off the beat
    const focus = [...sing, ...turned.slice(0, 1)].slice(0, SHOT_ROOM.medium!)
    if (opens.includes(j + 1)) return {...(j % 2 ? {size: 'wide' as const, ids: band} : {size: 'medium' as const, ids: focus}), focus, band}
    const lead = heard.find(p => p.howPerShot?.[j]?.leads)
    if (lead && !sing.length) return {size: 'close' as const, ids: [lead.characterId], focus, band}
    const turn = j % 3
    if (turn === 0) {
        const close = sing.length ? sing.slice(0, SHOT_ROOM.close!) : turned.slice(0, 1)
        // every other close turn of one person is an extreme close-up - without it they were gone (14 of 118 shots on main, 1 here)
        return {size: close.length === 1 && j % 6 === 0 ? ('extreme' as const) : ('close' as const), ids: close, focus, band}
    }
    if (turn === 1) return {size: 'medium' as const, ids: focus, focus, band}
    return {size: 'wide' as const, ids: band, focus, band}
}

/** What makes a shot the same clip as another: the same action, size and people - empty for a shot without an action. */
const shotKey = (s: ShotPlan) => (normalized(s.action) ? JSON.stringify([normalized(s.action), s.size, s.characters, s.people]) : '')
// the framing said for a size the fallback below gives a shot - the clip prompt reads the framing, not the size
const FRAMING_OF = {wide: 'wide shot', medium: 'medium shot', close: 'close-up', extreme: 'extreme close-up'} as const

/**
 * A shot that is still another shot of its beat after the repair (the repair copied again), or one of a beat kept from a run before
 * the check: it becomes the same action in another size, one that holds its people and is not taken by that action yet. The shot
 * count stays - the cuts are fixed, and a missing shot repeats the last one. No call. Returns what was changed, for the log.
 */
export function varyRepeatedShots(plan: BeatShots): string[] {
    const notes: string[] = []
    const seen = new Map<string, number>()
    plan.shots = plan.shots.map((s, j) => {
        const key = shotKey(s)
        const first = key ? seen.get(key) : undefined
        if (first === undefined) {
            if (key) seen.set(key, j)
            return s
        }
        const people = s.characters?.length ?? 0
        const size = (['medium', 'close', 'wide', 'extreme'] as const).find(size => {
            const room = SHOT_ROOM[size]
            return size !== s.size && (room === undefined || people <= room) && !seen.has(shotKey({...s, size}))
        })
        if (!size) {
            notes.push(`shot ${j + 1} repeats shot ${first + 1} and no other size holds its people - it stays`)
            return s
        }
        const varied = {...s, size, framing: FRAMING_OF[size]}
        seen.set(shotKey(varied), j)
        notes.push(`shot ${j + 1} repeated shot ${first + 1} - now a ${FRAMING_OF[size]} of it`)
        return varied
    })
    return notes
}

export function readBeatPlan(
    raw: unknown,
    beat: StoryBeat,
    characters: Character[],
    needed: number,
    singers?: ShotSingers,
    props?: ShotProps,
    opens?: number[],
): ReadPlan | undefined {
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
    const rawShots = Array.isArray(raw) ? raw : o && Array.isArray(o.shots) ? o.shots : undefined
    if (!rawShots?.length) return undefined
    const issues: Issue[] = []
    const notes: string[] = []
    const onScreen = characters.filter(c => beat.characterIds.includes(c.id))
    const problem = (shot: number | undefined, message: string, leave?: string[]) =>
        issues.push({...(shot !== undefined ? {shot} : {}), message, ...(leave ? {leave} : {})})

    const shots = rawShots.map((entry, j): ShotPlan => {
        const e: Record<string, unknown> = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {action: entry}
        let action = text(e.action)
        const names = Array.isArray(e.characters) ? e.characters.map(text).filter(Boolean) : []
        const ids = [
            ...new Set(
                names.flatMap(name => {
                    const found = characterOf(characters, name)
                    if (!found) problem(j, `shot ${j + 1}: "${name}" is not one of the characters`)
                    return found ? [found.id] : []
                }),
            ),
        ]
        let people: NonNullable<ShotPlan['people']> = {}
        if (e.people && typeof e.people === 'object' && !Array.isArray(e.people)) {
            for (const [who, entry] of Object.entries(e.people as Record<string, unknown>)) {
                const found = characterOf(characters, who)
                const p = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
                if (!found || !(text(p.state) || text(p.frame) || text(p.motion))) continue
                // somebody described but not listed is in the picture too
                if (!ids.includes(found.id)) ids.push(found.id)
                people[found.id] = {
                    ...(text(p.state) ? {state: text(p.state)} : {}),
                    ...(text(p.frame) ? {frame: text(p.frame)} : {}),
                    ...(text(p.motion) ? {motion: text(p.motion)} : {}),
                    ...(yes(p.singing) ? {singing: true} : {}),
                    // the planner's own word in a field of its own ("face: seen|hidden"), never read out of "frame"
                    ...(text(p.face).toLowerCase().startsWith('hidden') ? {faceHidden: true} : {}),
                    ...playingOf(p.playing),
                }
            }
        }
        // experimental (#1250): the song decides who is in the shot and how big it is (shotCast) - the model was told, the code
        // holds to it; in a wide shot the model may add whoever is not of the band (the crowd)
        const forced = shotCast(j, singers, props, opens)
        if (forced) {
            const band = new Set([...(singers?.singerIds ?? []), ...(props ?? []).map(p => p.characterId)])
            const want = [...forced.ids, ...(forced.size === 'wide' ? ids.filter(id => !band.has(id) && !forced.ids.includes(id)) : [])]
            for (const id of Object.keys(people)) if (!want.includes(id)) delete people[id]
            ids.splice(0, ids.length, ...want)
        }
        // a soloist is seen (#1256): their face and body carry the shot - a headbang the beat wrote had Kael's face behind his hair
        const soloist = props?.find(p => p.howPerShot?.[j]?.leads)?.characterId
        if (soloist && people[soloist]?.faceHidden) {
            const {faceHidden: _, ...rest} = people[soloist]!
            people[soloist] = rest
            notes.push(`shot ${j + 1}: ${nameOfId(characters, soloist)} leads - the face is seen`)
        }
        const trimmed = trimForeground(people, action, characters, sungBy(singers, j))
        if (trimmed.dropped.length) {
            people = trimmed.people
            notes.push(
                `shot ${j + 1}: ${trimmed.dropped.length + MAX_FOREGROUND} people had an own entry - ${trimmed.dropped.map(id => nameOfId(characters, id)).join(', ')} kept without one`,
            )
        }
        // the shot's text names someone who is not in it: the video model draws a stranger for a name without a picture -
        // read from the tokens of the text ({Name}), and a token that is nobody of the cast is asked again
        const written = readTokens(
            [action, text(e.view), text(e.camera), text(e.rest), ...Object.values(people).flatMap(p => [p.state ?? '', p.frame ?? '', p.motion ?? ''])].join(
                ' ',
            ),
            characters,
        )
        for (const token of written.unknown)
            problem(j, `shot ${j + 1}: "{${token}}" is not one of the characters - write the names of the cast in braces, exactly as in "cast"`)
        // anybody of the cast the text names and the shot does not show - also somebody not in this beat at all (Gemma wrote the
        // band into beats of only two of them); only people of the beat can be put in the shot
        const named = characters.filter(c => !ids.includes(c.id) && written.ids.includes(c.id))
        const strangers = named.filter(c => onScreen.includes(c))
        // the shot has room for them (its size holds them, a wide shot holds everybody): the code puts them in the shot and the
        // beat costs no second answer (#1262) - a shot without a size is asked again
        const shotSize = forced?.size ?? SIZES.find(s => s === text(e.size).toLowerCase())
        const holds = shotSize === 'wide' ? Number.MAX_SAFE_INTEGER : shotSize ? SHOT_ROOM[shotSize]! : 0
        // a clip starts on the picture of the place: told in the rules, and a close opening is asked again
        if (opens?.includes(j + 1) && (shotSize === 'close' || shotSize === 'extreme'))
            problem(j, `shot ${j + 1}: it opens a clip, so it is a wide or medium shot with the place behind the people ("size: wide" or "size: medium")`)
        if (strangers.length && !forced && ids.length + strangers.length <= holds) {
            ids.push(...strangers.map(c => c.id))
            notes.push(`shot ${j + 1}: the text names ${strangers.map(c => c.name).join(', ')} - put in the shot's characters`)
        }
        const unseen = named.filter(c => !ids.includes(c.id))
        if (unseen.length) {
            // experimental (#1250): a small model names people the shot does not show (Gemma: 42 of 118 shots even after a repair
            // round) - the code cuts the parts of the text about them, no second answer; "rest" about them is dropped. Only the
            // name swapped for "someone off camera" put a person with a borrowed face at the synth (render test, slot-022)
            const strangers = unseen
            const mentions = (t: string) => strangers.some(c => t.includes(`{${c.name}}`))
            const hide = (t: string) => {
                // the parts between commas, semicolons and full stops; a part about an unseen person goes
                const kept = t.split(/(?<=[.;,])\s+/).filter(part => !mentions(part))
                const cut = kept
                    .join(' ')
                    .replace(/[,;]\s*$/, '')
                    .trim()
                return cut ? (/[.!?]$/.test(cut) ? cut : `${cut}.`) : strangers.reduce((s, c) => s.split(`{${c.name}}`).join('someone off camera'), t)
            }
            action = hide(action)
            e.rest = mentions(text(e.rest)) ? '' : text(e.rest)
            for (const p of Object.values(people)) for (const k of ['state', 'frame', 'motion'] as const) if (p[k]) p[k] = hide(p[k]!)
            notes.push(`shot ${j + 1}: the text named ${strangers.map(c => c.name).join(', ')}, who are not seen - written out`)
        }
        // the planner's own word that the shot is outside the place of the beat (#823): the clip has a picture of the place only - a
        // camera in the corridor looking at a closed door showed the model nothing it had a picture of
        if (/^\s*no\b/i.test(text(e.inside)))
            problem(
                j,
                `shot ${j + 1}: the camera or somebody in it is outside the place of this beat - the clip has a picture of the place only: take the shot from inside the place (a doorway is looked at from inside, whoever comes in comes through it), and inside: yes`,
            )
        // a line is sung: the singer is usually in the picture - but may be heard off screen (a shot of the room, of the one they sing to),
        // so this is a note and no problem: a problem sends the beat to the model again, and half of such rewrites were only this
        const lineSingers = sungBy(singers, j)
        if (lineSingers.length && !lineSingers.some(id => ids.includes(id)))
            notes.push(`shot ${j + 1}: a line of ${lineSingers.map(id => nameOfId(characters, id)).join(' and ')} is sung in it, they are heard off screen`)
        // a singer of the line in the picture without an entry of their own has no place in it: the clip said only "in the frame",
        // and the video model put the singer somewhere - popping up behind the guitarist (tides-261115, slot-008)
        for (const id of lineSingers.filter(id => ids.includes(id) && !people[id]))
            problem(
                j,
                `shot ${j + 1}: ${nameOfId(characters, id)} sings in this shot and is in the picture - an entry in "people" for ${nameOfId(characters, id)}: where they are, how the camera sees them, what they do, singing: yes`,
            )
        const unison = unisonChecks(j, people, characters)
        const music = musicChecks(j, people, characters, singers, props)
        for (const message of [...unison.problems, ...music.problems]) problem(j, message)
        notes.push(...unison.notes, ...music.notes)
        const size = forced?.size ?? SIZES.find(s => s === text(e.size).toLowerCase())
        // a framing that cannot hold its people: the video model squeezes them together - it pulled a drummer away from
        // her kit, dropped the singer and shrank the faces when a "medium close-up" had all four of a band in it
        const room = size ? SHOT_ROOM[size] : undefined
        if (room !== undefined && ids.length > room) {
            const crowded = crowdedShot(j, ids, size!, room, action, characters, sungBy(singers, j), heardIn(props, j))
            problem(j, crowded.message, crowded.leave)
        } else if (ids.length > MAX_FOREGROUND && size !== 'wide')
            notes.push(`shot ${j + 1}: ${ids.length} people in a "${text(e.framing) || 'shot'}" (size ${size ?? 'not given'})`)
        // three or more people: everybody moves (the prompt asks for it) - what the code can tell without reading the
        // words is a person with an entry of their own and no motion, who is then left standing in the reference pose
        const motionless = ids.filter(id => people[id] && !people[id]!.motion)
        if (ids.length >= 3 && motionless.length)
            notes.push(
                `shot ${j + 1}: ${motionless.map(id => nameOfId(characters, id)).join(', ')} ${motionless.length > 1 ? 'have' : 'has'} no motion in a shot of ${ids.length} people`,
            )
        return {
            action,
            ...(text(e.framing) ? {framing: text(e.framing)} : {}),
            ...(text(e.camera) ? {camera: text(e.camera)} : {}),
            ...(text(e.view) ? {view: text(e.view)} : {}),
            ...(e.hold === true ? {hold: true} : {}),
            ...(size ? {size} : {}),
            ...(yes(e.risky) ? {risky: true} : {}),
            // [] is a shot of the place alone - left out, compose would pick somebody of the cast for it (#1296)
            characters: ids,
            ...(Object.keys(people).length ? {people} : {}),
            ...(said(e.rest) ? {rest: said(e.rest)} : {}),
        }
    })
    // a call of later shots sees the shots written before it and copied them word for word (narziss: beat-16 shots 5-7 = 1-3):
    // the video model renders the same clip twice. The same action in another size or with other people is another clip.
    const seen = new Map<string, number>()
    shots.forEach((s, j) => {
        if (!s.action) problem(j, `shot ${j + 1}: every shot needs an action`)
        const key = shotKey(s)
        const first = key ? seen.get(key) : undefined
        if (first !== undefined)
            problem(j, `shot ${j + 1}: the action repeats shot ${first + 1} word for word - write what happens next, a new movement or a new detail`)
        else if (key) seen.set(key, j)
    })

    const ends: Record<string, string> = {}
    if (o?.ends && typeof o.ends === 'object' && !Array.isArray(o.ends)) {
        for (const [who, where] of Object.entries(o.ends as Record<string, unknown>)) {
            const found = characterOf(characters, who)
            if (found && text(where)) ends[found.id] = text(where)
        }
    }
    // padded or cut below so the run goes on, but the planner is asked again: repeated shots read as "the same action, closer"
    if (shots.length !== needed) problem(undefined, `shot count: needed ${needed}, got ${shots.length}`)
    const sized = Array.from({length: needed}, (_, j) => shots[Math.min(j, shots.length - 1)]!)
    for (const token of readTokens(text(o?.staging), characters).unknown)
        problem(0, `the staging: "{${token}}" is not one of the characters - write the names of the cast in braces, exactly as in "cast"`)
    return {
        notes,
        plan: {...(text(o?.staging) ? {staging: text(o?.staging)} : {}), ...(Object.keys(ends).length ? {ends} : {}), shots: sized, tokens: true},
        problems: issues.map(i => i.message),
        issues,
    }
}

/**
 * The planner's answer in the line format (index.ts, step 11b) as the object readBeatPlan reads. One field per line:
 *   STAGING: ...            (first call of a beat)
 *   SHOT 1
 *   framing: / size: wide|medium|close|extreme / camera: / view: / inside: yes|no / hold: yes|no / risky: yes|no / characters: A, B / action: ... / rest: ...
 *   person: A | state: ... | frame: ... | motion: ... | playing: <what the hands do on the instrument>|no | singing: yes|no | face: seen|hidden
 *   START                   (the blocking call)
 *   start: A | where they are when the beat starts
 *   ENDS
 *   end: A | where they are when the beat is over
 * Lines of JSON are no better than a quote in the middle of a sentence, and a broken bracket cost a whole beat; here
 * a line that does not fit is just skipped. Markdown around a key (bullets, bold, fences) is tolerated.
 */
/** The fields of a "person:" line and of a shot, as the planner prompt asks for them (lib/shot-planner.ts) - a field not in here is skipped. */
export const PERSON_FIELDS = ['state', 'frame', 'motion', 'playing', 'singing', 'face'] as const
export const SHOT_FIELDS = ['framing', 'size', 'camera', 'view', 'inside', 'hold', 'risky', 'characters', 'action', 'rest'] as const
const personSplit = new RegExp(`\\s*\\|\\s*(?=(?:${PERSON_FIELDS.join('|')})\\s*:)`, 'i')
const personField = new RegExp(`^(${PERSON_FIELDS.join('|')})\\s*:\\s*(.*)$`, 'i')
const shotField = new RegExp(`^(${SHOT_FIELDS.join('|')})\\s*:\\s*(.*)$`, 'i')

export function parseShotLines(answer: string): {
    staging?: string
    starts: Record<string, string>
    ends: Record<string, string>
    shots: Record<string, unknown>[]
} {
    const shots: Record<string, unknown>[] = []
    const starts: Record<string, string> = {}
    const ends: Record<string, string> = {}
    let staging: string | undefined
    let current: Record<string, unknown> | undefined
    let inEnds = false
    for (const rawLine of answer.split(/\r?\n/)) {
        const line = rawLine
            .replace(/^\s*(?:[-*>]\s+|\d+\.\s+)?/, '')
            .replace(/\*\*/g, '')
            .replace(/^`+|`+$/g, '')
            .trim()
        if (!line || /^```/.test(line)) continue
        let m: RegExpMatchArray | null
        if ((m = line.match(/^staging\s*:\s*(.*)$/i))) {
            staging = m[1]!.trim()
            inEnds = false
            continue
        }
        if (/^shot\s*\d+\s*[:.\-]?\s*$/i.test(line)) {
            current = {characters: [] as string[], people: {} as Record<string, unknown>}
            shots.push(current)
            inEnds = false
            continue
        }
        if (/^ends\s*:?\s*$/i.test(line)) {
            inEnds = true
            current = undefined
            continue
        }
        if ((m = line.match(/^end\s*:\s*([^|]+?)\s*\|\s*(.+)$/i))) {
            ends[m[1]!.trim()] = m[2]!.trim()
            continue
        }
        if ((m = line.match(/^start\s*:\s*([^|]+?)\s*\|\s*(.+)$/i))) {
            starts[m[1]!.trim()] = m[2]!.trim()
            continue
        }
        if (/^start\s*:?\s*$/i.test(line)) {
            inEnds = false
            current = undefined
            continue
        }
        if (inEnds || !current) continue
        if ((m = line.match(/^person\s*:\s*(.+)$/i))) {
            const parts = m[1]!.split(personSplit)
            const name = parts[0]!.trim()
            const entry: Record<string, string> = {}
            for (const part of parts.slice(1)) {
                const kv = part.match(personField)
                if (kv) entry[kv[1]!.toLowerCase()] = kv[2]!.trim()
            }
            if (name) (current.people as Record<string, unknown>)[name] = entry
            continue
        }
        if ((m = line.match(shotField))) {
            const key = m[1]!.toLowerCase()
            const value = m[2]!.trim()
            if (key === 'hold') current.hold = /^(yes|true)\b/i.test(value)
            else if (key === 'risky') current.risky = /^(yes|true)\b/i.test(value)
            else if (key === 'characters')
                current.characters = value
                    .split(/\s*,\s*|\s+and\s+/)
                    .map(v => v.trim())
                    .filter(Boolean)
            else current[key] = value
        }
    }
    return {...(staging ? {staging} : {}), starts, ends, shots}
}
