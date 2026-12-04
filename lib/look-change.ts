import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {loadProjectConfig} from './config.ts'
import {writeConfig} from './editor/projectconfig.ts'
import {styleFile} from './editor/preproduction/look.ts'
import type {EditorTarget} from './editor/project.ts'
import {lookInput, readInputFile} from './inputs.ts'
import {writeJsonFile} from './json-file.ts'
import {ask, configureLlm, type AskOptions} from './llm.ts'
import {withProjectLock} from './lock.ts'
import {lookOf, lookStyle} from './looks.ts'
import {fingerprintOf, type Project} from './project.ts'
import {lookBriefPrompt} from './prompts.ts'
import {loadSettings} from './settings.ts'

// A planned music video put into another look (#1277): the style and the look of the whole are written anew, what was planned -
// story, cast, the texts of people and places, beats and shots - stays. The pictures carry the look: they are drawn again in it.

export async function switchLook(target: EditorTarget, id: string, write: (options: AskOptions) => Promise<string> = ask) {
    const look = await lookOf(id)
    const config = await loadProjectConfig(target.dir)
    if (config.look === id) return {changed: false, planned: false}
    const result = await writeConfig(target, {look: id})
    if (result.problems.length) throw new Error(result.problems.join('; '))
    return withProjectLock(target.dir, target.id, async () => {
        const file = join(target.dir, 'project.json')
        let data: Project
        try {
            data = JSON.parse(readFileSync(file, 'utf8')) as Project
        } catch {
            return {changed: true, planned: false}
        }
        // not planned that far: the next run writes the look of the whole from the new style
        if (data.lookBrief === undefined) return {changed: true, planned: false}
        if (write === ask) configureLlm((await loadSettings({projectModel: config.llm.model})).llm)
        data.lookBrief = await write(lookBriefPrompt(lookStyle(look, await readInputFile(styleFile(target.dir))), data.summary ?? ''))
        // taken as seen: the change redoes nothing more
        data.inputs = {...data.inputs, look: fingerprintOf(await lookInput(id))}
        writeJsonFile(file, data)
        return {changed: true, planned: true}
    })
}
