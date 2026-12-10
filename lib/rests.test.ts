import {expect, test} from 'bun:test'
import {parseRests, withoutRests} from './rests.ts'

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
