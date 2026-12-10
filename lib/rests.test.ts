import {expect, test} from 'bun:test'
import {parseMarks, parseRests, parseSolos, soloOf, withoutRests, withSolos} from './rests.ts'

test('rests by hand: one line per pause, minutes or seconds, comments and blank lines skipped (#1406)', () => {
    expect(parseRests('# the bass rests in the bridge\nbass 1:20-1:45\n\nguitar 12.5-14\n')).toEqual({
        bass: [{start: 80, end: 105}],
        guitar: [{start: 12.5, end: 14}],
    })
    expect(parseRests('')).toEqual({})
    expect(() => parseRests('kazoo 1:00-1:10')).toThrow('rests.txt line 1')
    expect(() => parseRests('bass 1:45-1:20')).toThrow('rests.txt line 1')
    expect(() => parseRests('bass 1:20')).toThrow('rests.txt line 1')
})

test('a rest is cut out of the stem it names: before and after it the instrument still plays, the other stems stay', () => {
    const activity = {bass: [{start: 60, end: 120}], drums: [{start: 0, end: 200}]}
    expect(withoutRests(activity, {bass: [{start: 80, end: 105}]})).toEqual({
        bass: [
            {start: 60, end: 80},
            {start: 105, end: 120},
        ],
        drums: [{start: 0, end: 200}],
    })
    // a rest over the whole range takes it; one outside it changes nothing
    expect(withoutRests(activity, {bass: [{start: 50, end: 130}]}).bass).toEqual([])
    expect(withoutRests(activity, {bass: [{start: 130, end: 140}]}).bass).toEqual([{start: 60, end: 120}])
    expect(withoutRests(activity, {})).toEqual(activity)
})

// #1256: a solo the stems miss (the guitar loud all along), marked by hand in the same file
test('a line ending in solo is a solo, not a pause', () => {
    const text = 'bass 1:20-1:45\nguitar 3:41-3:55 solo\n'
    expect(parseRests(text)).toEqual({bass: [{start: 80, end: 105}]})
    expect(parseSolos(text)).toEqual({guitar: [{start: 221, end: 235}]})
    expect(parseMarks(text)[1]).toEqual({stem: 'guitar', start: 221, end: 235, solo: true})
    expect(() => parseMarks('guitar 3:41-3:55 solos')).toThrow('line 1')
})

test('a solo set by hand leads its shots and takes the lead from the others there', () => {
    const solos = {guitar: [{start: 221, end: 235}]}
    expect(soloOf(solos, {start: 220, end: 226})).toBe('guitar')
    expect(soloOf(solos, {start: 233, end: 240})).toBeUndefined()
    expect(withSolos({drums: [{start: 200, end: 230}], guitar: [{start: 100, end: 102}]}, solos)).toEqual({
        drums: [{start: 200, end: 221}],
        guitar: [{start: 100, end: 102}, {start: 221, end: 235}],
    })
})
