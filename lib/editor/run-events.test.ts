import {expect, test} from 'bun:test'
import {runEvents} from './server.ts'
import type {RunControl} from './runs.ts'
import type {EditorTarget} from './project.ts'

test('run-events closes on abort and stops polling', async () => {
    let polls = 0
    const runs = {
        lines: () => {
            polls++
            return {lines: [], next: 0}
        },
        current: () => ({running: true}),
        events: () => ({events: []}),
    } as unknown as RunControl
    const target = {id: 'test', kind: 'music', dir: '/tmp/test'} as EditorTarget
    const abort = new AbortController()
    const response = runEvents(runs, target, new Request('http://localhost/run-events', {signal: abort.signal}), 0, 20)
    const reader = response.body!.getReader()

    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(new TextDecoder().decode(first.value)).toContain('event: state')
    expect(polls).toBe(1)
    abort.abort()
    expect(await reader.read()).toMatchObject({done: true})
    // several of its intervals later: a stream that was closed does not look at the run again
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(polls).toBe(1)
})

test('a run that ended says why before it says it ended: its toast carries the failure (#1387)', async () => {
    const runs = {
        lines: () => ({lines: [], next: 0}),
        current: () => ({running: false, code: 1}),
        events: () => ({file: 'run.events.jsonl', events: [{at: 1, type: 'failed', message: 'no clip planned'}]}),
    } as unknown as RunControl
    const target = {id: 'test', kind: 'music', dir: '/tmp/test'} as EditorTarget
    const abort = new AbortController()
    const reader = runEvents(runs, target, new Request('http://localhost/run-events', {signal: abort.signal}), 0, 20).body!.getReader()
    const said = new TextDecoder().decode((await reader.read()).value)
    abort.abort()
    expect(said.indexOf('event: events')).toBeGreaterThanOrEqual(0)
    expect(said.indexOf('event: events')).toBeLessThan(said.indexOf('event: state'))
})
