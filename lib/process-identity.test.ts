import {expect, test} from 'bun:test'
import {processIdentity} from './process-identity.ts'

test('processIdentity reads a process once and serves the cached identity within 30 s', () => {
    const first = processIdentity(process.pid, 1_000)
    expect(first).toBeDefined()
    const start = performance.now()
    expect(processIdentity(process.pid, 20_000)).toBe(first)
    // a cache hit starts no PowerShell / ps
    expect(performance.now() - start).toBeLessThan(20)
    expect(processIdentity(process.pid, 40_000)).toBe(first)
})

test('processIdentity rejects an invalid pid', () => {
    expect(processIdentity(0)).toBeUndefined()
    expect(processIdentity(-5)).toBeUndefined()
})
