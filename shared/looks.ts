// Looks (#1277): how the picture looks, chosen apart from how the video tells its story (shared/deliveries.ts). A look is a style
// line for the look of the whole, instructions for describing people, and how a reference picture is framed in it. The tags of
// before are looks now; free text goes on top (input/style.txt). No brand and no artist is named.

export const LOOK_GROUPS = ['live', 'animation', 'drawn', 'retro', 'genre', 'mine'] as const
export type LookGroup = (typeof LOOK_GROUPS)[number]

export type Look = {
    id: string
    name: string
    group: LookGroup
    /** goes into the style the look of the whole is written from */
    style: string
    /** instructions to the language model for describing a person in this look */
    people: string
    /** how a reference picture is framed in this look */
    framing: string
    /** the clip workflows it was seen to hold on - another one is said to be untested */
    testedOn: string[]
}

const LIVE_PEOPLE =
    'Describe people as a camera sees real people: skin with its pores, lines and unevenness, eyes of natural size, features that are not quite symmetrical, hair with loose strands.'
const LIVE_FRAMING = 'A photograph taken on set: natural proportions, real fabric, one person lit as in the film.'
const ANIMATED_PEOPLE =
    'Describe people by the design a drawn or built character has: silhouette, proportions, a few strong shapes and flat areas of colour, the same few details every time.'
const ANIMATED_FRAMING = 'A model sheet of the production: the character alone, clean outlines or surfaces, flat even light.'

const look = (id: string, name: string, group: LookGroup, style: string, people = LIVE_PEOPLE, framing = LIVE_FRAMING, testedOn: string[] = []): Look => ({
    id,
    name,
    group,
    style,
    people,
    framing,
    testedOn,
})

export const LOOKS: Look[] = [
    // the look of a run without any style, which the projects of this repository are rendered with
    look('natural', 'Natural film', 'live', 'live action, a natural photographic film look, true colours', LIVE_PEOPLE, LIVE_FRAMING, [
        'h3-ref2video-prism-2pass',
    ]),
    look('cinematic', 'Cinematic', 'live', 'live action, cinematic'),
    look('anime', 'Anime', 'animation', 'anime', ANIMATED_PEOPLE, ANIMATED_FRAMING),
    look('claymation', 'Claymation', 'animation', 'claymation, hand-built figures and sets', ANIMATED_PEOPLE, ANIMATED_FRAMING),
    look('watercolour', 'Watercolour', 'drawn', 'watercolour illustration on textured paper', ANIMATED_PEOPLE, ANIMATED_FRAMING),
    look('ink', 'Ink drawing', 'drawn', 'ink drawing with a limited wash of colour', ANIMATED_PEOPLE, ANIMATED_FRAMING),
    look('vintage-film', 'Vintage film', 'retro', 'vintage film'),
    look('vhs', 'VHS', 'retro', 'VHS'),
    look('noir', 'Noir', 'genre', 'noir'),
    look('epic', 'Epic', 'genre', 'epic'),
    look('fantasy', 'Fantasy', 'genre', 'fantasy'),
    look('cyberpunk', 'Cyberpunk', 'genre', 'cyberpunk'),
    look('dreamy', 'Dreamy', 'genre', 'dreamy'),
]

export const testedOn = (look: Look, workflow: string) => look.testedOn.includes(workflow)
