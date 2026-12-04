import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {type Finish, MILD_FINISH} from '../finish.ts'
import {renameHeld} from '../previous-output.ts'

// The finish of a project as `bun run finish` keeps it in config.json (#1274): the fields that differ from the mild one, so a
// new final video (a render, a refinish) is finished the same way.

export function finishSetting(f: Finish): true | Partial<Finish> {
    const own = Object.fromEntries(
        Object.entries(f).filter(([key, value]) => {
            const mild = MILD_FINISH[key as keyof Finish]
            // an option that is off and that the mild finish does not have is not written
            if (mild === undefined) return !(value === undefined || value === 0 || value === '' || value === 'none')
            return value !== mild
        }),
    ) as Partial<Finish>
    return Object.keys(own).length ? own : true
}

export function saveFinish(dir: string, f: Finish) {
    const file = join(dir, 'config.json')
    const config = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
    // whole or not at all: a file a run is reading is never half written
    writeFileSync(`${file}.tmp`, `${JSON.stringify({...config, finish: finishSetting(f)}, null, 2)}\n`)
    renameHeld(`${file}.tmp`, file)
}
