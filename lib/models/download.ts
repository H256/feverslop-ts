import {closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statfsSync, statSync, writeSync} from 'node:fs'
import {dirname} from 'node:path'
import {PART} from './files.ts'
import type {ModelSource} from './sources.ts'

// One model file fetched (#1270): into <target>.part, gone on from where it stopped, then checked - the size the source says and the
// SHA-256 - before it gets its name. A file that does not check out is never used. A Hugging Face token goes to huggingface.co only,
// never to where it redirects to, and is in no message.

export type Progress = {bytes: number; total: number}
export type DownloadOptions = {
    token?: string
    signal?: AbortSignal
    onProgress?: (progress: Progress) => void
    fetch?: (url: string, init: RequestInit) => Promise<Response>
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`
const takesToken = (url: URL) => url.protocol === 'https:' && (url.hostname === 'huggingface.co' || url.hostname.endsWith('.huggingface.co'))

/** GET following redirects by hand, so the token never travels on to another host. */
async function get(url: string, from: number, options: DownloadOptions): Promise<Response> {
    let at = new URL(url)
    for (let hops = 0; hops < 10; hops++) {
        const headers: Record<string, string> = {'Accept-Encoding': 'identity', 'User-Agent': 'feverslop-models'}
        if (from > 0) headers.Range = `bytes=${from}-`
        if (options.token && takesToken(at)) headers.Authorization = `Bearer ${options.token}`
        const response = await (options.fetch ?? fetch)(at.href, {headers, redirect: 'manual', signal: options.signal})
        const next = response.headers.get('location')
        if (response.status >= 300 && response.status < 400 && next) {
            at = new URL(next, at)
            continue
        }
        return response
    }
    throw new Error(`${url}: too many redirects`)
}

export async function sha256Of(file: string, signal?: AbortSignal): Promise<string> {
    const hasher = new Bun.CryptoHasher('sha256')
    for await (const chunk of Bun.file(file).stream()) {
        signal?.throwIfAborted()
        hasher.update(chunk)
    }
    return hasher.digest('hex')
}

/** Fetches `source` to `target`. Throws with what is wrong; what was fetched so far stays in <target>.part for the next try. */
export async function downloadModel(source: ModelSource, target: string, options: DownloadOptions = {}): Promise<void> {
    mkdirSync(dirname(target), {recursive: true})
    const part = `${target}${PART}`
    let have = existsSync(part) ? statSync(part).size : 0
    if (have > source.bytes) {
        rmSync(part) // longer than the file can be: not a piece of it
        have = 0
    }
    if (have < source.bytes) {
        const {bavail, bsize} = statfsSync(dirname(target))
        if (bavail * bsize < source.bytes - have) throw new Error(`not enough room: ${gb(source.bytes - have)} needed, ${gb(bavail * bsize)} free`)
        const response = await get(source.url, have, options)
        if (response.status === 401 || response.status === 403)
            throw new Error(
                `${response.status}: the file is gated - accept its licence at ${source.page} and store a Hugging Face token: bun run models token --file=<file>`,
            )
        if (response.status !== 200 && response.status !== 206) throw new Error(`${source.url}: ${response.status} ${response.statusText}`)
        // a host that ignores the range sends the whole file: start over
        if (response.status === 200) have = 0
        // the size the source itself says: another file than the one listed is not fetched
        const said =
            response.status === 206
                ? Number(response.headers.get('content-range')?.split('/')[1])
                : Number(response.headers.get('content-length') ?? Number.NaN)
        if (Number.isFinite(said) && said !== source.bytes)
            throw new Error(`the source has ${said} bytes, the catalog ${source.bytes} - the file there changed (${source.page})`)
        if (!response.body) throw new Error(`${source.url}: an empty answer`)
        const handle = openSync(part, have ? 'a' : 'w')
        try {
            for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
                options.signal?.throwIfAborted()
                for (let written = 0; written < chunk.length;) written += writeSync(handle, chunk, written)
                have += chunk.length
                options.onProgress?.({bytes: have, total: source.bytes})
            }
        } finally {
            closeSync(handle)
        }
    }
    const size = statSync(part).size
    if (size < source.bytes) throw new Error(`stopped at ${gb(size)} of ${gb(source.bytes)} - run it again, it goes on from there`)
    if (size > source.bytes) {
        rmSync(part)
        throw new Error(`more bytes than the file has (${size} of ${source.bytes}) - removed, run it again`)
    }
    const sum = await sha256Of(part, options.signal)
    if (sum !== source.sha256) {
        rmSync(part)
        throw new Error(`the content is wrong (SHA-256 ${sum.slice(0, 12)}…, expected ${source.sha256.slice(0, 12)}…) - removed, run it again`)
    }
    renameSync(part, target)
}
