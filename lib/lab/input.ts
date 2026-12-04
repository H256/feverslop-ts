import {frameAt, MAX_CLIP_SEC} from '../frames.ts'
import type {LabInput} from '../../shared/lab.ts'

// What the Lab (#1276) renders: one clip by hand. The fields, the presets - structures to write over, not lists of words - and the
// checks of them.

export const emptyInput: LabInput = {
    style: '',
    place: '',
    person: '',
    personName: 'Alex',
    voice: '',
    size: 'medium shot',
    camera: 'the camera holds still',
    action: '',
    say: '',
    sound: '',
    seconds: 5,
    seed: -1,
    quality: 'draft',
    start: '',
    personPicture: '',
    placePicture: '',
}

/** Presets: whole inputs that render as they are, written so that each part is easy to replace. {person} stands for the person. */
export const PRESETS: Record<string, {title: string; input: Partial<LabInput>}> = {
    person: {
        title: 'A person in the shot',
        input: {
            style: 'a natural photographic film look, soft daylight',
            place: 'a quiet kitchen with a wooden table under a window on the left',
            person: 'a person of about forty with short dark hair, a grey knitted sweater and blue trousers',
            size: 'medium shot',
            camera: 'the camera pushes in slowly',
            action: '0-2.5: {person} stands at the table and looks down at a cup\n2.5-5: {person} lifts the cup with both hands and turns toward the window',
            sound: 'a quiet room, a clock, birds far off',
        },
    },
    continuing: {
        title: 'Continuing from a frame',
        input: {
            style: 'a natural photographic film look, soft daylight',
            place: 'a quiet kitchen with a wooden table under a window on the left',
            person: 'a person of about forty with short dark hair, a grey knitted sweater and blue trousers',
            camera: 'the camera holds still',
            action: '{person} goes on with the movement the picture shows and then stops',
            sound: 'a quiet room',
        },
    },
    line: {
        title: 'A line to the camera',
        input: {
            style: 'a natural photographic film look, soft evening light',
            place: 'a small living room with a lamp behind a green armchair',
            person: 'a person of about thirty with curly hair and a dark red shirt',
            voice: 'a calm voice of an adult, unhurried',
            size: 'medium close-up',
            camera: 'the camera holds still',
            action: '{person} looks into the camera and speaks',
            say: 'I did not think you would come back.',
            sound: 'a quiet room',
        },
    },
    musician: {
        title: 'A musician playing',
        input: {
            style: 'a concert film look, warm stage light against a dark hall',
            place: 'a small wooden stage with a stool and a microphone stand',
            person: 'a person of about fifty with a grey beard and a black shirt, holding an acoustic guitar',
            camera: 'the camera arcs slowly around the stage',
            action: '{person} sits on the stool and strums the guitar steadily, the left hand changing chords',
            sound: 'an acoustic guitar strummed steadily in a small hall',
        },
    },
    landscape: {
        title: 'No people: a landscape',
        input: {
            style: 'a wide cinematic film look, early morning light',
            place: 'a mountain lake with pine trees on the near shore and low mist over the water',
            size: 'wide shot',
            camera: 'the camera cranes up slowly',
            action: 'the mist drifts across the water and the light reaches the far slope',
            sound: 'wind in the trees, water against stones',
        },
    },
    object: {
        title: 'An object close up',
        input: {
            style: 'a still-life photographic look, one soft side light',
            place: 'a dark wooden desk with an old brass pocket watch lying open on it',
            size: 'extreme close-up',
            camera: 'the camera creeps closer',
            action: 'the second hand of the watch moves round, a reflection slides over the glass',
            sound: 'the ticking of a watch',
        },
    },
}

export const MIN_SECONDS = 1

export type Beat = {from: number; to: number; text: string}

/**
 * "What happens by the second": one line per stretch, "0-2.5: …". Without times the whole clip is one stretch. With times they
 * follow each other from 0 to the length of the clip.
 */
export function beatsOf(action: string, seconds: number): Beat[] {
    const lines = action
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
    if (!lines.length) throw new Error('what happens: at least one line')
    const timed = lines.map(line => /^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*s?\s*:\s*(.+)$/.exec(line))
    if (timed.every(match => !match)) {
        if (lines.length > 1) throw new Error('what happens: several lines need their times, like "0-2.5: …"')
        return [{from: 0, to: seconds, text: lines[0]!}]
    }
    const beats = timed.map((match, i) => {
        if (!match) throw new Error(`what happens: "${lines[i]}" has no times - like "0-2.5: …"`)
        return {from: Number(match[1]), to: Number(match[2]), text: match[3]!}
    })
    let at = 0
    for (const beat of beats) {
        if (Math.abs(beat.from - at) > 0.01 || beat.to <= beat.from)
            throw new Error(`what happens: the times follow each other from 0 - "${beat.from}-${beat.to}" does not go on at ${at}`)
        at = beat.to
    }
    if (Math.abs(at - seconds) > 0.01) throw new Error(`what happens: the times end at ${at} s, the clip has ${seconds} s`)
    return beats
}

/** The input with its preset under it and what is given over it - checked. Throws with what is wrong. */
export function labInput(given: Partial<LabInput> & {preset?: string}): LabInput {
    const preset = given.preset ? PRESETS[given.preset] : undefined
    if (given.preset && !preset) throw new Error(`no preset "${given.preset}" - ${Object.keys(PRESETS).join(', ')}`)
    const own = Object.fromEntries(Object.entries(given).filter(([key, value]) => value !== undefined && key !== 'preset' && key in emptyInput))
    const input = {...emptyInput, ...preset?.input, ...own} as LabInput
    // a length of its own and the preset's times do not fit: its action as one stretch
    if (own.seconds !== undefined && own.action === undefined && preset?.input.action && own.seconds !== (preset.input.seconds ?? emptyInput.seconds))
        input.action = preset.input.action
            .split('\n')
            .map(line => line.replace(/^[\d.\s-]+:\s*/, ''))
            .join(', then ')
    for (const [key, value] of Object.entries(input)) {
        if (typeof emptyInput[key as keyof LabInput] !== typeof value)
            throw new Error(`${key}: ${JSON.stringify(value)} is no ${typeof emptyInput[key as keyof LabInput]}`)
    }
    if (!input.place.trim()) throw new Error('the place is missing: what the clip shows (--place=, or a --preset=)')
    if (!(input.seconds >= MIN_SECONDS && input.seconds <= MAX_CLIP_SEC)) throw new Error(`seconds: ${MIN_SECONDS} to ${MAX_CLIP_SEC}, got ${input.seconds}`)
    if (!Number.isInteger(input.seed) || input.seed < -1) throw new Error(`seed: a whole number, -1 for a random one, got ${input.seed}`)
    if (input.quality !== 'draft' && input.quality !== 'final') throw new Error(`quality: draft or final, got "${input.quality}"`)
    const uses = `${input.action} ${input.say}`.includes('{person}') || !!input.say.trim()
    if (uses && !input.person.trim() && !input.personPicture.trim())
        throw new Error('somebody acts or speaks, and no person is described (--person=, or --person-picture=)')
    beatsOf(input.action, input.seconds)
    return input
}

export const labFrames = (input: LabInput) => frameAt(input.seconds)
