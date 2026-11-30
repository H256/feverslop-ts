import {expect, test} from 'bun:test'
import {formatPlanReport, planReport} from './plan-report.ts'
import type {Timing} from './timings.ts'

const call = (at: string, seconds: number, extra: Partial<Timing>): Timing => ({at, kind: 'llm', name: 'm', seconds, step: 'shotMoments', ...extra})

test('splits first calls from repeats of the same label and sums per step', () => {
    const rows = planReport([
        call('2026-11-30T10:00:10Z', 10, {label: 'beat-01 · shots 1-4', completionTokens: 100, firstTokenSeconds: 2}),
        call('2026-11-30T10:00:20Z', 10, {label: 'beat-01 · shots 1-4', completionTokens: 50, outcome: 'retry'}),
        call('2026-11-30T10:00:30Z', 5, {label: 'beat-01 · blocking', step: 'blocking', completionTokens: 20}),
        call('2026-11-30T10:00:40Z', 5, {}),
        {at: '2026-11-30T10:00:40Z', kind: 'clip', name: 'w', seconds: 99},
    ])
    const shots = rows.find(r => r.step === 'shotMoments')!
    expect(shots).toMatchObject({
        calls: 3,
        first: 2,
        again: 1,
        retries: 1,
        unknownUsage: 1,
        outputTokens: 150,
        firstOutputTokens: 100,
        againOutputTokens: 50,
        prefillSeconds: 2,
    })
    expect(shots.wallSeconds).toBe(40)
    const total = rows.at(-1)!
    expect(total).toMatchObject({step: 'total', calls: 4, outputTokens: 170})
    expect(formatPlanReport(rows)).toContain('| **total** | 4 (3/1) |')
})
