import {expect, test} from 'bun:test'
import {usedPictures} from './requests.ts'
import type {PictureJob} from '../render.ts'

const job = (kind: PictureJob['kind'], id: string, file: string) => ({kind, id, file, name: id, prompt: '', description: ''}) as PictureJob

test('only the pictures a clip shows are rendered: a place by its id, a group member by its file', () => {
    const pictures = [
        job('location', 'pond', 'assets/locations/pond.png'),
        job('location', 'tavern', 'assets/locations/tavern.png'),
        job('character', 'narcissus', 'assets/characters/narcissus.png'),
        job('character', 'kael', 'assets/characters/kael.png'),
        job('character', 'villagers-v0', 'assets/characters/villagers-v0.png'),
        job('character', 'villagers-v1', 'assets/characters/villagers-v1.png'),
    ]
    const clips = [
        {
            assets: {
                pictures: [
                    {kind: 'location', id: 'pond', file: 'assets/sequence/locations/pond/frames/frame_01.png'},
                    {kind: 'character', id: 'narcissus', file: 'assets/characters/narcissus.png'},
                    {kind: 'character', id: 'villagers', file: 'assets/characters/villagers-v1.png'},
                ],
            },
        },
    ]
    expect(usedPictures(pictures, clips).map(p => p.id)).toEqual(['pond', 'narcissus', 'villagers-v1'])
})
