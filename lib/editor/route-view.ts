import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Project} from '../project.ts'
import {routeOf} from '../route.ts'
import type {Status} from '../status.ts'

/** The route of a music video for the workspace's stage bar (#1271) - undefined when its project cannot be read. */
export async function routeOfProject(dir: string, status: Pick<Status, 'render' | 'steps' | 'next'>) {
    const file = join(dir, 'project.json')
    try {
        return await routeOf(dir, status, existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Project) : ({} as Project))
    } catch {
        return undefined
    }
}
