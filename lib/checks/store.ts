import {jsonStamp} from '../provenance.ts'
import {existsSync, mkdirSync, readFileSync, statSync} from 'node:fs'
import {join} from 'node:path'
import {describe as describeFindings, type Finding} from '../clip-qa.ts'
import {videoStamp} from '../clip-checks.ts'
import {writeJsonFile} from '../json-file.ts'
import type {BeatShots} from '../project.ts'
import type {ShotAnswer} from './ask-plan.ts'
import type {PlanFinding} from './plan.ts'

// What `bun run check` found, kept in output/checks.json (#1272) for the workspace. A finding counts only for what it was made
// on: a clip's for the very file measured, an answer about a beat's shots for exactly those shots.

export const CHECKS_FILE = join('output', 'checks.json')

export type ChecksRecord = {
    version: 1
    clips: Record<string, {video: number; findings: Finding[]; vision?: boolean}>
    asked: Record<string, {plan: string; shots: ShotAnswer[]}>
    /** the beats planned again because of a finding: once, then the mark stays */
    replanned: string[]
}

export const planStamp = (plan: BeatShots | string[]) => jsonStamp(plan)

export function readChecks(dir: string): ChecksRecord {
    const empty: ChecksRecord = {version: 1, clips: {}, asked: {}, replanned: []}
    const file = join(dir, CHECKS_FILE)
    try {
        return existsSync(file) ? {...empty, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<ChecksRecord>)} : empty
    } catch {
        return empty
    }
}

export function writeChecks(dir: string, record: ChecksRecord) {
    mkdirSync(join(dir, 'output'), {recursive: true})
    writeJsonFile(join(dir, CHECKS_FILE), record)
}

/** What is found against the rendered clip: by `bun run check` for this very file, else what its render kept next to it. */
export function clipFindings(dir: string, clip: string, record: ChecksRecord): Finding[] {
    const stamp = videoStamp(dir, clip)
    if (stamp === undefined) return []
    const checked = record.clips[clip]
    if (checked && checked.video === stamp) return checked.findings
    const sidecar = join(dir, 'videos', `${clip}.checks.json`)
    try {
        // written after the clip: one older than it belongs to an earlier take
        if (!existsSync(sidecar) || statSync(sidecar).mtimeMs + 2000 < stamp) return []
        return (JSON.parse(readFileSync(sidecar, 'utf8')) as {findings?: Finding[]}).findings ?? []
    } catch {
        return []
    }
}

export type CheckMark = {kind: 'plan' | 'check'; text: string}

/** The marks of the plan and the render checks of every clip, for the workspace. */
export function checkMarks(dir: string, plan: PlanFinding[]): (clip: string) => CheckMark[] {
    const record = readChecks(dir)
    return clip => {
        const findings = clipFindings(dir, clip, record)
        return [
            ...plan.filter(f => f.clip === clip).map((f): CheckMark => ({kind: 'plan', text: f.text})),
            ...findings.map((f): CheckMark => ({kind: 'check', text: `The render has ${describeFindings([f])}`})),
        ]
    }
}
