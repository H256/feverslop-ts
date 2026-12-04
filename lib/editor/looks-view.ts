import {existsSync, statSync} from 'node:fs'
import {defaults} from '../config.ts'
import {libraryDir} from '../library.ts'
import {lookOf, lookStyle, allLooks, previewFile, saveOwnLook} from '../looks.ts'
import {readInputFile} from '../inputs.ts'
import {loadProjectConfig} from '../config.ts'
import {readDelivery} from '../delivery.ts'
import {DELIVERIES} from '../../shared/deliveries.ts'
import type {LooksView} from '../../shared/workspace.ts'
import {styleFile} from './preproduction/look.ts'
import type {EditorTarget} from './project.ts'

// The looks and deliveries for the pickers of the workspace (#1277): with a project's choice when asked for one.

export async function looksView(target?: EditorTarget): Promise<LooksView> {
    const library = await libraryDir()
    const config = target ? await loadProjectConfig(target.dir) : defaults
    return {
        looks: allLooks(library).map(look => {
            const file = previewFile(library, look.id)
            return {...look, ...(existsSync(file) ? {preview: `/library/media/looks/${look.id}.png?v=${Math.round(statSync(file).mtimeMs)}`} : {})}
        }),
        deliveries: DELIVERIES.map(({id, name, about}) => ({id, name, about})),
        workflow: config.videoWorkflow,
        look: target ? ((config as {look?: string}).look ?? '') : '',
        delivery: target ? ((config as {delivery?: string}).delivery ?? '') : '',
        ...(target ? {chosen: readDelivery(target.dir).chosen} : {}),
    }
}

/** "Save as my look": the style of the project under a name of the user's - what `bun run look <id> --save-as=` does. */
export async function saveProjectLook(target: EditorTarget, name: unknown) {
    if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new Error('a name for the look, up to 60 characters')
    const base = await lookOf((await loadProjectConfig(target.dir)).look)
    return saveOwnLook(name, lookStyle(base, await readInputFile(styleFile(target.dir))), base)
}
