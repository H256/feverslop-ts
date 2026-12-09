import {removeHeld} from './previous-output.ts'
import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ownSongOf, songFileOf} from './inputs.ts'

describe('songFileOf', () => {
    let dir: string
    const song = (name: string) => join(dir, 'input', name)

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'inputs-test-'))
        mkdirSync(join(dir, 'input'))
    })
    afterEach(() => removeHeld(dir))

    test('a song put in by hand is the own one, a generated one is not', () => {
        expect(ownSongOf(dir)).toBeUndefined()
        writeFileSync(song('song.mp3'), '')
        expect(ownSongOf(dir)).toBe(song('song.mp3'))
        writeFileSync(song('song.wav'), '')
        expect(ownSongOf(dir)).toBe(song('song.wav'))
        writeFileSync(song('song.wav.json'), '{}')
        expect(ownSongOf(dir)).toBeUndefined()
    })

    test('song.wav when there is no song yet', () => {
        expect(songFileOf(dir)).toBe(song('song.wav'))
    })

    test('a hand-supplied song.mp3 or song.flac', () => {
        writeFileSync(song('song.flac'), '')
        expect(songFileOf(dir)).toBe(song('song.flac'))
        writeFileSync(song('song.mp3'), '')
        expect(songFileOf(dir)).toBe(song('song.mp3'))
    })

    test('song.wav comes first', () => {
        for (const name of ['song.wav', 'song.mp3', 'song.flac']) writeFileSync(song(name), '')
        expect(songFileOf(dir)).toBe(song('song.wav'))
    })
})
