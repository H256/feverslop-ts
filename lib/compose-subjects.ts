import {MAX_REFERENCE_IMAGES} from '../comfy/helpers.ts'
import {groupMemberId} from './compose-assets.ts'
import {joinAnd, legacyNames} from './compose-text.ts'
import type {Input} from './compose.ts'
import {handsOf, type Location, type ShotPlan, type Slot, type StoryBeat} from './project.ts'
import {replaceTokens} from './refs.ts'
import {escapeRegExp} from './shot-plan.ts'
import {splitBySinger} from './singing-parts.ts'

interface SubjectContext extends Pick<
    Input,
    | 'characterDescriptions'
    | 'characterDescriptionVariants'
    | 'locationDescriptions'
    | 'pinStartFrame'
    | 'propActivity'
    | 'props'
    | 'characters'
    | 'singing'
    | 'lyricsTiming'
> {
    slot: Slot
    beat: StoryBeat
    location: Location | undefined
    startsFrom: string | undefined
    staging: string | undefined
    state: string[]
    flatShotMoments: ShotPlan[] | undefined
    planTokens: boolean
    beatTokens: boolean
    idsIn: (text: string, tokens: boolean) => string[]
    memberCounts: Record<string, number>
}

export interface ClipLabels {
    onlyCast(text: string, tokens: boolean): boolean
    replace(text: string, tokens: boolean): string
    replaceBareNames(text: string): string
}

export type ClipSubjects = ReturnType<typeof buildSubjects>

// Subject N is always defined by Picture N. A group character (memberCounts[id] > 1) rotates through its
// member pictures by slot index (groupMemberId) - computed once here so the picture file (pictureId) and
// the description bound to it (from characterDescriptionVariants) always agree on which member this is;
// resolving them separately previously let a shot's text describe one member while showing another's
// picture, which the video model resolved by drifting the whole shot toward whichever member the text
// described.
export function buildSubjects({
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
    singing,
    lyricsTiming,
    characterDescriptions,
    characterDescriptionVariants,
    locationDescriptions,
    pinStartFrame,
    propActivity,
    props,
}: SubjectContext) {
    // a clip has only the people of its own shots as references - a piece of a fight clip as any other: fewer pictures,
    // nobody to strike by mistake. The whole cast of the beat gave a clip of a band's drummer and singer all four players
    // and their instruments: the singer came out at the drum kit. A plan whose shots don't say who they show (from before
    // shot people) keeps the beat's cast, as does one that shows nobody at all
    const inShots =
        flatShotMoments?.length && (slot.micro || flatShotMoments.every(s => Array.isArray(s.characters)))
            ? new Set(flatShotMoments.flatMap(s => s.characters ?? []))
            : undefined
    const shotIds = inShots && (slot.micro || inShots.size > 0) ? inShots : undefined
    // a singer no shot of the clip shows is heard off camera (#1450): given lips to move, the video model put her face on
    // whoever was in the picture - the guitarist sang with her face and hair
    // shortcut: per clip, not per shot - a singer seen in one shot still has lips to move over the others
    const onScreen = (id: string) => !shotIds || shotIds.size === 0 || shotIds.has(id)
    // performance mode: the parts of lines sung in this clip, each with its singer(s) - split where a singer changes within a line
    const lineOf = new Map(singing?.lines.map(l => [l.line, l]))
    const performed =
        singing && slot.vocals
            ? slot.vocals
                  .flatMap(v => splitBySinger(v, slot.start, lineOf.get(v.line), lyricsTiming, singing.singers))
                  .map(({singers, ...v}) => ({...v, singerIds: singers.filter(id => characters.some(c => c.id === id) && onScreen(id))}))
                  .filter(v => v.singerIds.length)
            : []
    // the singers are always on screen, first, in the order they sing - even if the beat forgot them
    const singerIds = [...new Set(performed.flatMap(v => v.singerIds))]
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
    const droppedProps: string[] = []
    const base = [
        ...(location ? [{label: '<Subject 1>', name: location.name, kind: 'location' as const, id: location.id}] : []),
        ...cast.map(c => ({
            label: '',
            name: c.name,
            kind: 'character' as const,
            id: c.id,
            role: c.role,
            prop: c.prop,
            propStem: c.propStem,
            isGroup: c.isGroup,
            alike: c.alike,
            hands: handsOf(c),
            playingForm: c.playingForm,
            // an instrument that stands in a place (a drum kit) is not in the picture: the picture shows the player standing
            // with what they hold of it - a model given only that drew the player twice, at the kit and standing (#327).
            // Only an instrument of the song, and only where it stands: an empress's throne tied her to it in every place,
            // and she was drawn on it and a second time where the shot had her (gefangen-261210)
            stationary:
                c.propStem && c.propCarried === false && c.prop && (!c.propPlace || c.propPlace === location?.id)
                    ? c.prop.replace(/^(a|an|the) +/i, '')
                    : undefined,
            // the subject of the character's prop picture (config.propPictures), and on that one the subject of its owner
            propLabel: undefined as string | undefined,
            owner: undefined as string | undefined,
        })),
    ].map((s, n) => {
        const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
        const variant = members > 1 ? slot.index % members : 0
        const pictureId = members > 1 ? groupMemberId(s.id, variant) : s.id
        const description =
            s.kind === 'location' ? (locationDescriptions[s.id] ?? '') : (characterDescriptionVariants?.[s.id]?.[variant] ?? characterDescriptions[s.id] ?? '')
        // how many of a group the beat shows together (Beat.groupSize) - stated in the subject definition so the
        // video model does not pick the number itself (it drew six of "the other five")
        // A group of a handful is never more than its member pictures: eight asked of five came out with the same faces twice. A
        // number far above them is a crowd, and stays one (tides-261115: a crowd of 20)
        const asked = s.kind === 'character' && s.isGroup ? beat.groupSize?.[s.id] : undefined
        const count = asked !== undefined && members > 1 && asked <= 2 * members ? Math.min(asked, members) : asked
        return {
            ...s,
            label: `<Subject ${n + 1}>`,
            picture: `<Picture ${n + 1}>`,
            pictureId,
            description,
            count,
            companions: [] as string[],
            // the group's members without a picture in this clip, in words
            others: [] as string[],
            companionOf: undefined as string | undefined,
        }
    })
    // A group the beat shows several of at once (Beat.groupSize > 1) gets more of its member pictures, each a subject of
    // its own next to the group's: with one picture for all of them, two of the group in one frame came out as the same
    // person (#9). The text still names the group by its own subject; wherever it is in the frame, these are named with
    // it. Only the picture slots left over are used - a member of a group gives way before anybody else.
    let free = MAX_REFERENCE_IMAGES - base.length - (startsFrom && !pinStartFrame ? 1 : 0)
    // config.propPictures: the prop of each character in the clip, after the characters and before a group's other members -
    // the props of the players heard in this clip first. A prop that does not fit is drawn from its words, as without the setting
    type CastSubject = Extract<(typeof base)[number], {kind: 'character'}>
    const heardHere = (s: CastSubject) => s.propStem !== undefined && (propActivity?.[s.propStem] ?? []).some(r => r.end > slot.start && r.start < slot.end)
    const owners = base.filter((s): s is CastSubject => s.kind === 'character' && props?.[s.id] !== undefined)
    const propSubjects: (Omit<CastSubject, 'kind'> & {kind: 'prop'})[] = []
    for (const owner of [...owners.filter(heardHere), ...owners.filter(s => !heardHere(s))]) {
        const prop = props![owner.id]!
        if (free <= 0) {
            droppedProps.push(prop.id)
            continue
        }
        free--
        const n = base.length + propSubjects.length + 1
        propSubjects.push({
            ...owner,
            kind: 'prop',
            id: prop.id,
            name: prop.name,
            label: `<Subject ${n}>`,
            picture: `<Picture ${n}>`,
            pictureId: prop.id,
            description: prop.description,
            prop: undefined,
            propStem: undefined,
            stationary: undefined,
            isGroup: undefined,
            count: undefined,
            companions: [],
            owner: owner.label,
        })
        owner.propLabel = `<Subject ${n}>`
    }
    const companions: typeof base = []
    for (const s of base) {
        const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
        if (s.kind !== 'character' || !s.isGroup || s.alike || !s.count || s.count < 2 || members < 2) continue
        const first = slot.index % members
        for (let m = 1; m < Math.min(s.count, members) && free > 0; m++, free--) {
            const n = base.length + propSubjects.length + companions.length + 1
            const variant = (first + m) % members
            companions.push({
                ...s,
                label: `<Subject ${n}>`,
                picture: `<Picture ${n}>`,
                pictureId: groupMemberId(s.id, variant),
                description: characterDescriptionVariants?.[s.id]?.[variant] ?? characterDescriptions[s.id] ?? '',
                companions: [],
                companionOf: s.label,
            })
            s.companions.push(`<Subject ${n}>`)
        }
    }
    // a group with more members than pictures in the clip: the members without a picture here are said in words, by the
    // first sentence of their description (who they are, not the costume they share). With one picture, one person
    // described and "keep their face from the picture", a crowd of 20 came out as 20 copies of her (tides-261115, slot-014)
    for (const s of base) {
        const members = s.kind === 'character' ? (memberCounts[s.id] ?? 1) : 1
        if (s.kind !== 'character' || !s.isGroup || s.alike || members < 2 || (s.count !== undefined && s.count <= s.companions.length + 1)) continue
        const first = slot.index % members
        s.others = Array.from(
            {length: members - 1 - s.companions.length},
            (_, m) => characterDescriptionVariants?.[s.id]?.[(first + s.companions.length + 1 + m) % members],
        )
            .map(d => (d?.split(/(?<=\.)\s/)[0] ?? '').trim().replace(/\.$/, ''))
            .map(d => d.charAt(0).toLowerCase() + d.slice(1))
            .filter(d => d)
    }
    const subjects = [...base, ...propSubjects, ...companions]
    const locationSubject = subjects.find(s => s.kind === 'location')
    const castSubjects = base.filter(s => s.kind === 'character')

    // a character of the clip becomes its <Subject N>, anybody else their plain name: from the {Name} tokens of the text,
    // or - in a beat or plan from before them - from the name or id ("Der Mann", "der-mann") written in it
    // a name the planner wrote without its braces ("keeping Elias centred" in a camera line) is the same person: the label too
    // (#824) - the name as the cast spells it, a whole word, the case kept, so that a name that is also a word is not hit
    const replaceBareNames = (text: string) =>
        castSubjects.reduce((t, s) => t.replace(new RegExp(`(?<![\\w{])${escapeRegExp(s.name)}(?![\\w}])`, 'g'), s.label), text)
    const labels: ClipLabels = {
        // a clip of its shots' people names nobody else: the model fills a name it has no picture for with a copy of one it has
        onlyCast: (text, tokens) => !shotIds || idsIn(text, tokens).every(id => cast.some(c => c.id === id)),
        replace: (text, tokens) =>
            tokens
                ? replaceBareNames(replaceTokens(text, characters, c => castSubjects.find(s => s.id === c.id)?.label ?? c.name))
                : castSubjects.reduce((t, s) => t.replace(legacyNames(s), s.label), text),
        replaceBareNames,
    }

    // speaker ids (S1), (S2), ... in the order the singers first sing in this clip
    const singerSubjects = singerIds.map(id => castSubjects.find(s => s.id === id)).filter(s => s !== undefined)
    const speakerOf = (id: string) => `(S${singerIds.indexOf(id) + 1})`
    const voice = (s: {id: string; label: string}) => `${s.label} ${speakerOf(s.id)}`
    const vocals = performed.map(v => ({...v, singers: singerSubjects.filter(s => v.singerIds.includes(s.id))})).filter(v => v.singers.length)
    const performing = vocals.length > 0
    const voices = joinAnd(singerSubjects.map(voice))
    return {
        dropped,
        droppedProps,
        shotIds,
        labels,
        plannedIds,
        singerIds,
        subjects,
        locationSubject,
        castSubjects,
        propSubjects,
        singerSubjects,
        speakerOf,
        voice,
        vocals,
        performing,
        voices,
    }
}
