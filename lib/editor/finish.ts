import {mkdtempSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {probeVideo} from '../assemble.ts'
import {finishOf, type LookPreset, MILD_FINISH, NEUTRAL_FINISH, type Finish} from '../finish.ts'
import {askedFinish, finishSource, finishStill} from '../postwork/finish-plan.ts'
import {removeHeld} from '../previous-output.ts'
import {KindError} from '../service-error.ts'
import type {FinishView} from '../../shared/workspace.ts'
import type {EditorTarget} from './project.ts'

// The colour of a finished video on the Post-work page (#1274): what the project has, and one frame before and after what is asked.

const projectFinish = (dir: string): boolean | Partial<Finish> => {
    try {
        return (JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {finish?: boolean | Partial<Finish>}).finish ?? false
    } catch {
        return false
    }
}

export async function finishView(dir: string): Promise<FinishView> {
    const setting = projectFinish(dir)
    const f = finishOf(setting) ?? MILD_FINISH
    return {
        on: setting !== false,
        picture: {
            look: f.look ?? 'none',
            lut: f.lut ?? '',
            colorMatch: f.colorMatch,
            exposure: f.exposure ?? 0,
            contrast: f.contrast,
            saturation: f.saturation,
            temperature: f.temperature ?? 0,
            vignette: f.vignette ?? 0,
            sharpen: f.sharpen,
            grain: f.grain,
        },
    }
}

const NUMBERS = ['exposure', 'contrast', 'saturation', 'temperature', 'vignette', 'sharpen', 'grain'] as const

/** The finish a request of the page asks for a still: only the fields it names. */
export function stillFinish(dir: string, asked: URLSearchParams): Finish {
    const given: Partial<Finish> = {}
    if (asked.has('look')) given.look = asked.get('look') as LookPreset
    if (asked.has('lut')) given.lut = asked.get('lut')!
    for (const name of NUMBERS) if (asked.has(name) && asked.get(name) !== '') given[name] = Number(asked.get(name))
    return askedFinish(asked.has('plain') ? NEUTRAL_FINISH : projectFinish(dir), given)
}

export async function finishPreview(target: EditorTarget, asked: URLSearchParams) {
    const folder = mkdtempSync(join(tmpdir(), 'finish-still-'))
    try {
        const video = finishSource(target.dir, target.id, asked.get('from') ?? undefined)
        const probe = await probeVideo(video)
        const seconds = probe.frames / probe.fps
        const at = Math.min(Math.max(0, Number(asked.get('at') ?? seconds / 3) || 0), Math.max(0, seconds - 0.1))
        const out = {before: join(folder, 'before.jpg'), after: join(folder, 'after.jpg')}
        await finishStill(video, stillFinish(target.dir, asked), at, target.dir, out)
        const url = (file: string) => `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`
        return {at, seconds, before: url(out.before), after: url(out.after)}
    } catch (e) {
        throw new KindError('invalid', (e as Error).message)
    } finally {
        removeHeld(folder)
    }
}
