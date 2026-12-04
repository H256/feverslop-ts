import {readdirSync} from 'node:fs'
import {workflowDir} from '../config.ts'

/** The clip workflows the Lab can render with: the reference-to-video ones. */
export const labWorkflows = () =>
    readdirSync(workflowDir)
        .filter(file => file.startsWith('h3-ref2video') && file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.endsWith('-builder.ts'))
        .map(file => file.slice(0, -3))
        .sort()
