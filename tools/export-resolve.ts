import {noProject} from '../lib/usage.ts'
import {cli} from '../lib/cli.ts'
// The cut of a project as an FCPXML timeline for DaVinci Resolve (#1274, docs/postwork.md): the rendered clips in their places,
// a gap of its length for each one that is not rendered yet, and a music video's song under it. Reads only; writes one file.
// usage: bun run export-resolve <id> [--film]
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {probeDuration, probeVideo} from '../lib/assemble.ts'
import {loadProjectConfig} from '../lib/config.ts'
import {filmDir, filmExists, filmIds} from '../lib/film/setup.ts'
import {log, styles} from '../lib/log.ts'
import {clipFile, fcpxml, RESOLVE_FILE, type ResolveClip} from '../lib/postwork/resolve.ts'
import {listProjects, projectDir, projectExists} from '../lib/project-setup.ts'
import {songFileOf} from '../lib/inputs.ts'
import {readClipRequests} from '../lib/render-state.ts'
cli('export-resolve')

const usage = 'usage: bun run export-resolve <id> [--film]'
const {values: args, positionals} = (() => {
    try {
        return parseArgs({args: Bun.argv.slice(2), allowPositionals: true, options: {film: {type: 'boolean'}}})
    } catch (e) {
        return log.usageError(e instanceof Error ? e.message : String(e), usage)
    }
})()
const [id] = positionals
const film = !!args.film
if (!id || positionals.length > 1 || !(film ? filmExists(id) : projectExists(id)))
    log.usageError(film ? noProject('film', id, filmIds()) : noProject('project', id, listProjects()), usage)
const dir = film ? filmDir(id!) : projectDir(id!)
const requests = await readClipRequests<{id: string; frameStart: number; frames: number}>(dir)
if (!requests.length) log.usageError(`${id} has no clips yet - plan it first`, usage)

let size: {width: number; height: number} | undefined
const clips: ResolveClip[] = []
for (const request of requests) {
    const file = clipFile(dir, request.id)
    const info = file ? await probeVideo(file) : undefined
    if (info) size ??= info
    clips.push({id: request.id, frameStart: request.frameStart, frames: request.frames, ...(file ? {file, hasAudio: info!.hasAudio} : {})})
}
const song = film || !(await loadProjectConfig(dir)).songAudio ? undefined : songFileOf(dir)
const target = join(dir, RESOLVE_FILE)
await Bun.write(
    target,
    fcpxml({name: id!, ...(size ?? {width: 1920, height: 1080}), clips, ...(song ? {song: {file: song, seconds: await probeDuration(song)}} : {})}),
)
const missing = clips.filter(c => !c.file)
log.step(
    'Timeline',
    `${clips.length - missing.length} clip(s)${missing.length ? `, ${missing.length} gap(s) where a clip is not rendered` : ''}${song ? ', the song' : ''}`,
)
log.step('Import', styles.muted('DaVinci Resolve: File > Import > Timeline'))
log.output(target)
