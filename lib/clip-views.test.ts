import {afterAll, describe, expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chainsOf, filterClips, shotRows, shotTypeOf} from '../shared/clip-views.ts'
import type {EditorClip, EditorFreshness} from '../shared/workspace.ts'
import {applyEdit, describeEdit} from './direction/edits.ts'
import {pinClip} from './editor/choices.ts'
import {freshness} from './provenance.ts'

// #1275: the clips as chains, the script's filters, the shot types - and a type switched by code.
const dir = mkdtempSync(join(tmpdir(), 'views-'))
afterAll(() => rmSync(dir, {recursive: true, force: true}))
const clip = (id: string, extra: Partial<EditorClip> = {}) =>
    ({id, start: 0, end: 4, group: 'Verse', context: {label: 'beat-01', text: 'A walk'}, shots: [], lines: [], marks: [], ...extra}) as unknown as EditorClip
const fresh: EditorFreshness = {clips: {'slot-002': 'stale', 'slot-003': 'pinned'}, pictures: {}}

describe('the views', () => {
    test('a chain is a clip and the ones that go on from it', () => {
        const clips = [clip('slot-001'), clip('slot-002', {startsFrom: 'slot-001'}), clip('slot-003'), clip('slot-004', {startsFrom: 'slot-002'})]
        expect(chainsOf(clips).map(c => c.clips.map(x => x.id))).toEqual([['slot-001', 'slot-002', 'slot-004'], ['slot-003']])
    })
    test('filters and search narrow the same list', () => {
        const video = {file: 'x', v: 1}
        const clips = [
            clip('slot-001'),
            clip('slot-002', {video}),
            clip('slot-003', {video, lines: [{at: 0, text: 'Mirror, mirror', who: 'T', line: 1}] as never}),
        ]
        const ids = (filters: Parameters<typeof filterClips>[2], search = '') => filterClips(clips, fresh, filters, search).map(c => c.id)
        expect(ids(['not-rendered'])).toEqual(['slot-001'])
        expect(ids(['flagged'])).toEqual(['slot-001', 'slot-002'])
        expect(ids(['pinned'])).toEqual(['slot-003'])
        expect(ids(['with-lines'], 'mirror walk')).toEqual(['slot-003'])
    })
    test('every shot with its time, the words over it and its type', () => {
        const shots = [
            {at: 0, cast: [{id: 'a', name: 'A', does: ['sings']}], directionId: 'b:shot1', people: []},
            {at: 2, cast: [], people: []},
        ] as never
        const rows = shotRows([clip('slot-001', {start: 8, end: 12, shots, lines: [{at: 0.5, end: 1.5, text: 'la', who: 'A', line: 1}] as never})])
        expect(rows.map(r => [r.start, r.seconds, r.words, r.type])).toEqual([
            [8, 2, 'la', 'singing'],
            [10, 2, '', 'insert'],
        ])
        expect(shotTypeOf({cast: [{id: 'a', name: 'A', does: []}]})).toBe('acting')
    })
})

describe('a type switched by code', () => {
    const data = {action: '{Mara} sings', characters: ['mara'], people: {mara: {singing: true, state: 'x'}}}
    const name = () => 'Mara'
    const edit = (type: 'singing' | 'playing' | 'insert') => ({id: 'e', scope: {kind: 'shot' as const, id: 'b:shot1'}, type})
    test('who sang plays, and an insert shows nobody - its words are to be rewritten', () => {
        expect(applyEdit(data, edit('playing'), name, false).data!.people).toEqual({mara: {playing: true, state: 'x'}})
        const insert = applyEdit(data, edit('insert'), name, false)
        expect(insert.data).toMatchObject({characters: [], people: {}})
        expect(insert.mentions).toBe(true)
        expect(applyEdit(data, edit('singing'), name, false)).toEqual({})
        expect(applyEdit({action: 'x', characters: []}, edit('singing'), name, false).issue).toContain('nobody')
        expect(describeEdit(edit('insert'), name)).toBe('nobody is seen in it')
    })
    test('a camera is set as written', () => {
        expect(applyEdit(data, {id: 'c', scope: {kind: 'global'}, camera: 'holds still'}, name, false).data!.camera).toBe('holds still')
    })
})

describe('pinning a clip', () => {
    test('a pinned clip is left alone, unpinned it is compared again', async () => {
        mkdirSync(join(dir, 'videos'), {recursive: true})
        const video = join(dir, 'videos', 'slot-001.mp4')
        writeFileSync(video, 'x')
        writeFileSync(`${video}.json`, JSON.stringify({fingerprint: 'old', seed: 3}))
        const target = {id: 'x', dir, kind: 'music' as const}
        await pinClip(target, 'slot-001', true)
        expect(freshness(video, 'new')).toBe('pinned')
        await pinClip(target, 'slot-001', false)
        expect(freshness(video, 'new')).toBe('stale')
        expect(JSON.parse(readFileSync(`${video}.json`, 'utf8')).seed).toBe(3)
        await expect(pinClip(target, 'slot-002', true)).rejects.toThrow('not rendered')
    })
})
