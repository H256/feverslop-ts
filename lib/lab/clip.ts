import {buildFilmClipRequests, type FilmClipRequest} from '../film/compose.ts'
import type {FilmCast, Screenplay, Shot} from '../film/types.ts'
import {pictureAsset} from '../compose.ts'
import type {PictureJob} from '../render.ts'
import type {LabInput} from '../../shared/lab.ts'
import {beatsOf, labFrames} from './input.ts'

// The clip of a Lab input, built by the composer of a film (lib/film/compose.ts, #1276) - the same sections and the same words a
// film's clip gets, so what a Lab render shows carries over. A film's composer, not a music video's: it needs no song, the video
// model makes the sound from the words.

const PERSON = 'person'
const PLACE = 'place'
const START = 'start-picture'

const sentence = (text: string) => text.trim().replace(/[.\s]+$/, '')

export function labClip(input: LabInput): {clip: FilmClipRequest; pictures: PictureJob[]; cast: FilmCast} {
    const hasPerson = !!(input.person.trim() || input.personPicture.trim())
    const name = input.personName.trim() || 'Alex'
    const person = sentence(input.person) || 'the person of the reference picture'
    const place = sentence(input.place)
    const cast: FilmCast = {
        characters: hasPerson
            ? [{id: PERSON, name, aliases: [name], role: 'the person of the shot', appearance: person, voice: input.voice.trim() || 'a clear, natural voice'}]
            : [],
        locations: [{id: PLACE, name: 'the place', aliases: ['the place'], description: place}],
    }
    const say = input.say.trim()
    const beats = beatsOf(input.action, input.seconds)
    const shots: Shot[] = beats.map((beat, i) => {
        const named = beat.text.replaceAll('{person}', name)
        // in the shot when the stretch names them, or when there is only the one stretch of a clip with a person
        const inShot = hasPerson && (beat.text.includes('{person}') || beats.length === 1)
        return {
            framing: input.size.trim() || 'medium shot',
            camera: input.camera.trim() || 'the camera holds still',
            characters: inShot ? [PERSON] : [],
            action: `${sentence(named)}.`,
            lines: say && i === 0 ? [0] : [],
            seconds: beat.to - beat.from,
            ...(i > 0 ? {continues: true} : {}),
        }
    })
    const screenplay: Screenplay = {
        title: 'lab',
        language: 'en',
        scenes: [
            {
                id: 's1',
                setting: 'INT',
                location: 'the place',
                time: 'this moment',
                elements: say ? [{type: 'dialogue', speaker: name, text: say, kind: 'spoken'}] : [],
            },
        ],
    }
    const frames = labFrames(input)
    const [clip] = buildFilmClipRequests({
        screenplay,
        cast,
        clips: [
            {
                id: 'clip-001',
                index: 0,
                sceneId: 's1',
                opensScene: !input.start.trim(),
                shots,
                seconds: input.seconds,
                frameStart: 0,
                frames,
                ...(input.start.trim() ? {startsFrom: START} : {}),
            },
        ],
        soundscapes: {s1: input.sound.trim() ? `${sentence(input.sound)}.` : ''},
        stagings: {s1: ''},
        voices: {s1: false},
        characterDescriptions: {[PERSON]: person},
        locationDescriptions: {[PLACE]: place},
        lookBrief: sentence(input.style),
        // a start picture is pinned as the first frame by the render, as a continuing clip's is
        pinStartFrame: true,
    })
    const style = sentence(input.style)
    const picture = (kind: 'character' | 'location', id: string, title: string, prompt: string, description: string): PictureJob => ({
        kind,
        id,
        name: title,
        file: pictureAsset(kind, id),
        prompt: [style, prompt].filter(Boolean).join('. ') + '.',
        description,
    })
    const pictures = [
        picture('location', PLACE, 'the place', `${place}. A picture of the empty place, nobody in it`, place),
        ...(hasPerson
            ? [
                  picture(
                      'character',
                      PERSON,
                      name,
                      `${person}. A full-length picture of this one person, standing, facing the camera, on a plain light grey backdrop`,
                      person,
                  ),
              ]
            : []),
    ]
    return {clip: clip!, pictures, cast}
}
