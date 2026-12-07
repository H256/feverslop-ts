import {type AskOptions, askJson} from './llm.ts'
import type {Character, PropStem} from './project.ts'

// How each player plays their instrument, written once per project (#1409). Asked per shot, the planner wrote racing fretting
// hands, "arms a blur" and "a storm of staccato hits" despite its calm rule, and the video model drew constant flailing. One calm,
// instrument-true form per player - the drums split by limb (hi-hat, snare, bass drum), a guitar with a still fretting hand - won
// the A/B on two songs. The clips put it in wherever the instrument is heard all through a shot.

export type Player = {name: string; role: string; prop: string; layer: PropStem}

/** Everybody who plays an instrument of the song: a prop bound to a stem. */
export const playersOf = (characters: Character[]): (Player & {id: string})[] =>
    characters.filter(c => c.prop?.trim() && c.propStem).map(c => ({id: c.id, name: c.name, role: c.role, prop: c.prop!, layer: c.propStem!}))

/** The music the forms are written for: the tempo and whatever the inputs say of the song's style. */
export type SongContext = {bpm?: number; musicStyle?: string; look?: string}

export function playingFormsPrompt(players: Player[], song: SongContext): AskOptions {
    return {
        reasoning: 'none',
        maxTokens: 512 + players.length * 160,
        instructions: 'You are an expert music video director and session musician. You answer only with JSON.',
        input: `These characters play in the band of a music video:
${JSON.stringify(players)}

The song: ${JSON.stringify({bpm: song.bpm ? Math.round(song.bpm) : undefined, musicStyle: song.musicStyle || undefined, look: song.look || undefined})}

For each of them, write how they play their instrument whenever it is heard steadily: one calm, steady way of playing that a video model can draw, the way a player of this song's genre plays this instrument, as one phrase without the player's name, without "he"/"she", starting with the playing itself.
- Split it by what each hand (and foot) does, small and steady: a drummer keeps a groove - one stick on the hi-hat or ride in small steady strokes, the other on the snare on the backbeat, a foot on the bass drum pedal, the arms low and close to the kit; a guitarist plays short, clipped strokes of the picking hand near the bridge while the fretting hand stays in one place on the neck; a bassist plucks steadily with two fingers while the other hand moves only a little; a keyboard player presses chords with both hands close to the keys.
- Add one small movement of the body that goes with the beat (the head nods, the body rocks gently).
- Never fast hands: no runs, sweeps, racing up and down the neck, blurs, flurries, storms of hits, hammering everything, arms flying high.
- Nothing about the look, the light, the story or feelings.
Answer only with JSON in this format, one entry for each character above, named exactly as above:
{"forms": [{"name": "", "form": ""}]}`,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['forms'],
            properties: {
                forms: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['name', 'form'],
                        properties: {name: {type: 'string'}, form: {type: 'string'}},
                    },
                },
            },
        },
    }
}

/** The answer by character id; a player the answer leaves out, or gives no form, has none (the plan's own words stay for them). */
export function formsById(players: (Player & {id: string})[], answer: {forms?: {name: string; form: string}[]}): Record<string, string> {
    const forms: Record<string, string> = {}
    for (const p of players) {
        const form = answer.forms
            ?.find(f => f.name === p.name)
            ?.form.trim()
            .replace(/[.\s]+$/, '')
        if (form) forms[p.id] = form
    }
    return forms
}

export async function askPlayingForms(players: (Player & {id: string})[], song: SongContext): Promise<Record<string, string>> {
    if (!players.length) return {}
    const answer = await askJson<{forms?: {name: string; form: string}[]}>(
        playingFormsPrompt(
            players.map(({id: _id, ...p}) => p),
            song,
        ),
    )
    return formsById(players, answer)
}
