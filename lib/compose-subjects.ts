import {MAX_REFERENCE_IMAGES} from '../comfy/helpers.ts'
import {groupMemberId} from './compose-assets.ts'
import {joinAnd} from './compose-text.ts'
import type {Input} from './compose.ts'
import {handsOf, type Character, type Location, type Slot, type StoryBeat} from './project.ts'

interface SubjectContext extends Pick<
    Input,
    'characterDescriptions' | 'characterDescriptionVariants' | 'locationDescriptions' | 'pinStartFrame' | 'propActivity' | 'props'
> {
    slot: Slot
    beat: StoryBeat
    location: Location | undefined
    startsFrom: string | undefined
    cast: Character[]
    memberCounts: Record<string, number>
    performed: (NonNullable<Slot['vocals']>[number] & {singerIds: string[]})[]
    singerIds: string[]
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
    cast,
    memberCounts,
    performed,
    singerIds,
    characterDescriptions,
    characterDescriptionVariants,
    locationDescriptions,
    pinStartFrame,
    propActivity,
    props,
}: SubjectContext) {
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
            // a prop that stands in a place (a drum kit) is not in the picture: the picture shows the player standing
            // with what they hold of it - a model given only that drew the player twice, at the kit and standing (#327)
            stationary: c.propCarried === false && c.prop ? c.prop : undefined,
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
        const count = s.kind === 'character' && s.isGroup ? beat.groupSize?.[s.id] : undefined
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

    // speaker ids (S1), (S2), ... in the order the singers first sing in this clip
    const singerSubjects = singerIds.map(id => castSubjects.find(s => s.id === id)).filter(s => s !== undefined)
    const speakerOf = (id: string) => `(S${singerIds.indexOf(id) + 1})`
    const voice = (s: {id: string; label: string}) => `${s.label} ${speakerOf(s.id)}`
    const vocals = performed.map(v => ({...v, singers: singerSubjects.filter(s => v.singerIds.includes(s.id))})).filter(v => v.singers.length)
    const performing = vocals.length > 0
    const voices = joinAnd(singerSubjects.map(voice))
    return {droppedProps, subjects, locationSubject, castSubjects, propSubjects, singerSubjects, speakerOf, voice, vocals, performing, voices}
}
