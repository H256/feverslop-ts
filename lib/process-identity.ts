import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {dlopen, FFIType, ptr} from 'bun:ffi'

// A process's start time never changes: a PID reused within the cache time is not a realistic case. On Windows it is
// read from kernel32 (GetProcessTimes) - a PowerShell took 1-2 s, up to its 5 s timeout on a loaded machine, and the
// first project lock of every process waited for it (#1455).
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
        if (process.platform === 'win32') return windowsStartTicks(pid)
        const value = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore']}).trim()
        return value || undefined
    } catch {
        return undefined
    }
}

// FILETIME (100 ns since 1601) to .NET ticks (since year 1): the value PowerShell's StartTime.ToUniversalTime().Ticks gave, so
// the identity in a lock written before stays the same process
const FILETIME_TO_TICKS = 504911232000000000n
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
let kernel32: ReturnType<typeof openKernel32> | undefined
function openKernel32() {
    return dlopen('kernel32.dll', {
        OpenProcess: {args: [FFIType.u32, FFIType.bool, FFIType.u32], returns: FFIType.ptr},
        GetProcessTimes: {args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.bool},
        CloseHandle: {args: [FFIType.ptr], returns: FFIType.bool},
    }).symbols
}

/** The creation time of a Windows process in .NET ticks - undefined when it cannot be opened (gone, or not ours to ask). */
function windowsStartTicks(pid: number): string | undefined {
    const k = (kernel32 ??= openKernel32())
    const handle = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
    if (!handle) return undefined
    try {
        const times = new BigUint64Array(4) // creation, exit, kernel, user
        // an exit time: the process ended and only a handle keeps it - gone, as Get-Process said
        if (!k.GetProcessTimes(handle, ptr(times, 0), ptr(times, 8), ptr(times, 16), ptr(times, 24)) || times[1]) return undefined
        return (times[0]! + FILETIME_TO_TICKS).toString()
    } finally {
        k.CloseHandle(handle)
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
