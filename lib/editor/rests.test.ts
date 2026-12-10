import {expect, test} from 'bun:test'
import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readRests} from '../rests.ts'
import {writeRests} from './rests.ts'
import type {EditorTarget} from './project.ts'

test('the workspace writes the pauses as lines of input/rests.txt, checked as the file is (#1406)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rests-'))
    const target = {dir, id: 'p', kind: 'music'} as EditorTarget
    expect(readRests(dir)).toEqual([])
    const saved = await writeRests(target, [{stem: 'bass', start: 80, end: 105.5}])
    expect(saved).toEqual({rests: [{stem: 'bass', start: 80, end: 105.5}], changed: true})
    expect(readFileSync(join(dir, 'input', 'rests.txt'), 'utf8')).toBe('bass 1:20.0-1:45.5\n')
    expect(readRests(dir)).toEqual([{stem: 'bass', start: 80, end: 105.5}])
    expect((await writeRests(target, [{stem: 'bass', start: 80, end: 105.5}])).changed).toBe(false)
    await expect(writeRests(target, [{stem: 'kazoo', start: 1, end: 2}])).rejects.toThrow('rests.txt line 1')
    expect((await writeRests(target, [])).rests).toEqual([])
    expect(readRests(dir)).toEqual([])
    // four writes under the project lock: about 5 s on Windows, like the other lock tests
}, 30_000)
