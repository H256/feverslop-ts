import {describe, expect, test} from 'bun:test'
import type {Project} from '../project.ts'
import {applyTiming, outdatedClips, timingView, wordsToPlace} from './timing.ts'
import {translate, validateWords} from '../../client/src/features/timing/edit.ts'

// two clips: slot-001 0-4 s (beat b1), slot-002 4-8 s (beat b2). Line 0 "we rise" in the first, line 1 "and fall" in the
// second - but line 1 is barely found: its words are a guess at 6 s, the singer really sings it at 2.5 s, in the first clip
const words = (texts: string[], at: number) => texts.map((text, n) => ({text, start: at + n * 0.5, end: at + n * 0.5 + 0.4}))
const project = (): Project => {
    const timing = {
        lines: [
            {line: 0, sectionIndex: 0, section: 'Verse', text: 'we rise', start: 0.5, end: 1.4, words: words(['we', 'rise'], 0.5), confidence: 1},
            {line: 1, sectionIndex: 0, section: 'Verse', text: 'and fall', start: 6, end: 6.9, words: words(['and', 'fall'], 6), confidence: 0.2},
        ],
    }
    const slot = (id: string, start: number, end: number) => ({id, index: 0, section: 'Verse', start, end, bars: 2, energy: 0.5, lyrics: []})
    return {
        music: {durationSec: 8} as Project['music'],
        lyricsTiming: timing,
        timeline: {
            maxClipSec: 8,
            barsPerSlot: 2,
            aligned: true,
            sections: [],
            slots: [
                {...slot('slot-001', 0, 4), vocals: [{line: 0, text: 'we rise', start: 0.5, end: 1.4, words: words(['we', 'rise'], 0.5)}]},
                {...slot('slot-002', 4, 8), vocals: [{line: 1, text: 'and fall', start: 2, end: 2.9, words: words(['and', 'fall'], 2)}]},
            ],
        },
        mapping: [
            {slotId: 'slot-001', beatId: 'b1'},
            {slotId: 'slot-002', beatId: 'b2'},
        ],
        beats: [{id: 'b1'}, {id: 'b2'}] as Project['beats'],
        shotMoments: {b1: {shots: []}, b2: {shots: []}} as unknown as Project['shotMoments'],
    }
}
const requests = [
    {id: 'slot-001', beatId: 'b1'},
    {id: 'slot-002', beatId: 'b2'},
]
const at = (start: number) => [
    {start, end: start + 0.4},
    {start: start + 0.5, end: start + 0.9},
]

describe('applyTiming - words moved by hand', () => {
    test('a guessed line moved into the clip before: both clips sing something else, both beats are planned again', () => {
        const data = project()
        const result = applyTiming(data, {lines: [{line: 1, words: at(2.5)}]}, requests)
        expect(result).toEqual({changed: [1], slots: ['slot-001', 'slot-002'], replanned: ['b1', 'b2'], staleClips: ['slot-001', 'slot-002'], crossing: []})
        const line = data.lyricsTiming!.lines[1]!
        expect([line.start, line.end, line.confidence, line.byHand]).toEqual([2.5, 3.4, 1, true])
        expect(line.words.map(w => w.text)).toEqual(['and', 'fall'])
        expect(data.timeline!.slots[0]!.vocals!.map(v => v.line)).toEqual([0, 1])
        expect(data.timeline!.slots[1]!.vocals).toEqual([])
        expect(data.shotMoments).toEqual({})
    })

    test('moved within its clip: only that clip and its beat', () => {
        const data = project()
        const result = applyTiming(data, {lines: [{line: 1, words: at(5)}]}, requests)
        expect(result.slots).toEqual(['slot-002'])
        expect(result.replanned).toEqual(['b2'])
        expect(Object.keys(data.shotMoments!)).toEqual(['b1'])
    })

    test('a cut that falls into a moved word is named', () => {
        const result = applyTiming(
            project(),
            {
                lines: [
                    {
                        line: 1,
                        words: [
                            {start: 3.4, end: 3.8},
                            {start: 3.9, end: 4.3},
                        ],
                    },
                ],
            },
            requests,
        )
        expect(result.crossing).toEqual([{line: 1, word: 'fall', cut: 4}])
    })

    test('the same times are no change', () => {
        const data = project()
        expect(applyTiming(data, {lines: [{line: 1, words: at(6)}]}, requests).changed).toEqual([])
        expect(Object.keys(data.shotMoments!)).toEqual(['b1', 'b2'])
    })

    test('times of the alignment finer than a millisecond, given back as they were (bun run timing --set): no change, not by hand', () => {
        const data = project()
        const fine = data.lyricsTiming!.lines[1]!.words.map(w => ({...w, start: w.start + 0.00012, end: w.end + 0.00012}))
        data.lyricsTiming!.lines[1]!.words = fine
        expect(applyTiming(data, {lines: [{line: 1, words: fine.map(w => ({start: w.start, end: w.end}))}]}, requests).changed).toEqual([])
        expect(data.lyricsTiming!.lines[1]!.byHand).toBeUndefined()
    })

    test('refuses what cannot be', () => {
        const apply =
            (words: {start: number; end: number}[], line = 1) =>
            () =>
                applyTiming(project(), {lines: [{line, words}]}, requests)
        expect(apply(at(2), 9)).toThrow('no sung line 9')
        expect(apply([{start: 1, end: 2}])).toThrow('has 2 words, not 1')
        expect(
            apply([
                {start: 2, end: 2.02},
                {start: 2.5, end: 3},
            ]),
        ).toThrow('shorter than')
        expect(
            apply([
                {start: 2, end: 2.6},
                {start: 2.5, end: 3},
            ]),
        ).toThrow('starts before')
        expect(
            apply([
                {start: 7.5, end: 7.9},
                {start: 7.95, end: 8.5},
            ]),
        ).toThrow('outside the song')
        expect(() => applyTiming({}, {lines: []}, requests)).toThrow('no timing')
    })
})

describe('applyTiming - a line left out', () => {
    test('left out, no clip sings it and its beat is planned again; sung again, it is back where it was', () => {
        const data = project()
        const result = applyTiming(data, {lines: [{line: 1, off: true}]}, requests)
        expect(result).toEqual({changed: [1], slots: ['slot-002'], replanned: ['b2'], staleClips: ['slot-002'], crossing: []})
        expect(data.lyricsTiming!.lines[1]!.off).toBe(true)
        expect(data.lyricsTiming!.lines[1]!.words.map(w => w.start)).toEqual([6, 6.5])
        expect(data.timeline!.slots[1]!.vocals).toEqual([])
        expect(timingView('/nowhere', data, requests)!.lines[1]!.off).toBe(true)

        const back = applyTiming(data, {lines: [{line: 1, off: false}]}, requests)
        expect(back.changed).toEqual([1])
        expect(data.lyricsTiming!.lines[1]!.off).toBeUndefined()
        expect(data.timeline!.slots[1]!.vocals!.map(v => v.line)).toEqual([1])
    })

    test('left out as it is, or neither words nor off: nothing changes, or it is refused', () => {
        const data = project()
        expect(applyTiming(data, {lines: [{line: 1, off: false}]}, requests).changed).toEqual([])
        expect(() => applyTiming(data, {lines: [{line: 1}]}, requests)).toThrow('neither words nor "off"')
    })
})

describe('timingView', () => {
    test('per line its words, whether it is a guess and the beats it is sung in; the cuts with their beats', () => {
        const view = timingView('/nowhere', project(), requests)!
        expect(view.lines[1]).toEqual({
            line: 1,
            section: 'Verse',
            text: 'and fall',
            words: words(['and', 'fall'], 6),
            estimated: true,
            byHand: false,
            beats: ['b2'],
        })
        expect(view.lines[0]!.estimated).toBe(false)
        expect(view.cuts).toEqual([
            {id: 'slot-001', start: 0, end: 4, beat: 'b1'},
            {id: 'slot-002', start: 4, end: 8, beat: 'b2'},
        ])
        expect(view.duration).toBe(8)
    })

    test('a line found sung nowhere gets its words laid out from its place, to be dragged; unmoved they are not saved', () => {
        const data = project()
        Object.assign(data.lyricsTiming!.lines[1]!, {start: 6, end: 6, words: [], confidence: 0})
        const line = timingView('/nowhere', data, requests)!.lines[1]!
        expect(line.unplaced).toBe(true)
        expect(line.words).toEqual([
            {text: 'and', start: 6, end: 6.4},
            {text: 'fall', start: 6.4, end: 6.8},
        ])
        expect(applyTiming(data, {lines: [{line: 1, words: line.words}]}, requests).changed).toEqual([])
        expect(data.lyricsTiming!.lines[1]!.words).toEqual([])
        // dragged where it is sung: it has its words from then on
        expect(applyTiming(data, {lines: [{line: 1, words: at(2.5)}]}, requests).changed).toEqual([1])
        expect(data.lyricsTiming!.lines[1]!.words.map(w => w.text)).toEqual(['and', 'fall'])
        expect(timingView('/nowhere', data, requests)!.lines[1]!.unplaced).toBeUndefined()
    })

    test('a line placed by hand is no longer a guess', () => {
        const data = project()
        applyTiming(data, {lines: [{line: 1, words: at(5)}]}, requests)
        expect(timingView('/nowhere', data, requests)!.lines[1]!.estimated).toBe(false)
    })
})

describe('outdatedClips - the clips that do not know a move yet', () => {
    // the requests of the last plan run: what each clip says is sung, and when (clip-relative, with its singers)
    const sung = (id: string, line: number, text: string, from: number, to: number) => ({
        id,
        beatId: id === 'slot-001' ? 'b1' : 'b2',
        vocals: [{at: from, end: to, line, text, singers: [{id: 'a', subject: 'Ann', speaker: '(S1)'}]}],
    })
    const planned = () => [sung('slot-001', 0, 'we rise', 0.5, 1.4), sung('slot-002', 1, 'and fall', 2, 2.9)]
    const withSinging = (
        data: Project,
        singing = {
            singers: ['a'],
            lines: [
                {line: 0, text: 'we rise', singers: ['a']},
                {line: 1, text: 'and fall', singers: ['a']},
            ],
        },
    ) => ({...data, singing})

    test('what the last plan run saw is up to date', () => {
        expect(outdatedClips(withSinging(project()), planned())).toEqual([])
    })
    test('a line moved since: both clips, with the line - the one it left and the one it went into', () => {
        const data = withSinging(project())
        applyTiming(data, {lines: [{line: 1, words: at(2.5)}]}, requests)
        expect(outdatedClips(data, planned())).toEqual([
            {clip: 'slot-001', lines: [1]},
            {clip: 'slot-002', lines: [1]},
        ])
        expect(timingView('', data, planned())!.outdated).toHaveLength(2)
    })
    test('a move within what a frame of rounding gives is none', () => {
        const data = withSinging(project())
        data.timeline!.slots[1]!.vocals![0]!.start += 0.05
        expect(outdatedClips(data, planned())).toEqual([])
    })
    test('a line the singing does not have is sung by everybody, as the request has it; one nobody sings is not expected in it', () => {
        const data = withSinging(project(), {singers: ['a'], lines: [{line: 0, text: 'we rise', singers: ['a']}]})
        // line 1 has no entry: expected, and the request has it
        expect(outdatedClips(data, planned())).toEqual([])
        const nobody = withSinging(project(), {
            singers: ['a'],
            lines: [
                {line: 0, text: 'we rise', singers: ['a']},
                {line: 1, text: 'and fall', singers: []},
            ],
        })
        expect(outdatedClips(nobody, [planned()[0]!, {id: 'slot-002', beatId: 'b2'}])).toEqual([])
    })
    test('without singers there is nothing in a request to be out of date', () => {
        expect(
            outdatedClips(project(), [
                {id: 'slot-001', beatId: 'b1'},
                {id: 'slot-002', beatId: 'b2'},
            ]),
        ).toEqual([])
    })
})

describe('structural timing edits', () => {
    test('split metadata survives reload, legacy movement and join; singer indices follow source words', () => {
        const data = project()
        data.singing = {
            singers: ['a', 'b'],
            lines: [
                {
                    line: 0,
                    text: 'we rise',
                    singers: ['a', 'b'],
                    parts: [
                        {from: 0, singers: ['a']},
                        {from: 1, singers: ['b']},
                    ],
                },
            ],
        }
        const split = [
            {text: 'w', start: 0.5, end: 0.7, anchor: true, group: 'g'},
            {text: 'e', joined: true, start: 0.7, end: 0.9, estimated: true, group: 'g'},
            {text: 'rise', start: 1, end: 1.4},
        ]
        applyTiming(data, {lines: [{line: 0, words: split}]}, [])
        const reload = JSON.parse(JSON.stringify(data)) as Project
        expect(timingView('', reload, [])!.lines[0]!.words).toEqual(split)
        expect(reload.singing!.lines[0]!.parts![1]!.from).toBe(2)
        applyTiming(reload, {lines: [{line: 0, words: split.map(w => ({start: w.start + 0.1, end: w.end + 0.1}))}]}, [])
        expect(reload.lyricsTiming!.lines[0]!.words[1]).toMatchObject({joined: true, estimated: true, group: 'g'})
        applyTiming(reload, {lines: [{line: 0, words: words(['we', 'rise'], 0.5)}]}, [])
        expect(reload.lyricsTiming!.lines[0]!.words).toEqual(words(['we', 'rise'], 0.5))
        expect(reload.singing!.lines[0]!.parts![1]!.from).toBe(1)
    })
    test('invalid source or metadata rejects the entire request before mutation', () => {
        for (const bad of [
            [
                {text: 'we', start: 0.5, end: 0.9},
                {text: 'fall', start: 1, end: 1.4},
            ],
            [
                {text: 'we', joined: true, start: 0.5, end: 0.9},
                {text: 'rise', start: 1, end: 1.4},
            ],
            [
                {text: 'we', anchor: 'yes', start: 0.5, end: 0.9},
                {text: 'rise', start: 1, end: 1.4},
            ],
        ]) {
            const data = project(),
                before = JSON.stringify(data)
            expect(() =>
                applyTiming(
                    data,
                    {
                        lines: [
                            {line: 1, off: true},
                            {line: 0, words: bad as any},
                        ],
                    },
                    [],
                ),
            ).toThrow()
            expect(JSON.stringify(data)).toBe(before)
        }
    })
    test('outdated clips detect changed prompt text with identical spans', () => {
        const data = project()
        data.singing = {singers: ['a'], lines: []}
        expect(outdatedClips(data, [{id: 'slot-001', beatId: 'b1', vocals: [{line: 0, text: 'w- rise', at: 0.5, end: 1.4, singers: []}]}])).toEqual([
            {clip: 'slot-001', lines: [0]},
        ])
    })
})

test('provisional words remain estimated even after manual saving', () => {
    const data = project()
    applyTiming(data, {lines: [{line: 0, words: words(['we', 'rise'], 0.5).map(w => ({...w, estimated: true}))}]}, [])
    expect(timingView('', data, [])!.lines[0]!.estimated).toBe(true)
})

test('a structural no-op ignores object property order', () => {
    const data = project()
    Object.assign(data.lyricsTiming!.lines[0]!.words[0]!, {group: 'g', anchor: true})
    expect(applyTiming(data, {lines: [{line: 0, words: data.lyricsTiming!.lines[0]!.words}]}, []).changed).toEqual([])
})

test('reviewing the saved words of a block changes only the selected review flags', () => {
    const data = project()
    const [first, second] = data.lyricsTiming!.lines[1]!.words
    const timing = structuredClone(data.lyricsTiming!)
    const shots = structuredClone(data.shotMoments)
    const stale = {...first!, start: first!.start - 0.1}
    expect(() => applyTiming(data, {lines: [{line: 1, review: {first: 0, words: [stale]}}]}, requests)).toThrow('timing changed')
    expect(data.lyricsTiming).toEqual(timing)
    const part = applyTiming(data, {lines: [{line: 1, review: {first: 0, words: [first!]}}]}, requests)
    expect(part).toMatchObject({changed: [1], slots: [], replanned: []})
    expect(data.lyricsTiming!.lines[1]).toMatchObject({words: [{...first, estimated: false}, second!], confidence: 0.2})
    expect(data.lyricsTiming!.lines[1]!.byHand).toBeUndefined()
    const full = applyTiming(data, {lines: [{line: 1, review: {first: 1, words: [second!]}}]}, requests)
    expect(full).toMatchObject({changed: [1], slots: [], replanned: []})
    expect(timingView('.', data, [])!.lines[1]).toMatchObject({byHand: true, estimated: false})
    expect(data.lyricsTiming!.lines[0]).toEqual(timing.lines[0])
    expect(data.shotMoments).toEqual(shots)
})

test('editor-only metadata saves without invalidating shot plans', () => {
    const data = project()
    const result = applyTiming(
        data,
        {lines: [{line: 0, words: data.lyricsTiming!.lines[0]!.words.map(w => ({...w, group: 'phrase', anchor: true, estimated: true}))}]},
        requests,
    )
    expect(result.changed).toEqual([0])
    expect(result.slots).toEqual([])
    expect(result.replanned).toEqual([])
    expect(Object.keys(data.shotMoments!)).toEqual(['b1', 'b2'])
})

test('reviewed timing persists even if the original alignment was uncertain', () => {
    const data = project()
    applyTiming(data, {lines: [{line: 1, words: data.lyricsTiming!.lines[1]!.words.map(w => ({...w, estimated: false}))}]}, [])
    expect(timingView('', data, [])!.lines[1]!.estimated).toBe(false)
})

test('grouping unplaced placeholders cannot make them audible; explicit review can', () => {
    const data = project()
    data.lyricsTiming!.lines[1]!.words = []
    const placeholders = timingView('', data, [])!.lines[1]!.words
    const before = JSON.stringify(data)
    expect(() => applyTiming(data, {lines: [{line: 1, words: placeholders.map(w => ({...w, group: 'g'}))}]}, [])).toThrow('Place or review')
    expect(JSON.stringify(data)).toBe(before)
    applyTiming(data, {lines: [{line: 1, words: placeholders.map(w => ({...w, estimated: false}))}]}, [])
    expect(timingView('', data, [])!.lines[1]!.unplaced).toBeUndefined()
    expect(timingView('', data, [])!.lines[1]!.estimated).toBe(false)
})

test('a join cannot erase a singer boundary and leaves all data unchanged', () => {
    const data = project()
    data.lyricsTiming!.lines[0]!.words = [
        {text: 'w', start: 0.5, end: 0.7},
        {text: 'e', joined: true, start: 0.7, end: 0.9},
        {text: 'rise', start: 1, end: 1.4},
    ]
    data.singing = {
        singers: ['a', 'b'],
        lines: [
            {
                line: 0,
                text: 'we rise',
                singers: ['a', 'b'],
                parts: [
                    {from: 0, singers: ['a']},
                    {from: 1, singers: ['b']},
                ],
            },
        ],
    }
    const before = JSON.stringify(data)
    expect(() => applyTiming(data, {lines: [{line: 0, words: words(['we', 'rise'], 0.5)}]}, [])).toThrow('singer change')
    expect(JSON.stringify(data)).toBe(before)
})

test('metadata-only edits preserve uncertain alignment confidence and placement status', () => {
    const data = project()
    const line = data.lyricsTiming!.lines[1]!
    const result = applyTiming(data, {lines: [{line: 1, words: line.words.map(w => ({...w, group: 'review', anchor: true}))}]}, [])
    expect(data.lyricsTiming!.lines[1]!.confidence).toBe(0.2)
    expect(data.lyricsTiming!.lines[1]!.byHand).toBeUndefined()
    expect(timingView('', data, [])!.lines[1]!.estimated).toBe(true)
    expect(result.replanned).toEqual([])
})

test('unplaced placeholders reject grouping without placement or explicit review atomically', () => {
    for (const metadata of [{group: 'g'}, {anchor: true}]) {
        const data = project()
        Object.assign(data.lyricsTiming!.lines[1]!, {start: 6, end: 6, words: [], confidence: 0})
        const placeholders = timingView('', data, [])!.lines[1]!.words
        const before = JSON.stringify(data)
        expect(() =>
            applyTiming(
                data,
                {
                    lines: [
                        {line: 0, off: true},
                        {line: 1, words: placeholders.map(w => ({...w, ...metadata}))},
                    ],
                },
                [],
            ),
        ).toThrow('Place or review this line before grouping or anchoring')
        expect(JSON.stringify(data)).toBe(before)
    }
})

test('explicit review accepts unchanged positions and survives reload for estimated and unplaced lines', () => {
    for (const unplaced of [false, true]) {
        const data = project()
        if (unplaced) Object.assign(data.lyricsTiming!.lines[1]!, {start: 6, end: 6, words: [], confidence: 0})
        const view = timingView('', data, [])!.lines[1]!
        applyTiming(data, {lines: [{line: 1, words: view.words.map(w => ({...w, estimated: false}))}]}, [])
        const reload = JSON.parse(JSON.stringify(data)) as Project
        expect(reload.lyricsTiming!.lines[1]!.words.length).toBe(2)
        expect(reload.lyricsTiming!.lines[1]!.byHand).toBe(true)
        expect(timingView('', reload, [])!.lines[1]!.estimated).toBe(false)
        expect(timingView('', reload, [])!.lines[1]!.unplaced).toBeUndefined()
    }
})

describe('applyTiming - back to the automatic timing (#738)', () => {
    test('a line placed by hand takes the automatic words and is not by hand any more; its clips sing it again there', () => {
        const data = project()
        applyTiming(data, {lines: [{line: 1, words: at(6.5)}]}, requests)
        expect(data.lyricsTiming!.lines[1]!.byHand).toBe(true)
        const automatic = {lines: [{...data.lyricsTiming!.lines[1]!, byHand: undefined, words: words(['and', 'fall'], 6), start: 6, end: 6.9, confidence: 0.2}]}
        const result = applyTiming(data, {lines: [{line: 1, reset: true}]}, requests, automatic)
        expect(result.changed).toEqual([1])
        expect(data.lyricsTiming!.lines[1]).toMatchObject({start: 6, words: words(['and', 'fall'], 6)})
        expect(data.lyricsTiming!.lines[1]!.byHand).toBeUndefined()
        // without the automatic timing, or a line it does not have: said
        expect(() => applyTiming(project(), {lines: [{line: 1, reset: true}]}, requests)).toThrow('automatic timing has no such line')
    })
})

test('compressed alignment words can be dragged and saved without changing the source on read', () => {
    for (const start of [1, 19.97]) {
        const source = [
            {text: 'one', start, end: start + 0.01, estimated: true},
            {text: 'two', start: start + 0.01, end: start + 0.02, estimated: true},
        ]
        const data = {
            music: {durationSec: 20},
            lyricsTiming: {lines: [{line: 0, sectionIndex: 0, section: 'Verse', text: 'one two', start, end: start + 0.02, words: source, confidence: 0}]},
        } as Project
        const before = JSON.stringify(data)
        const shown = timingView('/nowhere', data, [])!
        expect(JSON.stringify(data)).toBe(before)
        const moved = translate(shown.lines[0]!.words, 0, 1, -0.5, shown.duration)
        validateWords(moved, shown.duration)
        expect(moved[0]!.start).toBeCloseTo(start === 1 ? 0.5 : 19.4)
        expect(moved.every(w => w.end - w.start >= 0.05 - 1e-9)).toBe(true)
        expect(moved[1]!.start).toBeGreaterThanOrEqual(moved[0]!.end)
        expect(applyTiming(data, {lines: [{line: 0, words: moved}]}, []).changed).toEqual([0])
        expect(data.lyricsTiming!.lines[0]!.words).toEqual(moved)
    }
})

test('repair near the song end uses gaps without pushing the first word before zero', () => {
    const line = project().lyricsTiming!.lines[0]!
    line.words = [
        {text: 'we', start: 0, end: 0.01},
        {text: 'rise', start: 19.99, end: 20},
    ]
    const placed = wordsToPlace(line, 20)
    validateWords(placed, 20)
    expect(placed.map(w => [w.start, w.end])).toEqual([
        [0, 0.05],
        [19.95, 20],
    ])
})

describe('applyTiming - a sound sung without words (#1293)', () => {
    test('added before the first line: sung in its clip as a wordless sound, not as lyrics', () => {
        const data = project()
        applyTiming(data, {lines: [], add: {afterLine: -1, expectedText: '', words: [{text: 'shriek', start: 0.1, end: 0.4}], wordless: true}}, requests)
        const sound = data.lyricsTiming!.lines[0]!
        expect(sound).toMatchObject({text: 'shriek', wordless: true, adlib: true, start: 0.1})
        expect(sound.off).toBeUndefined()
        expect(data.timeline!.slots[0]!.vocals!.find(v => v.line === sound.line)).toMatchObject({text: 'shriek', wordless: true})
        expect(timingView('/nowhere', data, requests)!.lines[0]!.wordless).toBe(true)
    })

    test('a sound is one word', () => {
        const data = project()
        const words = [
            {text: 'oh', start: 0.1, end: 0.2},
            {text: 'ah', start: 0.2, end: 0.3},
        ]
        expect(() => applyTiming(data, {lines: [], add: {afterLine: -1, expectedText: '', words, wordless: true}}, requests)).toThrow('one word')
    })
})
