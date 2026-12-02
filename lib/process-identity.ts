import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'

// A process's start time never changes, and on Windows each read starts a PowerShell (1-2 s, synchronous):
// the workspace server polls a running project's lock and froze while a render ran. A PID reused within the
// cache time is not a realistic case.
const IDENTITY_TTL_MS = 30_000
const cache = new Map<number, {value: string | undefined; at: number}>()

/** OS process creation identity. Never substitute liveness if the identity cannot be read. */
export function processIdentity(pid: number, now = Date.now()): string | undefined {
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined
    const hit = cache.get(pid)
    if (hit && now - hit.at < IDENTITY_TTL_MS) return hit.value
    const value = readIdentity(pid)
    cache.set(pid, {value, at: now})
    return value
}

function readIdentity(pid: number): string | undefined {
    try {
        if (process.platform === 'linux') {
            const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
            const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
            return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${start}`
        }
        const value =
            process.platform === 'win32'
                ? execFileSync(
                      'powershell.exe',
                      ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`],
                      {encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']},
                  ).trim()
                : execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']}).trim()
        return value || undefined
    } catch {
        return undefined
    }
}

let own: string | undefined
export const ownProcessIdentity = () => (own ??= processIdentity(process.pid))
export const sameProcess = (pid: number, identity: string | undefined) => !!identity && identity === processIdentity(pid)

/** Whether a PID currently names a live process. */
export const processAlive = (pid: number) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false
    try {
        process.kill(pid, 0)
        return true
    } catch (e) {
        // EPERM: the process exists, it is only not ours
        return (e as NodeJS.ErrnoException).code === 'EPERM'
    }
}
