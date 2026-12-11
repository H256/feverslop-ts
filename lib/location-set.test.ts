import {describe, expect, test} from 'bun:test'
import {buildClipRequests, type Input} from './compose.ts'
import {performersOf, setOf} from './pipeline/look.ts'
import type {Character, StoryBeat} from './project.ts'
import {locationLayoutPrompt} from './prompts.ts'
import {placeOf} from './shot-planner.ts'

// The set of a place in a band video (#1119): where the band plays, where a drum kit that stands there stands, where the
// audience watches from. tides-of-eternal-flame-261115: the kit was drawn as a picture of its own (propPictures), the place
// without it - and every beat put the kit and the audience somewhere else, the audience on the stage beside the singer.
const band: Character[] = [
    {id: 'maren', name: 'Maren', role: 'the singer'},
    {id: 'kael', name: 'Kael', role: 'guitarist', prop: 'black guitar', propStem: 'guitar'},
    {id: 'vex', name: 'Vex', role: 'drummer', prop: 'coral drum kit', propStem: 'drums', propCarried: false, propInHand: 'drumsticks', propPlace: 'hall'},
    {id: 'crowd', name: 'The audience', role: 'spectators', isGroup: true},
]

describe('the set of a place', () => {
    test('the players, the drum kit that stands there and the crowd have a place in it; a story without them has none', () => {
        expect(performersOf(band, 'hall')).toEqual([
            {name: 'Kael', role: 'guitarist', prop: 'black guitar'},
            {name: 'Vex', role: 'drummer', prop: 'coral drum kit', standing: true},
            {name: 'The audience', role: 'spectators', group: true},
        ])
        // the kit stands in the hall, not in the forest - and is not in the drummer's hands there (zz-stille-261118)
        expect(performersOf(band, 'forest').find(p => p.name === 'Vex')).toEqual({name: 'Vex', role: 'drummer'})
        expect(performersOf([{id: 'a', name: 'Ann', role: 'a girl'}], 'hall')).toEqual([])
        expect(performersOf([{id: 'a', name: 'Ann', role: 'an empress', prop: 'throne', propCarried: false}], 'hall')).toEqual([])
        // gefangen-261210: a singer and courtiers, no instrument - no band, nobody asks for a stage
        const court = [band[0]!, band[3]!]
        expect(performersOf(court, 'hall', ['maren'])).toEqual([])
        // a project planned with a stage all the same is told without it
        const layouts = {hall: {layout: 'A long hall.', views: [], set: {stage: 'The dais.', spots: {crowd: 'Before the dais.'}}}}
        expect(placeOf('hall', [{id: 'hall', name: 'Hall'}], {}, layouts, court)).not.toHaveProperty('set')
        expect(placeOf('hall', [{id: 'hall', name: 'Hall'}], {}, layouts, band)).toHaveProperty('set')
        // a singer has a place on the stage too - slot-033: Maren and Sera were both "in the centre of the stage"
        expect(performersOf(band, 'hall', ['maren'])[0]).toEqual({name: 'Maren', role: 'the singer', sings: true})
    })

    test('everybody of the band gets a place of their own on the stage, the singer and the players who carry theirs too', () => {
        const prompt = locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', performersOf(band, 'hall', ['maren'])).input
        expect(prompt).toContain('"name" exactly as below: "Maren", "Kael", "Vex", "The audience"')
        expect(prompt).toContain('- Maren: the singer - sings')
        expect(prompt).toContain('every one of them at a different place, none of two in the same one')
        // a singer and one guitarist, no crowd and no kit: a band, so a set
        const duo = performersOf(band.slice(0, 2), 'hall', ['maren'])
        expect(locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', duo).input).toContain('"name" exactly as below: "Maren", "Kael"')
        // a place of the story they may only walk through: the model may leave its stage empty, read from the story - not where
        // an instrument stands (the band plays there), not without a band (the prompt as before)
        const story = 'The duo walks the road at night.'
        const road = locationLayoutPrompt('Road', 'A road.', 'A long road.', duo, story).input
        expect(road).toContain('Or "" when the band does not play or sing on a stage here in the story below')
        expect(road).toContain(`The story of the video: ${story}\n\nPlace: Road`)
        const hall = locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', performersOf(band, 'hall', ['maren']), story).input
        expect(hall).not.toContain('Or ""')
        expect(hall).not.toContain('The story of the video')
        expect(locationLayoutPrompt('Road', 'A road.', 'A long road.', [], story).input).toBe(locationLayoutPrompt('Road', 'A road.', 'A long road.', []).input)
        // a singer alone is no band: no set, as before
        expect(locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', performersOf(band.slice(0, 1), 'hall', ['maren'])).input).not.toContain('"set"')
    })

    test('the layout is asked for the set only when there is a band or a crowd', () => {
        const withSet = locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', performersOf(band, 'hall'))
        expect(withSet.input).toContain('"set": where the people below have their fixed places')
        expect(withSet.input).toContain('"name" exactly as below: "Kael", "Vex", "The audience"')
        expect(withSet.input).toContain('- Vex: drummer - plays coral drum kit, which stands in the place')
        // zz-stille-261118 slot-007: the piano player at the back of the piano; tides-261115: "Vex plays behind the kit, facing
        // the throne" - the spot says only where the instrument stands, the clip says the player is on its playing side
        expect(withSet.input).toContain('only where that instrument stands - on the stage, at one fixed feature - and nothing of its player')
        expect((withSet.schema as {required: string[]}).required).toEqual(['layout', 'views', 'set'])
        const without = locationLayoutPrompt('Hall', 'A hall.', 'A long hall.', [])
        expect(without.input).not.toContain('"set"')
        expect((without.schema as {required: string[]}).required).toEqual(['layout', 'views'])
    })

    test('an answer becomes the set by character id; a name not in the cast is left out, no stage is no set', () => {
        const set = setOf(
            {
                stage: 'Between the throne and the mist column.',
                spots: [
                    {name: 'Vex', spot: 'The kit stands in front of the throne.'},
                    {name: 'Nobody', spot: 'Somewhere.'},
                ],
            },
            band,
        )
        expect(set).toEqual({stage: 'Between the throne and the mist column.', spots: {vex: 'The kit stands in front of the throne.'}})
        expect(setOf({stage: '', spots: []}, band)).toBeUndefined()
        expect(setOf(undefined, band)).toBeUndefined()
    })

    test('the blocking and the shot planner read the set by name', () => {
        const place = placeOf(
            'hall',
            [{id: 'hall', name: 'Hall'}],
            {hall: 'A long hall.'},
            {
                hall: {
                    layout: 'The throne at the back.',
                    views: [],
                    set: {stage: 'In front of the throne.', spots: {crowd: 'At the near end, facing the band.'}},
                },
            },
            band,
        )
        expect(place).toEqual({
            name: 'Hall',
            description: 'A long hall.',
            layout: 'The throne at the back.',
            set: {stage: 'In front of the throne.', spots: {'The audience': 'At the near end, facing the band.'}},
        })
    })
})

describe('the set in a clip', () => {
    const beat = {
        id: 'b1',
        order: 1,
        summary: 'The band plays.',
        moments: ['The band plays.'],
        locationId: 'hall',
        characterIds: ['vex', 'kael', 'crowd'],
        intensity: 0.5,
        weight: 1,
        kind: 'build',
        stateAfter: [],
    } as StoryBeat
    const input = (shot: string[]): Input => ({
        slots: [{id: 'slot-001', index: 0, section: 'A', start: 0, end: 4, bars: 2, energy: 0.5, lyrics: []}],
        mapping: [{slotId: 'slot-001', beatId: 'b1'}],
        beats: [beat],
        characters: band,
        locations: [{id: 'hall', name: 'Hall'}],
        characterDescriptions: {vex: 'A drummer.', kael: 'A guitarist.', crowd: 'A fan.'},
        locationDescriptions: {hall: 'A long hall.'},
        locationLayouts: {
            hall: {
                layout: 'The throne at the back.',
                set: {
                    stage: 'In front of the throne.',
                    spots: {vex: 'The kit stands between the pillars', crowd: 'At the near end, facing the band.', kael: 'Left.'},
                },
            },
        },
        lookBrief: '',
        music: {bpm: 120, durationSec: 4, downbeats: [0, 2], barEnergy: [0.5, 0.5], sections: []},
        language: 'English',
        stemsAvailable: false,
        shotMoments: {b1: {shots: [{action: 'The band plays.', characters: shot}]}},
    })

    test('the drum kit and the crowd of the clip have their fixed places in it; a carried guitar has none', () => {
        const prompt = buildClipRequests(input(['vex', 'kael', 'crowd']))[0]!.prompt
        expect(prompt).toContain('Fixed places in <Subject 1>, the same in every shot:')
        expect(prompt).toContain('Vex, at the coral drum kit, on the side it is played from, never at its back: The kit stands between the pillars;')
        expect(prompt).toContain('The audience: At the near end, facing the band')
        expect(prompt).not.toContain(': Left')
    })

    // #1411: by the label alone the drummer was drawn at the bass - a shot with two players says who is who
    test('a shot with two players says who is who; with one player it does not', () => {
        const prompt = buildClipRequests(input(['vex', 'kael']))[0]!.prompt
        expect(prompt).toContain(
            "Who is who in this shot: <Subject 2> is Vex, the band's only player of the coral drum kit, only ever at it; <Subject 3> is Kael, who plays the black guitar and no other instrument.",
        )
        expect(buildClipRequests(input(['kael']))[0]!.prompt).not.toContain('Who is who')
        // a prop written with its article: "the a black guitar" read wrong (zz-1411-silicon)
        const withArticle = {...input(['vex', 'kael']), characters: band.map(c => (c.id === 'kael' ? {...c, prop: 'a black guitar'} : c))}
        expect(buildClipRequests(withArticle)[0]!.prompt).toContain('Kael, who plays the black guitar and no other instrument')
    })

    // #1411: H3 strikes in even strokes, never in the song's rhythm - a guitar in a medium shot keeps the striking hand out of the frame
    test('the striking hand of a guitar in a medium shot: hidden by default, shown by the project or the shot', () => {
        const medium = (strikingHand?: 'hidden' | 'shown', shotChoices?: Record<string, {strikingHand?: 'hidden' | 'shown'}>) => ({
            ...input(['kael']),
            shotMoments: {b1: {shots: [{action: 'The band plays.', characters: ['kael'], size: 'medium' as const}]}},
            ...(strikingHand ? {strikingHand} : {}),
            ...(shotChoices ? {shotChoices} : {}),
        })
        const hidden = 'is seen from the chest up: the hand that strikes the strings stays below the frame'
        expect(buildClipRequests(medium())[0]!.prompt).toContain(hidden)
        expect(buildClipRequests(medium('shown'))[0]!.prompt).not.toContain(hidden)
        expect(buildClipRequests(medium('hidden', {'b1:shot1': {strikingHand: 'shown'}}))[0]!.prompt).not.toContain(hidden)
        expect(buildClipRequests(medium('shown', {'b1:shot1': {strikingHand: 'hidden'}}))[0]!.prompt).toContain(hidden)
        // a wide shot keeps the whole band, hands and all - and a drummer is no strummer
        const wide = {...medium(), shotMoments: {b1: {shots: [{action: 'The band plays.', characters: ['kael', 'vex'], size: 'wide' as const}]}}}
        expect(buildClipRequests(wide)[0]!.prompt).not.toContain(hidden)
    })

    // tides-261115, slot-040: "The audience, in the frame" - the crowd stood on the stage between the band
    test('somebody in a shot without an entry of their own is in their fixed place', () => {
        const prompt = buildClipRequests(input(['vex', 'kael', 'crowd']))[0]!.prompt
        expect(prompt).toContain(
            'The audience, nearest to the camera, their backs to it, facing the band - in their fixed place: At the near end, facing the band',
        )
        expect(prompt).not.toMatch(/The audience, in the frame/)
    })

    // #1421: "in their fixed place: Left; standing at the walkway" drew the person twice - a spot only for a player who plays, without
    // the planner's place; who does not play goes where the planner put them
    test('a player who plays is at their spot without another place; who does not play is where the planner put them', () => {
        const staged = (playing: boolean) => ({
            ...input(['kael']),
            shotMoments: {
                b1: {
                    shots: [
                        {
                            action: 'The band plays.',
                            characters: ['kael'],
                            people: {kael: {state: 'standing at the left walkway', motion: 'nods', ...(playing ? {playing: true, plays: 'strums'} : {})}},
                        },
                    ],
                },
            },
        })
        const plays = buildClipRequests(staged(true))[0]!.prompt
        expect(plays).toContain('in their fixed place: Left; ')
        expect(plays).not.toContain('standing at the left walkway')
        const still = buildClipRequests(staged(false))[0]!.prompt
        expect(still).toContain('standing at the left walkway')
        expect(still).not.toContain('in their fixed place: Left')
    })

    // #1422 took the spot of a singer without an instrument: in a shot of the band playing she sings from her place on the stage again;
    // where nobody plays (a story scene with singing) she is where the planner put her
    test('a singer of a band shot is at her spot; without the band playing she is where the planner put her', () => {
        const sung = (kaelPlays: boolean): Input => {
            const base = input(['maren', 'kael'])
            return {
                ...base,
                slots: [{...base.slots[0]!, vocals: [{line: 0, text: 'la la', start: 0.2, end: 3.5, words: []}]}],
                singing: {singers: ['maren'], lines: [{line: 0, text: 'la la', singers: ['maren']}]},
                characterDescriptions: {...base.characterDescriptions, maren: 'A singer.'},
                locationLayouts: {
                    hall: {
                        ...base.locationLayouts!.hall!,
                        set: {...base.locationLayouts!.hall!.set!, spots: {...base.locationLayouts!.hall!.set!.spots, maren: 'Centre.'}},
                    },
                },
                shotMoments: {
                    b1: {
                        shots: [
                            {
                                action: 'The band plays.',
                                characters: ['maren', 'kael'],
                                people: {
                                    maren: {state: 'standing by the door'},
                                    kael: {state: 'by the wall', ...(kaelPlays ? {playing: true, plays: 'strums'} : {})},
                                },
                            },
                        ],
                    },
                },
            }
        }
        const band = buildClipRequests(sung(true))[0]!.prompt
        expect(band).toContain('in their fixed place: Centre; ')
        expect(band).not.toContain('standing by the door')
        const story = buildClipRequests(sung(false))[0]!.prompt
        expect(story).toContain('standing by the door')
        expect(story).not.toContain('in their fixed place: Centre')
    })

    // #1421: "{Kael}'s black guitar rests against the bench" from an earlier beat drew a second guitar beside the one he played
    test('a fact about the instrument of a player is no continuity of a later clip; other facts are', () => {
        const before = {
            ...beat,
            id: 'b0',
            order: 0,
            tokens: true,
            stateAfter: [
                {fact: "{Kael}'s black guitar rests against the bench", place: false, about: "{Kael}'s black guitar"},
                {fact: "{Kael}'s jacket is torn", place: false, about: "{Kael}'s jacket"},
            ],
        } as StoryBeat
        const two = {
            ...input(['kael']),
            slots: [
                {id: 'slot-001', index: 0, section: 'A', start: 0, end: 4, bars: 2, energy: 0.5, lyrics: []},
                {id: 'slot-002', index: 1, section: 'A', start: 4, end: 8, bars: 2, energy: 0.5, lyrics: []},
            ],
            mapping: [
                {slotId: 'slot-001', beatId: 'b0'},
                {slotId: 'slot-002', beatId: 'b1'},
            ],
            beats: [before, {...beat, tokens: true}],
            music: {bpm: 120, durationSec: 8, downbeats: [0, 2, 4, 6], barEnergy: [0.5, 0.5, 0.5, 0.5], sections: []},
        }
        const prompt = buildClipRequests(two)[1]!.prompt
        expect(prompt).toContain('jacket is torn')
        expect(prompt).not.toContain('rests against the bench')
    })

    test('a clip without them says nothing of the set', () => {
        expect(buildClipRequests(input(['kael']))[0]!.prompt).not.toContain('Fixed places')
    })

    // tides-261115 slot-028: every player placed in the frame on their own - the singer was drawn big among the crowd in front of
    // the camera, three renders of three; slot-025: the crowd faced the camera. The crowd first, backs to the lens, the band beyond it
    test('a shot of the crowd with the band: the crowd first with its back to the camera, the band as one group far beyond it', () => {
        const prompt = buildClipRequests(input(['vex', 'kael', 'crowd']))[0]!.prompt
        expect(prompt).toMatch(
            /In frame: <Subject \d+>, The audience, nearest to the camera, their backs to it, facing the band - in their fixed place: At the near end, facing the band; far beyond <Subject \d+>, small on the stage: <Subject \d+>, Vex, at the coral drum kit/,
        )
        expect(prompt).toContain('Both are on the stage, far from the camera and small in the picture; nobody of the band is among')
        const without = buildClipRequests(input(['vex', 'kael']))[0]!.prompt
        expect(without).not.toContain('far beyond')
        expect(without).not.toContain('far from the camera')
    })
})
