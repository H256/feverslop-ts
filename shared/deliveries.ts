// Deliveries (#1277): how a video tells its story, as rules the code applies to the planned shots - not words in a prompt. The
// model writes the shots; the code decides cameras, how many shots show no face, how often a singer is on screen and how short a
// shot may be.

export type Delivery = {
    id: string
    name: string
    about: string
    /** the camera moves of its shots, taken in turn - [] leaves the planner's */
    cameras: string[]
    /** the share of shots without a face, 0-1 - never fewer than planned */
    inserts: number
    /** of the shots somebody sings in, the share that shows a singer, 0-1 */
    singer: number
    /** seconds: a shorter shot is joined with the one before it in its clip - 0 leaves the cuts */
    minShot: number
}

export const DELIVERIES: Delivery[] = [
    {id: 'music-video', name: 'Music video', about: 'Cut to the music, the singers in front.', cameras: [], inserts: 0.1, singer: 1, minShot: 0},
    {
        id: 'cinema',
        name: 'Cinema',
        about: 'Calm moves and longer shots, a story told beside the song.',
        cameras: ['the camera holds still', 'the camera pushes in slowly', 'the camera drifts sideways slowly', 'the camera cranes up slowly'],
        inserts: 0.15,
        singer: 0.7,
        minShot: 3,
    },
    {
        id: 'trailer',
        name: 'Trailer',
        about: 'Fast moves, many details.',
        cameras: ['the camera pushes in fast', 'the camera tracks quickly alongside', 'the camera cranes down fast', 'the camera whips round to its subject'],
        inserts: 0.3,
        singer: 0.5,
        minShot: 0,
    },
    {
        id: 'documentary',
        name: 'Documentary',
        about: 'Hand-held, watching, with the details of the place.',
        cameras: [
            'the hand-held camera follows closely',
            'the hand-held camera holds, breathing slightly',
            'the hand-held camera steps closer',
            'the hand-held camera pans to the side',
        ],
        inserts: 0.25,
        singer: 0.7,
        minShot: 2,
    },
    {
        id: 'lyric-video',
        name: 'Lyric video',
        about: 'Mostly places and things, the singer seldom.',
        cameras: ['the camera drifts sideways slowly', 'the camera creeps closer', 'the camera cranes up slowly'],
        inserts: 0.5,
        singer: 0.25,
        minShot: 3,
    },
    {
        id: 'horror',
        name: 'Horror',
        about: 'Creeping moves and held details.',
        cameras: ['the camera creeps almost imperceptibly closer', 'the camera holds still', 'the camera tilts up slowly', 'the camera drifts sideways slowly'],
        inserts: 0.25,
        singer: 0.6,
        minShot: 3,
    },
    {
        id: 'meditative',
        name: 'Meditative',
        about: 'Long shots, slow drift, much of the place.',
        cameras: ['the camera drifts sideways at a slow, even pace', 'the camera cranes up slowly', 'the camera creeps closer'],
        inserts: 0.35,
        singer: 0.5,
        minShot: 5,
    },
]

export const deliveryOf = (id: string) => DELIVERIES.find(d => d.id === id)
