import type {AskOptions} from './llm.ts'
import type {MusicSection} from './project.ts'

// Where in a band video the band plays on screen (#1414): one call reads the parts of the song and says it for each, the code
// applies it to every shot by the part its clip lies in. Asked of the beats instead, a chorus came out a story beat - the beats are
// written before they are laid on the song, so no beat knows its part.

/** The parts of the song, each label once, in order of their first time. */
export const songParts = (sections: MusicSection[]) => [...new Set(sections.map(s => s.label))]

export function bandPartsPrompt(sections: MusicSection[], lyrics: string): AskOptions {
    const parts = songParts(sections)
    const lines = parts.map(label => {
        const of = sections.filter(s => s.label === label)
        const energy = of.reduce((sum, s) => sum + s.energy, 0) / of.length
        return `- ${JSON.stringify(label)}: ${of.map(s => `${Math.round(s.start)}-${Math.round(s.end)} s`).join(', ')}, loudness ${energy.toFixed(2)}`
    })
    return {
        reasoning: 'none',
        temperature: 0.2,
        instructions: 'You are a music video director. Answer only with JSON.',
        input: `A music video of a band alternates between the band performing on screen and a story told in pictures, where nobody plays an instrument. A band on screen all through is monotonous. Say for each part of the song whether the band performs on screen there (true) - only the choruses, the solos and the instrumental breaks between sung parts - or the story goes on (false) - everything else: the intro, the verses, the pre-chorus, the bridge and the ending. The story carries the video; the band is the lift of the loud parts. The loudness (0 quietest, 1 loudest of the song) and the lyrics may help where a name does not say it.

Parts of the song:
${lines.join('\n')}

Lyrics:
${lyrics}

JSON: {"band": {"<part>": true or false, ...}} - every part above, by its name.`,
        schema: {
            type: 'object',
            additionalProperties: false,
            required: ['band'],
            properties: {
                band: {type: 'object', additionalProperties: false, required: parts, properties: Object.fromEntries(parts.map(p => [p, {type: 'boolean'}]))},
            },
        },
        label: 'band parts',
    }
}

/** The answer, every part of the song once: a missing or wrong one is a band part, as before this existed. */
export function readBandParts(answer: unknown, sections: MusicSection[]): Record<string, boolean> {
    const band = answer && typeof answer === 'object' ? (answer as {band?: unknown}).band : undefined
    const said = band && typeof band === 'object' ? (band as Record<string, unknown>) : {}
    return Object.fromEntries(songParts(sections).map(p => [p, said[p] !== false]))
}
