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

// #1455: read from kernel32, not by a PowerShell - the same value, so a lock written by an older run still names its process
test.if(process.platform === 'win32')(
    'on Windows the identity is what PowerShell gave, read without starting one',
    async () => {
        const {execFileSync} = await import('node:child_process')
        const child = Bun.spawn(['bun', '-e', 'await Bun.sleep(20000)'], {stdout: 'ignore', stderr: 'ignore'})
        try {
            const start = performance.now()
            const ours = processIdentity(child.pid)
            expect(performance.now() - start).toBeLessThan(200)
            const byShell = execFileSync(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${child.pid}).StartTime.ToUniversalTime().Ticks`],
                {encoding: 'utf8'},
            ).trim()
            expect(ours).toBe(byShell)
        } finally {
            child.kill()
        }
        // a process that is gone has none
        await child.exited
        expect(processIdentity(child.pid, Date.now() + 60_000)).toBeUndefined()
        // the PowerShell for the comparison takes seconds on a loaded machine
    },
    30_000,
)
