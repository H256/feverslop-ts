import {removeHeld} from '../previous-output.ts'
import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {clipVersions, pictureVersions, restoreClipVersion, restorePictureVersion} from '../archive.ts'
import {lockHolder, lockProject, withProjectLock} from '../lock.ts'
import {namedPictures, putAwayPicture, sheetPlan} from '../render.ts'
import {finalStateOf} from '../render-state.ts'
import {readCasting, readLibrary, writeCastingEntry} from './library.ts'
import type {EditorTarget} from './project.ts'
import {readQueue} from '../run-queue.ts'
import {projectGroup, readEditorProject, readListing} from './project.ts'
import {allowedOptions, RunControl, runCommand} from './runs.ts'
import {editorHandler} from './server.ts'
import {checkUploadSize, pictureType, takePictureUpload, UPLOAD_MAX_BYTES} from './upload.ts'
import {loadSettings} from '../settings.ts'
import {explainFailure} from './progress.ts'
import {chosenUrls, readServer} from './servers.ts'

let root: string
const here = process.cwd()
const write = (file: string, content: unknown = 'x') => {
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}
const old = new Date(1_000_000)
const target = (id: string, kind: 'music' | 'film' = 'music'): EditorTarget => ({id, kind, dir: join(root, kind === 'film' ? 'films' : 'projects', id)})

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'workspace-'))
    process.chdir(root)
})
afterAll(() => {
    process.chdir(here)
    removeHeld(root)
})

describe('versions of a clip', () => {
    const project = () => target('versions').dir
    const clip = 'slot-001'
    beforeAll(() => {
        const dir = project()
        write(join(dir, `videos/${clip}.mp4`), 'now')
        write(join(dir, `videos/${clip}.mp4.json`), {seed: 3, fingerprint: 'c'})
        write(join(dir, `assets/clips/${clip}_ff.png`), 'now-ff')
        write(join(dir, `assets/clips/${clip}_lf.png`), 'now-lf')
        const again = join(dir, `old/attempts/${clip}-20261101-120000`)
        write(join(again, `${clip}.mp4`), 'again')
        write(join(again, `${clip}.mp4.json`), {seed: 1, fingerprint: 'a', workflow: 'wf', size: '1x1'})
        write(join(again, `${clip}_ff.png`), 'again-ff')
        write(join(again, `${clip}_lf.png`), 'again-lf')
        utimesSync(join(again, `${clip}.mp4`), old, old)
        const stale = join(dir, `old/attempts/stale-20261101-110000-videos-${clip}.mp4`)
        write(join(stale, `${clip}.mp4`), 'stale')
        write(join(stale, `${clip}.mp4.json`), {seed: 2})
        write(join(dir, `old/leaks/${clip}-seed-77.mp4`), 'leak')
        // of another clip, and a preview of this one: not its versions
        write(join(dir, 'old/attempts/slot-0011-20261101-120000/slot-0011.mp4'))
        write(join(dir, `old/attempts/${clip}-preview-20261101-120000/${clip}.mp4`))
    })
    test('all three kinds of place, the newest first, none of another clip', () => {
        const versions = clipVersions(project(), clip)
        expect(versions.map(v => v.source).sort()).toEqual(['again', 'leak', 'stale'])
        expect(versions.at(-1)!.source).toBe('again')
        expect(versions.find(v => v.source === 'leak')).toMatchObject({seed: 77, video: `old/leaks/${clip}-seed-77.mp4`})
        expect(versions.find(v => v.source === 'again')).toMatchObject({
            seed: 1,
            workflow: 'wf',
            firstFrame: `old/attempts/${clip}-20261101-120000/${clip}_ff.png`,
        })
    })
    test('putting one back moves all of it, puts away what is there, and counts as new: the final video is older than it', () => {
        const dir = project()
        write(join(dir, 'versions.mp4'), 'final')
        expect(finalStateOf(dir, join(dir, 'versions.mp4'), [{id: clip}])).toBe('current')
        restoreClipVersion(dir, clip, `old/attempts/${clip}-20261101-120000`)
        expect(readFileSync(join(dir, `videos/${clip}.mp4`), 'utf8')).toBe('again')
        expect(JSON.parse(readFileSync(join(dir, `videos/${clip}.mp4.json`), 'utf8')).seed).toBe(1)
        expect(readFileSync(join(dir, `assets/clips/${clip}_lf.png`), 'utf8')).toBe('again-lf')
        expect(existsSync(join(dir, `old/attempts/${clip}-20261101-120000`))).toBe(false)
        // set to an hour ago: what was restored has to count as newer than a final video made before it
        const anHourAgo = new Date(Date.now() - 3_600_000)
        utimesSync(join(dir, 'versions.mp4'), anHourAgo, anHourAgo)
        expect(statSync(join(dir, `videos/${clip}.mp4`)).mtimeMs).toBeGreaterThan(anHourAgo.getTime())
        expect(finalStateOf(dir, join(dir, 'versions.mp4'), [{id: clip}])).toBe('older')
        // what was there is a version now, with its seed and frames
        const putAway = clipVersions(dir, clip).find(v => v.seed === 3)!
        expect(readFileSync(join(dir, putAway.video), 'utf8')).toBe('now')
        expect(readFileSync(join(dir, putAway.lastFrame!), 'utf8')).toBe('now-lf')
    })
    test('one from the backdrop check has only its video: a sidecar with its seed, frames left to the next run', () => {
        const dir = project()
        restoreClipVersion(dir, clip, `old/leaks/${clip}-seed-77.mp4`)
        expect(readFileSync(join(dir, `videos/${clip}.mp4`), 'utf8')).toBe('leak')
        expect(JSON.parse(readFileSync(join(dir, `videos/${clip}.mp4.json`), 'utf8')).seed).toBe(77)
        expect(existsSync(join(dir, `assets/clips/${clip}_ff.png`))).toBe(false)
    })
    test('a version that is not one is refused, and nothing moves', () => {
        const dir = project()
        const before = readFileSync(join(dir, `videos/${clip}.mp4`), 'utf8')
        expect(() => restoreClipVersion(dir, clip, '../../secret')).toThrow('has no version')
        expect(readFileSync(join(dir, `videos/${clip}.mp4`), 'utf8')).toBe(before)
    })
})

describe('versions of a picture', () => {
    const dir = () => target('pictures').dir
    const picture = {id: 'hall', file: 'assets/locations/hall.png'}
    const sheet = 'assets/sequence/locations/hall'
    beforeAll(() => {
        write(join(dir(), picture.file), 'now')
        write(join(dir(), `${sheet}/anchor.png`), 'now-anchor')
        write(join(dir(), `${sheet}/frames/frame_00.png`), 'now-frame')
        const again = join(dir(), 'old/attempts/hall-20261101-120000')
        write(join(again, 'hall.png'), 'then')
        write(join(again, 'hall.png.json'), {seed: 5, prompt: 'then'})
        write(join(again, 'anchor.png'), 'then-anchor')
        write(join(again, 'sequence.mp4'), 'then-video')
        write(join(again, 'frame_00.png'), 'then-frame')
        write(join(dir(), 'old/attempts/stale-20261101-110000-assets-locations-hall.png/hall.png'), 'older')
        write(join(dir(), 'old/attempts/hall-library-20261101-100000/hall.png'), 'library')
    })
    test('every kind, with what a sheet has', () => {
        const versions = pictureVersions(dir(), picture)
        expect(versions.map(v => v.source).sort()).toEqual(['again', 'library', 'stale'])
        expect(versions.find(v => v.source === 'again')).toMatchObject({
            seed: 5,
            prompt: 'then',
            anchor: 'old/attempts/hall-20261101-120000/anchor.png',
            video: 'old/attempts/hall-20261101-120000/sequence.mp4',
        })
    })
    test('putting one back puts its flat files where a sheet has them, and all of what is there away', () => {
        restorePictureVersion(dir(), picture, 'old/attempts/hall-20261101-120000', sheet)
        const read = (file: string) => readFileSync(join(dir(), file), 'utf8')
        expect(read(picture.file)).toBe('then')
        expect(read(`${sheet}/anchor.png`)).toBe('then-anchor')
        expect(read(`${sheet}/sequence.mp4`)).toBe('then-video')
        expect(read(`${sheet}/frames/frame_00.png`)).toBe('then-frame')
        const putAway = pictureVersions(dir(), picture).find(v => v.anchor && readFileSync(join(dir(), v.picture), 'utf8') === 'now')!
        expect(readFileSync(join(dir(), putAway.anchor!), 'utf8')).toBe('now-anchor')
    })
})

describe('a picture put away by an older version, its sheet in a folder of its own', () => {
    const dir = () => target('nested-sheet').dir
    const picture = {id: 'elias', file: 'assets/characters/elias.png'}
    const sheet = 'assets/sequence/characters/elias'
    test('it is listed with its anchor and video, and goes back whole', () => {
        write(join(dir(), picture.file), 'now')
        write(join(dir(), `${sheet}/anchor.png`), 'now-anchor')
        const old = join(dir(), 'old/attempts/elias-20261027-080644')
        write(join(old, 'elias.png'), 'then')
        write(join(old, 'elias/anchor.png'), 'then-anchor')
        write(join(old, 'elias/sequence.mp4'), 'then-video')
        write(join(old, 'elias/frames/frame_00.png'), 'then-frame')
        expect(pictureVersions(dir(), picture)[0]).toMatchObject({
            anchor: 'old/attempts/elias-20261027-080644/elias/anchor.png',
            video: 'old/attempts/elias-20261027-080644/elias/sequence.mp4',
        })
        restorePictureVersion(dir(), picture, 'old/attempts/elias-20261027-080644', sheet)
        const read = (file: string) => readFileSync(join(dir(), file), 'utf8')
        expect(read(picture.file)).toBe('then')
        expect(read(`${sheet}/anchor.png`)).toBe('then-anchor')
        expect(read(`${sheet}/sequence.mp4`)).toBe('then-video')
        expect(read(`${sheet}/frames/frame_00.png`)).toBe('then-frame')
        expect(existsSync(old)).toBe(false)
    })
})

describe('a sheet made again on the same anchor', () => {
    const dir = () => target('same-anchor').dir
    const picture = {kind: 'location' as const, id: 'yard', file: 'assets/locations/yard.png', name: 'Yard', prompt: '', description: ''}
    const sheet = 'assets/sequence/locations/yard'
    test('its version keeps a copy of the anchor, which stays where it is - and putting the version back is whole', () => {
        write(join(dir(), picture.file), 'first')
        write(join(dir(), `${sheet}/anchor.png`), 'the-anchor')
        write(join(dir(), `${sheet}/sequence.mp4`), 'first-video')
        const kept = putAwayPicture(picture, dir(), {sequenceSheets: true}, false)
        expect(readFileSync(join(dir(), `${sheet}/anchor.png`), 'utf8')).toBe('the-anchor')
        expect(readFileSync(join(kept, 'anchor.png'), 'utf8')).toBe('the-anchor')
        // a new anchor and sheet since then - the version brings back the anchor its sheet was made from
        write(join(dir(), picture.file), 'second')
        write(join(dir(), `${sheet}/anchor.png`), 'new-anchor')
        restorePictureVersion(dir(), picture, `old/attempts/${basename(kept)}`, sheet)
        expect(readFileSync(join(dir(), `${sheet}/anchor.png`), 'utf8')).toBe('the-anchor')
        expect(readFileSync(join(dir(), `${sheet}/sequence.mp4`), 'utf8')).toBe('first-video')
    })
    test('restored anchors use the sheet recipe from their restored version', () => {
        const picture = {
            kind: 'character' as const,
            id: 'mira',
            file: 'assets/characters/mira.png',
            name: 'Mira',
            prompt: 'new anchor',
            description: 'a tall blonde woman',
        }
        const sheet = 'assets/sequence/characters/mira'
        const config = {sequenceSheets: true, imageWorkflow: 'image', imageResolution: '1024x1024', sequenceWorkflow: 'sheet'} as const
        const recipe = {prompt: 'Six views of a brunette in armour', beatTimes: [0, 0.75, 1.5, 2.25, 3, 3.75]}
        write(join(dir(), picture.file), 'old sheet')
        write(join(dir(), picture.file + '.json'), JSON.stringify(recipe))
        write(join(dir(), sheet, 'anchor.png'), 'old anchor')
        const version = putAwayPicture(picture, dir(), config, true)
        write(join(dir(), picture.file), 'new sheet')
        write(join(dir(), sheet, 'anchor.png'), 'new anchor')
        restorePictureVersion(dir(), picture, `old/attempts/${basename(version)}`, sheet)
        putAwayPicture(picture, dir(), config, false)
        const plan = sheetPlan(picture, dir(), config)
        expect(plan.sequencePrompt).toBe(recipe.prompt)
        expect(plan.beatTimes).toEqual(recipe.beatTimes)
    })
    test('an anchor drawn from an edited prompt goes with the version: the plan draws its own again', () => {
        write(join(dir(), picture.file), 'edited-sheet')
        write(join(dir(), `${sheet}/anchor.png`), 'edited-anchor')
        write(join(dir(), `${sheet}/anchor.png.json`), JSON.stringify({prompt: 'mine', pinned: true, editedPrompt: 'mine'}))
        const kept = putAwayPicture(picture, dir(), {sequenceSheets: true}, false)
        expect(existsSync(join(dir(), `${sheet}/anchor.png`))).toBe(false)
        expect(readFileSync(join(kept, 'anchor.png'), 'utf8')).toBe('edited-anchor')
    })
    test("the user's own anchor stays for a new sheet, even with a prompt noted on it", () => {
        write(join(dir(), picture.file), 'own-sheet')
        write(join(dir(), `${sheet}/anchor.png`), 'own-anchor')
        write(join(dir(), `${sheet}/anchor.png.json`), JSON.stringify({source: 'user', pinned: true, editedPrompt: 'mine'}))
        putAwayPicture(picture, dir(), {sequenceSheets: true}, false)
        expect(readFileSync(join(dir(), `${sheet}/anchor.png`), 'utf8')).toBe('own-anchor')
    })
    test('a version put away without its anchor (before they kept one) leaves the sheet with the anchor that was there, not none', () => {
        write(join(dir(), `${sheet}/anchor.png`), 'current-anchor')
        write(join(dir(), 'old/attempts/yard-20261101-090000/yard.png'), 'old-picture')
        write(join(dir(), 'old/attempts/yard-20261101-090000/sequence.mp4'), 'old-video')
        restorePictureVersion(dir(), picture, 'old/attempts/yard-20261101-090000', sheet)
        expect(readFileSync(join(dir(), `${sheet}/anchor.png`), 'utf8')).toBe('current-anchor')
        expect(readFileSync(join(dir(), `${sheet}/sequence.mp4`), 'utf8')).toBe('old-video')
    })
})

describe('which pictures --only means', () => {
    const pictures = [{id: 'a'}, {id: 'b'}]
    test('the ones it names, or all when it is about clips', () => {
        expect(namedPictures(pictures, new Set(['a']), false)).toEqual([{id: 'a'}])
        expect(namedPictures(pictures, new Set(['slot-001']), false)).toEqual(pictures)
        expect(namedPictures(pictures, new Set(), false)).toEqual(pictures)
    })
    test('with --again and no clips a name that is no picture is an error: every one is GPU time', () => {
        expect(() => namedPictures(pictures, new Set(['a', 'typo']), true)).toThrow('no picture typo')
    })
})

describe('the lock', () => {
    test('held while the work is done, free afterwards, and it holds a run off', async () => {
        const dir = target('locked').dir
        mkdirSync(dir, {recursive: true})
        let during: number | undefined
        await withProjectLock(dir, 'x', () => {
            during = lockHolder(dir)
        })
        expect(during).toBe(process.pid)
        expect(lockHolder(dir)).toBeUndefined()
    })
    test('the work is refused while another process holds it', async () => {
        const dir = target('held').dir
        write(join(dir, '.lock'), String(process.ppid))
        await expect(withProjectLock(dir, 'x', () => {})).rejects.toThrow('another run')
        expect(lockHolder(dir)).toBe(process.ppid)
    })
    test('a lock of a process that is gone is not held', () => {
        const dir = target('gone').dir
        write(join(dir, '.lock'), '2147483646')
        expect(lockHolder(dir)).toBeUndefined()
    })
    test('released also when the work fails', async () => {
        const dir = target('fails').dir
        mkdirSync(dir, {recursive: true})
        await expect(
            withProjectLock(dir, 'x', () => {
                throw new Error('no')
            }),
        ).rejects.toThrow('no')
        expect(lockHolder(dir)).toBeUndefined()
    })
    test('the CLI lock still is what it was', () => {
        const dir = target('cli').dir
        mkdirSync(dir, {recursive: true})
        const release = lockProject(dir, 'x')
        expect(lockHolder(dir)).toBe(process.pid)
        release()
    })
})

describe('what can be started', () => {
    const music = {id: 'demo', kind: 'music' as const}
    const film = {id: 'demo', kind: 'film' as const}
    test('what is asked for comes to a command of the pipeline', () => {
        expect(runCommand(music, {type: 'clips', ids: ['slot-001', 'slot-002'], again: true})).toEqual({
            script: 'index.ts',
            args: ['demo', '--render=videos', '--only=slot-001,slot-002', '--again'],
        })
        expect(runCommand(film, {type: 'clips', ids: ['clip-001']})).toEqual({script: 'film.ts', args: ['demo', '--render=videos', '--only=clip-001']})
        // the lip-sync preview (#1016): a tool of its own, asked for by clips and again - never by a dummy text or a size from the page
        expect(runCommand(music, {type: 'lipsync'})).toEqual({script: 'tools/lipsync.ts', args: ['demo']})
        expect(runCommand(music, {type: 'lipsync', only: ['slot-003'], again: true})).toEqual({
            script: 'tools/lipsync.ts',
            args: ['demo', '--only=slot-003', '--again'],
        })
        expect(() => runCommand(music, {type: 'lipsync', only: ['--scale=1']})).toThrow('no such only')
        expect(() => runCommand(film, {type: 'lipsync'})).toThrow('music videos')
        expect(runCommand(music, {type: 'pictures', ids: ['hall'], again: true, newAnchor: true})).toEqual({
            script: 'index.ts',
            args: ['demo', '--render=images', '--only=hall', '--again', '--new-anchor'],
        })
        expect(
            runCommand(film, {type: 'pictures', ids: ['hall'], again: true, anchorFile: '/tmp/u/picture.png', descriptionFile: '/tmp/u/description.txt'}),
        ).toEqual({
            script: 'film.ts',
            args: ['demo', '--render=images', '--only=hall', '--again', '--picture-anchor=/tmp/u/picture.png', '--picture-description=/tmp/u/description.txt'],
        })
        expect(runCommand(music, {type: 'pictures', ids: ['hall'], again: true, anchorFile: '/tmp/u/picture.png', describe: true}).args.slice(4)).toEqual([
            '--picture-anchor=/tmp/u/picture.png',
            '--describe-picture',
        ])
        expect(runCommand(film, {type: 'leak-scan'})).toEqual({script: 'tools/leak-scan.ts', args: ['demo', '--film']})
        // a character's picture replaced in what is planned (#835): the command of the kind, with its options
        expect(runCommand(music, {type: 'replace-character', character: 'ann', picture: ' D:/p/ann.png ', description: 'vision', renderSheet: true})).toEqual({
            script: 'tools/replace-character.ts',
            args: ['demo', '--character=ann', '--picture=D:/p/ann.png', '--description=vision', '--render-sheet'],
        })
        expect(runCommand(film, {type: 'replace-character', character: 'ann', picture: 'a.png', description: 'keep'}).script).toBe(
            'tools/film-replace-character.ts',
        )
        expect(() => runCommand(music, {type: 'replace-character', character: '../x', picture: 'a.png', description: 'keep'})).toThrow('no such character')
        expect(() => runCommand(music, {type: 'replace-character', character: 'ann', picture: '', description: 'keep'})).toThrow('picture: one line')
        // a finished asset of another music video taken over (#835)
        expect(runCommand(music, {type: 'import-asset', asset: 'ann', project: 'older', from: 'ann-2', description: 'source'})).toEqual({
            script: 'tools/import-asset.ts',
            args: ['demo', 'ann', '--from=older:ann-2', '--description=source'],
        })
        expect(() => runCommand(music, {type: 'import-asset', asset: 'ann', project: '../x', from: 'ann', description: 'source'})).toThrow('no such asset')
        expect(() => runCommand(music, {type: 'import-asset', asset: 'ann', project: 'demo', from: 'ann', description: 'source'})).toThrow('no such asset')
        expect(() => runCommand(film, {type: 'import-asset', asset: 'ann', project: 'older', from: 'ann', description: 'source'})).toThrow('a film takes')
        // a prop of the library for a character's prop (#944)
        expect(runCommand(music, {type: 'import-prop', prop: 'strat', character: 'ann'})).toEqual({
            script: 'tools/import-asset.ts',
            args: ['demo', 'prop', 'strat', '--for=ann'],
        })
        expect(() => runCommand(music, {type: 'import-prop', prop: '../x', character: 'ann'})).toThrow('no such prop')
        expect(() => runCommand(film, {type: 'import-prop', prop: 'strat', character: 'ann'})).toThrow('a film takes its props')
        expect(runCommand(film, {type: 'texture-chains'})).toEqual({script: 'tools/texture-chains.ts', args: ['demo', '--film']})
        expect(runCommand(music, {type: 'texture-chains'})).toEqual({script: 'tools/texture-chains.ts', args: ['demo']})
        expect(runCommand(film, {type: 'check-joins'})).toEqual({script: 'tools/film-check-joins.ts', args: ['demo']})
        expect(() => runCommand(music, {type: 'check-joins'})).toThrow('checked in a film')
        expect(runCommand(music, {type: 'export', formats: ['mlt', 'openshot']})).toEqual({script: 'index.ts', args: ['demo', '--export=mlt,openshot']})
        expect(() => runCommand(music, {type: 'export', formats: ['mlt --render=all']})).toThrow('no such formats')
        expect(() => runCommand(film, {type: 'export', formats: ['mlt']})).toThrow('when it is assembled')
        expect(runCommand(music, {type: 'retake', clip: 'slot-007', range: '3.2-5'})).toEqual({script: 'index.ts', args: ['demo', '--retake=slot-007:3.2-5']})
        expect(runCommand(music, {type: 'retake', clip: 'slot-007', range: 'shot2'}).args[1]).toBe('--retake=slot-007:shot2')
    })
    test('a further view of a place: only for a film, with what it shows as one argument each', () => {
        expect(runCommand(film, {type: 'add-view', location: 'hall', name: 'from the bar', shows: 'the door --film'})).toEqual({
            script: 'tools/add-view.ts',
            args: ['demo', 'hall', '--name=from the bar', '--shows=the door --film'],
        })
        expect(() => runCommand(music, {type: 'add-view', location: 'hall', name: 'a', shows: 'b'})).toThrow('a place of a film')
        expect(() => runCommand(film, {type: 'add-view', location: 'hall', name: ' ', shows: 'b'})).toThrow('a place of a film')
    })
    test('the song into the library: a music video only, the id checked, the name one argument', () => {
        expect(runCommand(music, {type: 'export-song', as: 'epa', name: 'EPA  streikt --film'})).toEqual({
            script: 'tools/export-song.ts',
            args: ['demo', '--as=epa', '--name=EPA streikt --film'],
        })
        expect(runCommand(music, {type: 'export-song'})).toEqual({script: 'tools/export-song.ts', args: ['demo']})
        expect(() => runCommand(music, {type: 'export-song', as: '--film'})).toThrow('no usable song id')
        expect(() => runCommand(film, {type: 'export-song'})).toThrow('a film has no song')
    })
    test('nothing but ids gets into a command', () => {
        expect(() => runCommand(music, {type: 'clips', ids: ['--comfy=http://evil']})).toThrow('no such clips')
        expect(() => runCommand(music, {type: 'clips', ids: []})).toThrow('no such clips')
        expect(() => runCommand(music, {type: 'pictures', ids: ['a b']})).toThrow('no such pictures')
        expect(() => runCommand(music, {type: 'retake', clip: 'slot-007', range: '1-2 --again'})).toThrow('not a part')
        expect(() => runCommand(music, {type: 'export-asset', asset: 'a', as: '--film'})).toThrow('no such asset')
    })
    test('a command of the last run or of status only with rendering in it', () => {
        expect(allowedOptions('music', 'demo', 'bun index.ts demo --render=videos --refresh=clips')).toEqual(['--render=videos', '--refresh=clips'])
        expect(allowedOptions('film', 'demo', 'bun film.ts demo --render=final')).toEqual(['--render=final'])
        expect(allowedOptions('music', 'demo', 'bun index.ts demo')).toEqual([])
        // what asks in the terminal, or changes the servers, or another project, or another script
        expect(allowedOptions('music', 'demo', 'bun index.ts demo --review')).toBeUndefined()
        // the servers are chosen again on the page: what the command said about them does not come along
        expect(allowedOptions('music', 'demo', 'bun index.ts demo --comfy=http://evil')).toEqual([])
        expect(allowedOptions('music', 'demo', 'bun index.ts other --render=videos')).toBeUndefined()
        expect(allowedOptions('music', 'demo', 'bun tools/evil.ts demo')).toBeUndefined()
        expect(allowedOptions('music', 'demo', 'bun film.ts demo')).toBeUndefined()
    })
})

describe('a run', () => {
    // a stand-in for the pipeline: says something, and lives as long as it is told to
    const script = (name: string, source: string) => write(join(root, 'fake', name), source)
    const until = async (done: () => boolean) => {
        for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(25)
        expect(done()).toBe(true)
    }
    test('the workspace starts the music plan and clip check', async () => {
        const project = target('run-check')
        write(join(project.dir, 'project.json'), {shotMoments: {beat: {shots: [{action: ''}]}}})
        write(join(project.dir, 'output/clips/slot-001.json'), {id: 'slot-001', beatId: 'beat', shots: [{at: 0}]})
        const runs = new RunControl()
        const response = await editorHandler(runs)(
            new Request('http://localhost/p/music/run-check/api/run', {method: 'POST', body: JSON.stringify({action: {type: 'check'}})}),
        )
        expect(await response.json()).toMatchObject({run: {command: 'bun tools/check.ts run-check'}})
        expect(response.status).toBe(200)
        await until(() => runs.current(project)?.running === false)
        expect(runs.current(project)).toMatchObject({code: 0})
        await until(() => runs.lines(project, 0).lines.some(line => line.includes('Shot 1 has no action')))
    })
    test('the workspace starts publication export for the selected finished master', async () => {
        const project = target('run-publication')
        write(join(project.dir, 'project.json'), {})
        script('tools/publish-video.ts', 'process.exit(0)')
        const runs = new RunControl(join(root, 'fake'))
        const from = 'run-publication-48fps-finished.mp4'
        const response = await editorHandler(runs)(
            new Request('http://localhost/p/music/run-publication/api/run', {
                method: 'POST',
                body: JSON.stringify({action: {type: 'publish-video', from}}),
            }),
        )
        expect(await response.json()).toMatchObject({run: {command: `bun tools/publish-video.ts run-publication --from=${from}`}})
        expect(response.status).toBe(200)
        await until(() => runs.current(project)?.running === false)
        expect(runs.current(project)).toMatchObject({code: 0})
    })
    test('its lines can be followed, and how it ended is known', async () => {
        script('index.ts', `console.log('one'); console.error('two'); process.stdout.write('three'); process.exit(3)`)
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-a')
        mkdirSync(project.dir, {recursive: true})
        const started = runs.start(project, {type: 'plan'})
        expect(started).toMatchObject({source: 'here', running: true, command: 'bun index.ts run-a'})
        await until(() => runs.current(project)?.running === false)
        await Bun.sleep(50)
        expect(runs.current(project)).toMatchObject({running: false, code: 3})
        const {lines, next} = runs.lines(project, 0)
        expect(lines.toSorted()).toEqual(['one', 'three', 'two'])
        expect(runs.lines(project, next).lines).toEqual([])
    })
    test('a second one is refused, stopping ends it', async () => {
        script('index.ts', `console.log('started'); await Bun.sleep(60000)`)
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-b')
        mkdirSync(project.dir, {recursive: true})
        runs.start(project, {type: 'plan'})
        expect(() => runs.start(project, {type: 'plan'})).toThrow('a run is going on')
        await until(() => runs.lines(project, 0).lines.includes('started'))
        expect(await runs.stop(project, [])).toBe(true)
        await until(() => runs.current(project)?.running === false)
        expect(await runs.stop(project, [])).toBe(false)
    })
    test('what it is given for the run alone goes when it has ended, or when it is not started', async () => {
        script('index.ts', `process.exit(0)`)
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-temp')
        mkdirSync(project.dir, {recursive: true})
        const given = mkdtempSync(join(root, 'given-'))
        runs.start(project, {type: 'plan'}, undefined, [given])
        await until(() => !existsSync(given))
        expect(existsSync(given)).toBe(false)
        const refused = mkdtempSync(join(root, 'given-'))
        expect(() => runs.start(project, {type: 'pictures', ids: ['a b']}, undefined, [refused])).toThrow('no such pictures')
        expect(existsSync(refused)).toBe(false)
    })
    test('runs asked for while one goes on wait in the queue, and run in order - also after the editor started again (#837)', async () => {
        const project = target('run-queue')
        mkdirSync(project.dir, {recursive: true})
        // as the pipeline does: the project is locked while it runs; what it was asked is written down in order
        const lock = JSON.stringify(join(project.dir, '.lock'))
        const order = join(project.dir, 'order.txt')
        script(
            'index.ts',
            `const fs = require('node:fs'); fs.writeFileSync(${lock}, String(process.pid)); fs.appendFileSync(${JSON.stringify(order)}, process.argv.slice(2).join(' ') + '\\n'); await Bun.sleep(300); fs.rmSync(${lock})`,
        )
        const before = new RunControl(join(root, 'fake'))
        expect('run' in before.startOrQueue(project, {type: 'plan'})).toBe(true)
        await until(() => existsSync(order))
        const second = before.startOrQueue(project, {type: 'plan', redo: ['story']})
        const third = before.startOrQueue(project, {type: 'plan', until: 'story'})
        expect('queued' in second && second.queued.command).toBe('bun index.ts run-queue --redo=story')
        expect(readQueue(project.dir).map(q => q.command)).toEqual(['bun index.ts run-queue --redo=story', 'bun index.ts run-queue --until=story'])
        // an action that cannot run at all is refused now, not queued
        expect(() => before.startOrQueue(project, {type: 'plan', redo: ['nonsense']})).toThrow('no such steps')
        expect('queued' in third).toBe(true)
        // the editor goes and another starts: it finds the queue in logs/ and waits for the lock
        const after = new RunControl(join(root, 'fake'))
        expect(after.startQueued(project)).toBeUndefined()
        const stop = after.watchQueues(() => [project], 50)
        const asked = () => readFileSync(order, 'utf8').split('\n').filter(Boolean)
        await until(() => asked().length === 3)
        stop()
        await until(() => after.current(project)?.running === false)
        expect(asked()).toEqual(['run-queue', 'run-queue --redo=story', 'run-queue --until=story'])
        expect(readQueue(project.dir)).toEqual([])
    })
    test('a queued picture keeps what it was given (an edited prompt) until its run has ended', async () => {
        const project = target('run-queue-files')
        mkdirSync(project.dir, {recursive: true})
        const lock = JSON.stringify(join(project.dir, '.lock'))
        const seen = join(project.dir, 'seen.txt')
        // the run reads the prompt file it is named: the queued one must still find it
        script(
            'index.ts',
            `const fs = require('node:fs'); fs.writeFileSync(${lock}, String(process.pid)); const p = process.argv.find(a => a.startsWith('--picture-prompt=')); fs.appendFileSync(${JSON.stringify(seen)}, (p ? fs.readFileSync(p.slice(17), 'utf8') : 'plan') + '\\n'); await Bun.sleep(300); fs.rmSync(${lock})`,
        )
        const runs = new RunControl(join(root, 'fake'))
        expect('run' in runs.startOrQueue(project, {type: 'plan'})).toBe(true)
        await until(() => existsSync(seen))
        const given = mkdtempSync(join(root, 'given-'))
        write(join(given, 'mara.txt'), 'a woman in red')
        const queued = runs.startOrQueue(project, {type: 'pictures', ids: ['mara'], again: true, promptFile: join(given, 'mara.txt')}, undefined, [given])
        expect('queued' in queued).toBe(true)
        expect(existsSync(given)).toBe(false)
        const kept = 'queued' in queued ? queued.queued.files![0]! : ''
        expect(existsSync(kept)).toBe(true)
        const stop = runs.watchQueues(() => [project], 50)
        const lines = () => readFileSync(seen, 'utf8').split('\n').filter(Boolean)
        await until(() => lines().length === 2)
        stop()
        await until(() => runs.current(project)?.running === false && !existsSync(kept))
        expect(lines()).toEqual(['plan', 'a woman in red'])
        expect(existsSync(kept)).toBe(false)
    })
    test('queued library export keeps the displayed picture and description through a replan', async () => {
        const project = target('queued-library-export')
        const file = 'assets/characters/lyra.png'
        const sheet = 'assets/sequence/characters/lyra'
        const manifest = join(project.dir, 'output/assets.json')
        write(join(project.dir, file), 'original picture')
        write(join(project.dir, sheet, 'anchor.png'), 'original anchor')
        write(manifest, JSON.stringify([{kind: 'character', id: 'lyra', name: 'Lyra', file, description: 'long dark hair'}]))
        // The in-progress replan has already reused the id with new text. References still shows the previous picture and text.
        write(
            join(project.dir, 'project.json'),
            JSON.stringify({cast: {characters: [{id: 'lyra', name: 'Lyra'}]}, characterDescriptions: {lyra: 'short white hair'}}),
        )
        const release = lockProject(project.dir, project.id)
        try {
            expect('queued' in new RunControl().startOrQueue(project, {type: 'export-asset', asset: 'lyra', as: 'lyra-copy'})).toBe(true)
        } finally {
            release()
        }
        write(join(project.dir, file), 'new picture')
        write(join(project.dir, sheet, 'anchor.png'), 'new anchor')
        write(manifest, '[]')
        write(join(project.dir, 'project.json'), JSON.stringify({cast: {characters: [{id: 'other', name: 'Other'}]}}))
        const [queued] = readQueue(project.dir)
        const {script, args} = runCommand(project, queued!.request as unknown as import('./runs.ts').RunAction)
        const library = join(project.dir, 'library')
        const proc = Bun.spawn([process.execPath, join(import.meta.dir, '../..', script), ...args], {
            env: {...process.env, FEVERSLOP_LIBRARY: library},
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const [status, errors] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
        expect(status, errors).toBe(0)
        const entry = join(library, 'characters', 'lyra-copy')
        expect(JSON.parse(readFileSync(join(entry, 'asset.json'), 'utf8')).description).toBe('long dark hair')
        expect(readFileSync(join(entry, 'picture.png'), 'utf8')).toBe('original picture')
        expect(readFileSync(join(entry, 'sheet', 'anchor.png'), 'utf8')).toBe('original anchor')
        // the first project lock of a process reads its start time with a PowerShell - up to 5 s on a loaded Windows machine (#1455)
    }, 30_000)
    test('a run that cannot run at all is refused, and what it was given goes', () => {
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-queue-refused')
        mkdirSync(project.dir, {recursive: true})
        const given = mkdtempSync(join(root, 'given-'))
        expect(() => runs.startOrQueue(project, {type: 'pictures', ids: ['a b']}, undefined, [given])).toThrow('no such pictures')
        expect(existsSync(given)).toBe(false)
    })
    test('nothing is started while a run in the terminal holds the lock; it can be seen', () => {
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-c')
        write(join(project.dir, '.lock'), String(process.ppid))
        expect(() => runs.start(project, {type: 'plan'})).toThrow('being worked on by another run')
        expect(runs.current(project)).toMatchObject({source: 'terminal', running: true, pid: process.ppid})
    })
    test('a run in the terminal: its log is followed', () => {
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-d')
        write(join(project.dir, '.lock'), String(process.ppid))
        write(join(project.dir, 'logs/20260101-000000.log'), 'first\nsecond\n')
        const {lines, next} = runs.lines(project, 0)
        expect(lines).toEqual(['first', 'second'])
        write(join(project.dir, 'logs/20260101-000000.log'), 'first\nsecond\nthird\n')
        expect(runs.lines(project, next).lines).toEqual(['third'])
    })
    test('a run in the terminal: a log that grows is read from where it was, a line is shown when it is complete', () => {
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-e')
        const file = join(project.dir, 'logs/20260101-000000.log')
        write(join(project.dir, '.lock'), String(process.ppid))
        write(file, 'first\nsec')
        const one = runs.lines(project, 0)
        expect(one.lines).toEqual(['first'])
        appendFileSync(file, 'ond\n\nthird\n')
        const two = runs.lines(project, one.next)
        expect(two.lines).toEqual(['second', 'third'])
        // a log that starts over (a smaller file) is read from its start
        write(file, 'new\n')
        expect(runs.lines(project, 0).lines).toEqual(['new'])
    })
})

describe('the render servers', () => {
    const server = {name: 'a', url: 'http://a'}
    test('how busy one is, from its queue and stats', async () => {
        const fetcher = (async (url: string) =>
            Response.json(
                url.endsWith('/queue')
                    ? {queue_running: [1], queue_pending: [1, 2]}
                    : {devices: [{name: 'cuda:0 NVIDIA GeForce RTX 5090 : cudaMallocAsync', vram_free: 2 ** 30 * 7.25, vram_total: 2 ** 30 * 32}]},
            )) as unknown as typeof fetch
        expect(await readServer(server, fetcher)).toEqual({
            name: 'a',
            reachable: true,
            running: 1,
            pending: 2,
            device: 'NVIDIA GeForce RTX 5090',
            freeGb: 7.3,
            totalGb: 32,
        })
    })
    test('a wan2gp server (#1204) is asked through its bridge: its jobs are its queue, its version stands for the device', async () => {
        const asked: string[] = []
        const fetcher = (async (url: string) => {
            asked.push(url)
            return Response.json(
                url.endsWith('/health') ? {bridge: 1, wangp: '20.20'} : [{status: 'running'}, {status: 'queued'}, {status: 'queued'}, {status: 'done'}],
            )
        }) as unknown as typeof fetch
        expect(await readServer({name: 'radeon', url: 'http://w:7860', engine: 'wan2gp'}, fetcher)).toEqual({
            name: 'radeon',
            reachable: true,
            running: 1,
            pending: 2,
            device: 'wan2gp 20.20',
        })
        expect(asked.sort()).toEqual(['http://w:7860/feverslop/api/health', 'http://w:7860/feverslop/api/jobs'])
    })
    test('one that does not answer or answers an error is not reachable, and does not fail the page', async () => {
        const down = (async () => {
            throw new Error('refused')
        }) as unknown as typeof fetch
        const bad = (async () => new Response('Bad Gateway', {status: 502})) as unknown as typeof fetch
        for (const fetcher of [down, bad]) expect(await readServer(server, fetcher)).toEqual({name: 'a', reachable: false, running: 0, pending: 0})
    })
    const all = [
        {name: 'rtx', url: 'http://rtx'},
        {name: 'radeon', url: 'http://radeon'},
    ]
    test('a choice by name comes to the URLs of the settings; all of them is the same as saying nothing', () => {
        expect(chosenUrls(all, ['radeon'])).toEqual(['http://radeon'])
        expect(chosenUrls(all, ['rtx', 'radeon'])).toBeUndefined()
        expect(chosenUrls(all, undefined)).toBeUndefined()
    })
    test('no URL or unknown name gets through, and nothing is no choice', () => {
        expect(() => chosenUrls(all, ['http://evil'])).toThrow('no server')
        expect(() => chosenUrls(all, [])).toThrow('at least one')
        expect(() => chosenUrls(all, 'rtx')).toThrow('at least one')
    })
    test('a server of the settings named by its URL keeps its name and credentials', async () => {
        const file = join(root, 'settings-servers.json')
        write(file, {
            comfy: [
                {url: 'http://rtx:8188', name: 'rtx', token: 'secret'},
                {url: 'http://radeon', name: 'radeon'},
            ],
        })
        const before = {settings: process.env.FEVERSLOP_SETTINGS, comfy: process.env.FEVERSLOP_COMFY}
        process.env.FEVERSLOP_SETTINGS = file
        process.env.FEVERSLOP_COMFY = 'http://rtx:8188'
        try {
            const {comfy} = await loadSettings()
            expect(comfy).toHaveLength(1)
            expect(comfy[0]).toMatchObject({url: 'http://rtx:8188', name: 'rtx'})
            expect(comfy[0]!.credentials).toBeDefined()
            // another server stays what the URL says, without anything of the settings
            expect((await loadSettings({comfy: 'http://other:1'})).comfy).toEqual([{url: 'http://other:1', name: 'other:1'}])
        } finally {
            if (before.settings === undefined) delete process.env.FEVERSLOP_SETTINGS
            else process.env.FEVERSLOP_SETTINGS = before.settings
            if (before.comfy === undefined) delete process.env.FEVERSLOP_COMFY
            else process.env.FEVERSLOP_COMFY = before.comfy
        }
    })
    test('a run goes to the chosen servers, and says so', async () => {
        write(join(root, 'fake', 'index.ts'), `console.log(process.env.FEVERSLOP_COMFY ?? 'none')`)
        const runs = new RunControl(join(root, 'fake'))
        const project = target('run-servers')
        mkdirSync(project.dir, {recursive: true})
        expect(runs.start(project, {type: 'plan'}, ['http://radeon']).command).toBe('bun index.ts run-servers --comfy=http://radeon')
        for (let i = 0; i < 200 && !runs.lines(project, 0).lines.length; i++) await Bun.sleep(25)
        expect(runs.lines(project, 0).lines).toEqual(['http://radeon'])
    })
    test('a command with servers can be repeated: where it goes is chosen again', () => {
        expect(allowedOptions('music', 'demo', 'bun index.ts demo --render=videos --comfy=http://evil')).toEqual(['--render=videos'])
    })
})

describe('what a failure means', () => {
    test('what can be told surely, in words, with what to do', () => {
        expect(explainFailure('part of slot-016: ComfyUI job failed in MiniMaxH3AddGuide - HIP out of memory. Tried to allocate 7.17 GiB.')?.text).toContain(
            'ran out of memory',
        )
        expect(explainFailure('clip slot-046: CUDA out of memory')?.text).toContain('ran out of memory')
        expect(explainFailure('ComfyUI x (http://x) has not answered for 5 minutes - start it again')?.text).toContain('does not answer')
        expect(explainFailure('No ComfyUI server reachable (http://x)')?.text).toContain('does not answer')
        expect(explainFailure('casting.json: character "a" is "library:b", but the library has no character "b"')?.action).toContain('Casting')
        expect(explainFailure('Direction needs review: bun run direction x --preview, then --take')?.page).toBe('direction')
    })
    test('everything else stays as it is', () => {
        expect(explainFailure('ffmpeg could not cut this')).toBeUndefined()
    })
    test('forty clips out of memory are one thing to do', async () => {
        const project = target('explained')
        const failures = Array.from({length: 3}, (_, n) => `clip slot-00${n}: CUDA out of memory`)
        write(join(project.dir, 'logs/last-run.json'), {
            command: 'bun index.ts explained',
            pid: 1,
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            exitCode: 1,
            failures,
        })
        const {lastRun} = await readEditorProject(project)
        expect(lastRun?.explained).toHaveLength(1)
        expect(lastRun?.failures).toHaveLength(3)
    })
})

describe('the start page', () => {
    test('a project in a line, from what lies in its folder', () => {
        const project = target('listed')
        write(join(project.dir, 'output/clips/slot-001.json'), {id: 'slot-001'})
        write(join(project.dir, 'output/clips/slot-002.json'), {id: 'slot-002'})
        write(join(project.dir, 'videos/slot-001.mp4'))
        write(join(project.dir, 'assets/clips/slot-001_ff.png'))
        write(join(project.dir, 'assets/characters/ann.png'))
        expect(readListing(project)).toMatchObject({
            id: 'listed',
            kind: 'music',
            title: 'listed',
            clips: 2,
            rendered: 1,
            pictures: 1,
            final: 'missing',
            thumb: {file: 'assets/clips/slot-001_ff.png'},
        })
    })
    // #832: the newest finished video names the project's video on its card - a refinished or post-work one too, never a preview
    test('the newest finished video of a project', () => {
        const project = target('newest')
        write(join(project.dir, 'output/clips/slot-001.json'), {id: 'slot-001'})
        expect(readListing(project).newest).toBeUndefined()
        write(join(project.dir, 'newest--original.mp4'))
        write(join(project.dir, 'newest--original-finished-labeled.mp4'))
        write(join(project.dir, 'newest-preview.mp4'))
        utimesSync(join(project.dir, 'newest--original.mp4'), old, old)
        expect(readListing(project).newest).toBe('newest--original-finished-labeled.mp4')
    })
    test('takes of one thing fold together, from their ids alone', () => {
        const same = (...ids: string[]) => expect(new Set(ids.map(projectGroup)).size).toBe(1)
        same('schwarzer-flur-261026', 'schwarzer-flur-261026-sing', 'schwarzer-flur-261026-sing-c', 'schwarzer-flur-261028', 'schwarzer-flur-261026-b')
        same('witch-test', 'witch-test-2', 'witch-test-6')
        same('gefangen', 'gefangen-261028', 'gefangen-202609282327', 'gefangen-261004-b')
        expect(projectGroup('last-rehearsal')).not.toBe(projectGroup('second-earth-v2'))
        expect(projectGroup('crimson-bloom')).toBe('crimson-bloom')
        expect(projectGroup('a')).toBe('a')
    })
    test('a film by its title, and a broken project.json does not lose the card', () => {
        const film = target('titled', 'film')
        write(join(film.dir, 'project.json'), {screenplay: {title: 'The Title', scenes: []}})
        write(join(film.dir, 'input/idea.txt'))
        expect(readListing(film).title).toBe('The Title')
        write(join(film.dir, 'project.json'), '{"screenplay": ')
        expect(readListing(film).title).toBe('titled')
    })
    test('all projects and films, and the page at every address', async () => {
        write(join(target('listed').dir, 'input/idea.txt'))
        // the page is the built client: a stand-in, so bun run test needs no client build
        const publicDir = join(root, 'public')
        mkdirSync(publicDir, {recursive: true})
        writeFileSync(join(publicDir, 'index.html'), '<title>Workspace</title>')
        const handler = editorHandler(undefined, {publicDir})
        const {projects} = (await (await handler(new Request('http://localhost/api/projects'))).json()) as {projects: {id: string; kind: string}[]}
        expect(projects.some(p => p.id === 'listed' && p.kind === 'music')).toBe(true)
        expect(projects.some(p => p.id === 'titled' && p.kind === 'film')).toBe(true)
        for (const path of [
            '/',
            '/library',
            '/p/music/listed/',
            '/p/music/listed/references',
            '/p/music/listed/direction',
            '/p/music/listed/postwork',
            '/p/film/titled/direction',
            '/p/film/titled/casting',
        ])
            expect((await handler(new Request(`http://localhost${path}`))).headers.get('content-type')).toContain('text/html')
    })
})

describe('the finished videos of a project', () => {
    test('what the name says it is, in a useful order; try-outs and other files are none', async () => {
        const {finalLabel} = await import('./project.ts')
        expect(finalLabel('demo', 'demo.mp4')).toMatchObject({label: 'Final', preview: false})
        expect(finalLabel('demo', 'demo-finished.mp4')).toMatchObject({label: 'Final finished'})
        expect(finalLabel('demo', 'demo-48fps.mp4')).toMatchObject({label: 'Final 48 fps'})
        expect(finalLabel('demo', 'demo-48fps-finished.mp4')).toMatchObject({label: 'Final 48 fps finished'})
        expect(finalLabel('demo', 'demo-preview.mp4')).toMatchObject({label: 'Preview video', preview: true})
        for (const other of ['demo-partial.mp4', 'demo-partial-48fps.mp4', 'demo-2.mp4', 'other.mp4', 'demo.srt', 'demo-b.mp4'])
            expect(finalLabel('demo', other)).toBeUndefined()
        const order = ['demo-preview.mp4', 'demo-48fps-finished.mp4', 'demo.mp4', 'demo-48fps.mp4', 'demo-finished.mp4'].sort(
            (a, b) => finalLabel('demo', a)!.order - finalLabel('demo', b)!.order,
        )
        expect(order).toEqual(['demo.mp4', 'demo-finished.mp4', 'demo-48fps.mp4', 'demo-48fps-finished.mp4', 'demo-preview.mp4'])
    })
    test('each with its size and frame rate, and whether it is older than the clips', async () => {
        const project = target('finals')
        const video = async (name: string, size: string, rate: number) => {
            mkdirSync(project.dir, {recursive: true})
            const proc = Bun.spawn(
                [
                    'ffmpeg',
                    '-y',
                    '-v',
                    'error',
                    '-f',
                    'lavfi',
                    '-i',
                    `color=black:s=${size}:r=${rate}`,
                    '-frames:v',
                    '4',
                    '-c:v',
                    'libx264',
                    '-preset',
                    'ultrafast',
                    '-pix_fmt',
                    'yuv420p',
                    join(project.dir, name),
                ],
                {stdout: 'ignore', stderr: 'ignore'},
            )
            expect(await proc.exited).toBe(0)
        }
        await video('finals.mp4', '64x36', 24)
        await video('finals-48fps.mp4', '128x72', 48)
        await video('finals-partial.mp4', '64x36', 24)
        await video('finals-labeled.mp4', '64x36', 24)
        writeFileSync(join(project.dir, 'finals-labeled.youtube.txt'), 'Finals\n\nMade with AI.')
        write(join(project.dir, 'output/clips/slot-001.json'), {
            id: 'slot-001',
            frameStart: 0,
            frames: 24,
            section: 'A',
            beatId: 'b',
            shots: [],
            assets: {pictures: [], audio: []},
            prompt: '',
        })
        write(join(project.dir, 'videos/slot-001.mp4'))
        utimesSync(join(project.dir, 'videos/slot-001.mp4'), old, old)
        utimesSync(join(project.dir, 'finals-48fps.mp4'), new Date(500_000), new Date(500_000))
        const {finals} = await readEditorProject(project)
        expect(finals.map(f => [f.file, f.label, f.width, f.height, f.fps, f.state])).toEqual([
            ['finals.mp4', 'Final', 64, 36, 24, 'current'],
            ['finals-labeled.mp4', 'Final + AI label', 64, 36, 24, 'current'],
            ['finals-48fps.mp4', 'Final 48 fps', 128, 72, 48, 'older'],
        ])
        // what a post-work step made is said, for its page, with the YouTube text written for it (#807)
        expect(finals.find(f => f.file === 'finals-labeled.mp4')).toMatchObject({postwork: true, youtube: 'Finals\n\nMade with AI.'})
        expect(finals.find(f => f.file === 'finals.mp4')).not.toHaveProperty('postwork')
    })
})

describe('marks', () => {
    const clip = (id: string, more = {}) => ({
        id,
        frameStart: 0,
        frames: 24,
        section: 'A',
        beatId: 'b',
        shots: [],
        assets: {pictures: [], audio: []},
        prompt: '',
        ...more,
    })
    test('what is known against a clip, from what is on disk', async () => {
        const project = target('marked')
        const {dir} = project
        write(join(dir, 'output/clips/slot-001.json'), clip('slot-001', {dropped: ['Ann']}))
        write(join(dir, 'output/clips/slot-002.json'), clip('slot-002', {startsFrom: 'slot-001'}))
        write(join(dir, 'output/clips/slot-003.json'), clip('slot-003'))
        write(join(dir, 'videos/slot-002.mp4'))
        utimesSync(join(dir, 'videos/slot-002.mp4'), old, old)
        write(join(dir, 'assets/clips/slot-001_lf.png'))
        write(join(dir, 'videos/slot-003.mp4'))
        write(join(dir, 'old/leaks/slot-003-seed-1.mp4'))
        write(join(dir, 'logs/last-run.json'), {
            command: 'bun index.ts marked',
            pid: 1,
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            exitCode: 1,
            failures: ['clip slot-001: HIP out of memory'],
        })
        const {statSync: stat} = await import('node:fs')
        write(join(dir, 'output/leak-scan.json'), {
            clips: {
                'slot-003': {video: Math.round(stat(join(dir, 'videos/slot-003.mp4')).mtimeMs), from: 1, to: 2, samples: 3},
                'slot-002': {video: 1, from: 1, to: 2, samples: 3},
            },
        })
        const {clips} = await readEditorProject(project)
        const kinds = (id: string) =>
            clips
                .find(c => c.id === id)!
                .marks.map(m => m.kind)
                .toSorted()
        expect(kinds('slot-001')).toEqual(['dropped', 'failed'])
        // the scan of slot-002 was of another version of the file: it says nothing about this one
        expect(kinds('slot-002')).toEqual(['older-start'])
        expect(kinds('slot-003')).toEqual(['backdrop', 'backdrop-attempt'])

        // the texture chains and a film's joins mark the clip that goes on - only while it is the file they were found in
        const stamp = (id: string) => Math.round(stat(join(dir, `videos/${id}.mp4`)).mtimeMs)
        write(join(dir, 'output/texture-chains.json'), {
            gritty: {'slot-003': {from: 'slot-002', fine: 1.4, usual: 1.02, videos: [stamp('slot-002'), stamp('slot-003')]}},
        })
        write(join(dir, 'output/join-check.json'), {
            'slot-002>slot-003': {fits: false, differences: ['Ann holds no cup'], fingerprint: 'f', videos: [stamp('slot-002'), stamp('slot-003')]},
            'slot-001>slot-002': {fits: false, differences: ['old'], fingerprint: 'f', videos: [1, 2]},
        })
        const again = (await readEditorProject(project)).clips.find(c => c.id === 'slot-003')!.marks
        expect(again.filter(m => m.kind === 'grittier' || m.kind === 'join').map(m => m.text)).toEqual([
            'Grittier than slot-002 it goes on from: fine detail x1.40 (at an ordinary cut x1.02)',
            'At the cut from slot-002: Ann holds no cup',
        ])
        expect((await readEditorProject(project)).clips.find(c => c.id === 'slot-002')!.marks.map(m => m.kind)).toEqual(['older-start'])
    })
})

describe('the casting', () => {
    const cast = {
        characters: [
            {id: 'ann', name: 'Ann'},
            {id: 'band', name: 'Band', isGroup: true},
        ],
        locations: [{id: 'hall', name: 'Hall'}],
    }
    const project = () => target('cast')
    // what the library variable was before: put back after the tests, not deleted (#1006)
    const libraryBefore = process.env.FEVERSLOP_LIBRARY
    const save = async () => {
        write(join(root, 'library/characters/kael/asset.json'), {name: 'Kael', description: 'a man', source: 'x/y'})
        write(join(root, 'library/characters/kael/picture.png'))
        process.env.FEVERSLOP_LIBRARY = join(root, 'library')
    }
    beforeAll(async () => {
        await save()
        const {dir} = project()
        write(join(dir, 'project.json'), {cast})
        write(join(dir, 'input/idea.txt'))
        write(join(dir, 'assets/characters/ann.png'))
        write(join(dir, 'casting.json'), JSON.stringify({characters: {ann: 'project:ann', band: 'project:band'}, locations: {hall: 'library:gone'}}, null, 2))
    })
    afterAll(() => {
        if (libraryBefore === undefined) delete process.env.FEVERSLOP_LIBRARY
        else process.env.FEVERSLOP_LIBRARY = libraryBefore
    })
    test('every role with its entry, the clips that use it and what is wrong', async () => {
        const casting = await readCasting(project(), [
            {id: 'slot-001', pictures: [{file: 'assets/characters/ann.png'}]},
            {id: 'slot-002', pictures: []},
        ])
        expect(casting.options.character).toEqual(['kael'])
        const ann = casting.roles.find(r => r.id === 'ann')!
        expect(ann).toMatchObject({entry: 'project:ann', clips: ['slot-001'], picture: {file: 'assets/characters/ann.png'}, errors: []})
        expect(casting.roles.find(r => r.id === 'hall')!.errors[0]).toContain('library has no location "gone"')
    })
    test('the props with pictures of their own: only with propPictures, the library ones named (#944)', async () => {
        expect(await readCasting(project(), [])).toMatchObject({propPictures: false, props: [], libraryProps: []})
        const {dir} = project()
        write(join(dir, 'project.json'), {cast: {...cast, characters: [{id: 'ann', name: 'Ann', prop: 'an electric guitar'}, cast.characters[1]]}})
        write(join(dir, 'config.json'), {propPictures: true})
        write(join(dir, 'assets/props/electric-guitar.png'))
        write(join(dir, 'assets/props/electric-guitar.png.json'), {pinned: true, note: 'copied from library/props/strat/picture.png'})
        write(join(root, 'library/props/strat/asset.json'), {name: 'sunburst Strat', description: 'a sunburst Stratocaster'})
        try {
            const casting = await readCasting(project(), [{id: 'slot-001', pictures: [{file: 'assets/props/electric-guitar.png'}]}])
            expect(casting.propPictures).toBe(true)
            expect(casting.props).toEqual([
                {
                    character: 'ann',
                    characterName: 'Ann',
                    id: 'electric-guitar',
                    name: 'electric guitar',
                    description: 'an electric guitar',
                    picture: {file: 'assets/props/electric-guitar.png', v: expect.any(Number)},
                    libraryId: 'strat',
                    clips: ['slot-001'],
                },
            ])
            expect(casting.libraryProps).toEqual([{id: 'strat', name: 'sunburst Strat', description: 'a sunburst Stratocaster'}])
        } finally {
            write(join(dir, 'project.json'), {cast})
            rmSync(join(dir, 'config.json'))
        }
    })
    test('a choice changes that one entry and nothing else', async () => {
        await writeCastingEntry(project(), 'character', 'ann', 'library:kael')
        expect(JSON.parse(readFileSync(join(project().dir, 'casting.json'), 'utf8'))).toEqual({
            characters: {ann: 'library:kael', band: 'project:band'},
            locations: {hall: 'library:gone'},
        })
    })
    test('an asset the library does not have, or anything else, is refused', async () => {
        await expect(writeCastingEntry(project(), 'character', 'ann', 'library:typo')).rejects.toThrow('neither')
        await expect(writeCastingEntry(project(), 'character', 'ann', 'project:band')).rejects.toThrow('neither')
    })
    test('never while a run holds the lock', async () => {
        const {dir} = project()
        write(join(dir, '.lock'), String(process.ppid))
        await expect(writeCastingEntry(project(), 'character', 'ann', 'project:ann')).rejects.toThrow('another run')
        rmSync(join(dir, '.lock'))
    })
    test('the library knows who uses an asset from the casting files', async () => {
        const {assets} = await readLibrary()
        expect(assets.find(a => a.id === 'kael')).toMatchObject({
            kind: 'character',
            name: 'Kael',
            picture: {file: 'characters/kael/picture.png'},
            usedBy: [{kind: 'music', id: 'cast', role: 'ann'}],
        })
    })
    test('what is being made in the library is not served', async () => {
        const library = join(root, 'library')
        write(join(library, '.work/x.png'))
        const handler = editorHandler()
        expect((await handler(new Request('http://localhost/library/media/.work/x.png'))).status).toBe(404)
        expect((await handler(new Request('http://localhost/library/media/characters/kael/picture.png'))).status).toBe(200)
        expect((await handler(new Request('http://localhost/library/media/characters/kael/asset.json'))).status).toBe(404)
    })
})

describe('a choice per clip of a film', () => {
    test('kept in its own small file, gone again when there is no choice; only for clips there are', async () => {
        const film = target('chosen', 'film')
        write(join(film.dir, 'input/idea.txt'))
        write(join(film.dir, 'output/clips/clip-001.json'), {id: 'clip-001'})
        const handler = editorHandler()
        const post = (clip: string, body: unknown) =>
            handler(new Request(`http://localhost/p/film/chosen/api/override/${clip}`, {method: 'POST', body: JSON.stringify(body)}))
        expect((await post('clip-001', {placeView: 3})).status).toBe(200)
        expect(JSON.parse(readFileSync(join(film.dir, 'clip-overrides/clip-001.json'), 'utf8'))).toEqual({placeView: 3})
        expect((await post('clip-001', null)).status).toBe(200)
        expect(existsSync(join(film.dir, 'clip-overrides/clip-001.json'))).toBe(false)
        expect((await post('clip-999', {placeView: 3})).status).toBe(400)
    })
})

// #833: the next-step bar of every page shows what the command says - the same function, asked through the workspace and the terminal
test('the next step in the workspace is the one bun run status says', async () => {
    const project = target('next-step')
    write(join(project.dir, 'input/lyrics.txt'), 'la la la')
    write(join(project.dir, 'project.json'), {story: 'Ann rows out.'})
    const answer = (await (await editorHandler()(new Request('http://localhost/p/music/next-step/api/status'))).json()) as {
        next: {command?: string; why: string}
    }
    const cli = Bun.spawnSync(['bun', join(here, 'tools/status.ts'), 'next-step', '--json'], {cwd: root, env: {...process.env, NO_COLOR: '1'}})
    const said = JSON.parse(cli.stdout.toString()) as {next: {command?: string; why: string}}
    expect(answer.next.why).toBe(said.next.why)
    expect(answer.next.command).toBe(said.next.command)
    expect(answer.next.command).toContain('bun index.ts next-step')
})

// #835: what the Casting page offers to take over - the finished characters of the other music videos, with their names
test('the finished assets of the other projects', async () => {
    const write2 = (file: string, content: unknown = 'x') => write(join(root, file), content)
    write2('projects/taker/project.json', {cast: {characters: [{id: 'ann', name: 'Ann'}], locations: []}})
    write2('projects/giver/project.json', {cast: {characters: [{id: 'ann', name: 'Ann'}], locations: []}, characterDescriptions: {ann: 'tall'}})
    write2('projects/giver/assets/characters/ann.png')
    write2('projects/giver/assets/characters/bob.partial.png')
    const answer = (await (await editorHandler()(new Request('http://localhost/p/music/taker/api/asset-sources?kind=character'))).json()) as {
        sources: {project: string; assets: unknown[]}[]
    }
    expect(answer.sources.find(s => s.project === 'giver')).toEqual({project: 'giver', assets: [{id: 'ann', name: 'Ann', described: true}]})
    expect(answer.sources.some(s => s.project === 'taker')).toBe(false)
    expect((await editorHandler()(new Request('http://localhost/p/music/taker/api/asset-sources?kind=prop'))).status).toBe(400)
})

test('malformed URL paths return a JSON error', async () => {
    const response = await editorHandler()(new Request('http://localhost/%zz'))
    expect(response.status).toBe(400)
    expect(((await response.json()) as {error: string}).error).toBeTruthy()
})
test('traversal overrides cannot replace or delete project.json', async () => {
    const film = target('safe-override', 'film')
    write(join(film.dir, 'input/idea.txt'))
    const file = join(film.dir, 'project.json')
    const original = '{"screenplay":{}}'
    write(file, original)
    for (const body of [{placeView: 3}, null]) {
        const response = await editorHandler()(
            new Request('http://localhost/p/film/safe-override/api/override/..%2F..%2Fproject', {method: 'POST', body: JSON.stringify(body)}),
        )
        expect(response.status).toBe(400)
        expect(readFileSync(file, 'utf8')).toBe(original)
    }
})
test('film listings include prop pictures', () => {
    const film = target('props-count', 'film')
    write(join(film.dir, 'input/idea.txt'))
    write(join(film.dir, 'assets/props/umbrella.png'))
    expect(readListing(film).pictures).toBe(1)
})
test('unused GET run route is absent', async () => {
    write(join(target('no-run').dir, 'input/idea.txt'))
    expect((await editorHandler()(new Request('http://localhost/p/music/no-run/api/run'))).status).toBe(404)
})

describe('a picture sent from the page', () => {
    const png = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a40000000049454e44ae426082',
        'hex',
    )
    test('is what its first bytes say: a PNG, a JPEG or a WebP, never what its name says', () => {
        expect(pictureType(png)).toBe('png')
        expect(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
        expect(pictureType(new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]))).toBe('webp')
        expect(pictureType(new Uint8Array(Buffer.from('<svg onload=alert(1)>')))).toBeUndefined()
        expect(pictureType(new Uint8Array([]))).toBeUndefined()
    })
    test('goes into a folder of its own under a name the server gives it, with what is sent with it', async () => {
        const upload = await takePictureUpload(new File([png], '../../evil.png'))
        expect(basename(upload.file)).toBe('picture.png')
        expect(dirname(upload.file)).toBe(upload.folder)
        expect(dirname(await upload.text('prompt', 'a hall'))).toBe(upload.folder)
        upload.drop()
        expect(existsSync(upload.folder)).toBe(false)
    })
    test('what is not a picture, empty or too large is refused', async () => {
        await expect(takePictureUpload(new File(['hello'], 'a.png'))).rejects.toThrow('not a picture')
        await expect(takePictureUpload(new File([], 'a.png'))).rejects.toThrow('empty')
        await expect(takePictureUpload('a.png')).rejects.toThrow('no picture sent')
        expect(() => checkUploadSize(new Request('http://localhost/', {method: 'POST', headers: {'content-length': String(UPLOAD_MAX_BYTES * 2)}}))).toThrow(
            'too large',
        )
    })
    test('as the anchor of a reference picture: only for one there is, only a picture', async () => {
        const project = target('own-anchor')
        write(join(project.dir, 'input/lyrics.txt'))
        write(join(project.dir, 'casting.json'), {characters: {ann: 'library:ann-v1'}})
        write(join(project.dir, 'project.json'), {castingCopies: {'character:ann': {library: 'ann-v1', fingerprint: 'original'}}})
        write(join(project.dir, 'output/assets.json'), [
            {kind: 'character', id: 'ann', name: 'Ann', file: 'assets/characters/ann.png', prompt: 'Ann', description: 'Ann'},
            {kind: 'prop', id: 'cup', name: 'Cup', file: 'assets/props/cup.png', prompt: 'a cup', description: 'a cup'},
        ])
        const send = async (picture: string, file: File) => {
            const form = new FormData()
            form.set('picture', file)
            const response = await editorHandler()(
                new Request(`http://localhost/p/music/own-anchor/api/references/${picture}/own-anchor`, {method: 'POST', body: form}),
            )
            return {status: response.status, error: ((await response.json()) as {error?: string}).error}
        }
        expect(await send('nobody', new File([png], 'a.png'))).toEqual({status: 404, error: 'no picture nobody'})
        expect((await send('cup', new File([png], 'a.png'))).error).toContain('is a prop')
        expect((await send('ann', new File(['<svg/>'], 'a.png'))).error).toContain('not a picture')
    })
})

test('a LAN start answers its own network names and still refuses any other name', async () => {
    expect((await editorHandler()(new Request('http://192.168.1.5/'))).status).toBe(403)
    const lan = editorHandler(undefined, {hosts: new Set(['192.168.1.5'])})
    expect((await lan(new Request('http://192.168.1.5/api/projects'))).status).not.toBe(403)
    expect((await lan(new Request('http://evil.example/api/projects'))).status).toBe(403)
})
