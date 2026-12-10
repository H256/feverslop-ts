import {mkdirSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import type {InstrumentRest} from '../../shared/direction.ts'
import {parseMarks, restsFile, restsText} from '../rests.ts'
import {withProjectLock} from '../lock.ts'
import {partialOf, replaceWithPartial} from '../json-file.ts'
import type {EditorTarget} from './project.ts'

// The instrument pauses (#1406) and solos (#1256) set by hand, as the workspace shows and changes them: input/rests.txt, the same file and the same
// check as by hand - the next plan run cuts them out of the shots' activity and plans the shots again.

const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

/** The pauses written as the whole list; each checked as a line of the file is. */
export async function writeRests(target: EditorTarget, value: unknown): Promise<{rests: InstrumentRest[]; changed: boolean}> {
    if (!Array.isArray(value)) throw new Error('the pauses must be a list')
    const lines = (value as InstrumentRest[]).map(r => `${r?.stem} ${time(Number(r?.start))}-${time(Number(r?.end))}${r?.solo === true ? ' solo' : ''}`)
    const body = lines.length ? `${lines.join('\n')}\n` : ''
    const rests = parseMarks(body)
    return withProjectLock(target.dir, target.id, () => {
        const file = restsFile(target.dir)
        if (body === restsText(target.dir)) return {rests, changed: false}
        mkdirSync(dirname(file), {recursive: true})
        writeFileSync(partialOf(file), body)
        replaceWithPartial(file)
        return {rests, changed: true}
    })
}
