import {expect, test} from 'bun:test'
import {repeatedBeats} from './beat-repeats.ts'

test('a loop of beats counts its repeats, a story does not (#1305)', () => {
    const loop = ['{N} leans forward, his face inches from the water', '{N} pulls back slightly, his face splitting in the light']
    expect(repeatedBeats([...loop, ...loop, ...loop])).toBe(4)
    expect(repeatedBeats(['{N} sits by the pond at dawn', '{N} leans forward to the water', 'A leaf falls onto the pond', 'The villagers turn away'])).toBe(0)
})
