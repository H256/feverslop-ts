import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assetPaths, copyAsset, copyPlan} from '../asset-import.ts'
import type {LibraryAsset} from '../library.ts'
import type {Project} from '../project.ts'
import {fileFingerprint} from '../provenance.ts'
import {KINDS} from './kinds.ts'
import type {EditorTarget} from './project.ts'

/** Capture the same version of the asset that References presents while a plan is being rebuilt. */
export function stageLibraryExport(target: EditorTarget, id: string) {
    const manifest = KINDS[target.kind].picturesFile(target.dir)
    const before = readFileSync(manifest, 'utf8')
    const jobs = JSON.parse(before) as {id: string; kind: LibraryAsset['kind']; name: string; description: string; file: string}[]
    const job = jobs.find(item => item.id === id)
    if (!job?.description?.trim() || !['character', 'location', 'prop'].includes(job.kind)) throw new Error(`No described reference picture for ${id}.`)
    const layout = assetPaths(job.kind, id)
    if (job.file !== layout.picture) throw new Error(`Unexpected reference path for ${id}.`)
    const source = {dir: target.dir, layout, label: target.id}
    const paths = () => copyPlan(target.dir, layout, layout).map(item => item.from)
    const files = paths()
    const prints = files.map(file => fileFingerprint(join(target.dir, file)))
    const folder = mkdtempSync(join(tmpdir(), 'feverslop-library-export-'))
    try {
        copyAsset(source, {dir: folder, layout, archiveName: id})
        const data =
            target.kind === 'music' && job.kind === 'location' ? (JSON.parse(readFileSync(join(target.dir, 'project.json'), 'utf8')) as Project) : undefined
        const location = data?.locationDescriptions?.[id] === job.description ? data : undefined
        const asset: Omit<LibraryAsset, 'created' | 'id'> = {
            kind: job.kind,
            name: job.name,
            description: job.description,
            source: `${target.id}/${id}`,
            ...(location?.locationAnchors?.[id] ? {anchors: location.locationAnchors[id]} : {}),
            ...(location?.locationLayouts?.[id] ? {layout: location.locationLayouts[id]} : {}),
        }
        if (
            readFileSync(manifest, 'utf8') !== before ||
            JSON.stringify(paths()) !== JSON.stringify(files) ||
            files.some((file, n) => fileFingerprint(join(folder, file)) !== prints[n] || fileFingerprint(join(target.dir, file)) !== prints[n])
        )
            throw new Error(`The reference for ${id} changed while it was being saved for export. Refresh References and try again.`)
        const snapshotFile = join(folder, 'asset.json')
        writeFileSync(snapshotFile, JSON.stringify(asset, null, 2))
        return {folder, snapshotFile}
    } catch (error) {
        rmSync(folder, {recursive: true, force: true})
        throw error
    }
}
