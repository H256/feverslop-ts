import {chainsOf, filterClips, type ClipFilter, matchesFilter, shotRows} from '../shared/clip-views.ts'
import type {EditorClip, EditorFreshness} from '../shared/workspace.ts'
import {readEditorFreshness, readEditorProject, type EditorTarget} from './editor/project.ts'
import {formatTime} from './frames.ts'
import {jsonOutput, log, styles} from './log.ts'

// The storyboard's views in the terminal (#1275, bun run status): the clips as chains, the shots by their type on the song's time,
// and the clips a filter and a search find - read as the workspace reads them, with the same filters (shared/clip-views.ts).

const tags = (clip: EditorClip, fresh: EditorFreshness) =>
    [
        !clip.video && 'not rendered',
        clip.video && fresh.clips[clip.id] === 'stale' && 'stale',
        matchesFilter(clip, fresh, 'pinned') && 'pinned',
        clip.marks.length && 'flagged',
        clip.versions && `${clip.versions + (clip.video ? 1 : 0)} takes`,
        clip.video?.took && `${clip.video.took} s`,
    ]
        .filter(Boolean)
        .join(' · ')

export async function printClips(target: EditorTarget, o: {chains: boolean; types: boolean; filters: ClipFilter[]; search: string}) {
    const project = await readEditorProject(target)
    const fresh = await readEditorFreshness(target)
    const clips = filterClips(project.clips, fresh, o.filters, o.search)
    const shown = new Set(clips.map(c => c.id))
    const line = (clip: EditorClip) => `   ${styles.name(clip.id)} ${formatTime(clip.start)} ${clip.group.padEnd(12)} ${styles.muted(tags(clip, fresh))}`
    if (o.types) {
        const rows = shotRows(clips)
        if (jsonOutput()) return log.json(rows)
        for (const row of rows)
            log.line(
                `${formatTime(row.start)} ${row.section.padEnd(12)} ${row.seconds.toFixed(1).padStart(5)} s ${(row.type ?? '?').padEnd(8)} ${styles.muted(row.id ?? row.clip)} ${row.words}`,
            )
        return
    }
    if (o.chains) {
        const chains = chainsOf(project.clips).filter(chain => chain.clips.some(c => shown.has(c.id)))
        if (jsonOutput()) return log.json(chains.map(chain => ({number: chain.number, clips: chain.clips.map(c => c.id)})))
        for (const chain of chains) {
            const rendered = chain.clips.filter(c => c.video).length
            const about = chain.clips[0]!.context.text ?? chain.clips[0]!.context.label
            log.line(`${styles.label(`Chain ${chain.number}`)} ${styles.muted(`${rendered} of ${chain.clips.length} rendered`)} ${about}`)
            for (const clip of chain.clips) log.line(line(clip))
        }
        return
    }
    if (jsonOutput()) return log.json(clips.map(c => ({id: c.id, start: c.start, section: c.group, tags: tags(c, fresh)})))
    for (const clip of clips) log.line(line(clip))
    log.step('Found', `${clips.length} of ${project.clips.length} clips`)
}
