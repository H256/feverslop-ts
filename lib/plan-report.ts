import type {Timing} from './timings.ts'

/** One step of a planning run (#1250): what its LLM calls cost, split into first calls and repeats of the same label. */
export type PlanStepRow = {
    step: string
    calls: number
    first: number
    again: number
    retries: number
    failed: number
    unknownUsage: number
    promptTokens: number
    outputTokens: number
    firstOutputTokens: number
    againOutputTokens: number
    reasoningTokens: number
    callSeconds: number
    prefillSeconds: number
    wallSeconds: number
}

const sum = (rows: Timing[], pick: (t: Timing) => number | undefined) => rows.reduce((n, t) => n + (pick(t) ?? 0), 0)

/** The LLM calls of a run grouped by step; a total row last. A call without a label counts as a first call. */
export function planReport(timings: Timing[]): PlanStepRow[] {
    const llm = timings.filter(t => t.kind === 'llm')
    const seen = new Set<string>()
    const isAgain = new Map<Timing, boolean>()
    for (const t of llm) {
        const key = t.label ? `${t.step}|${t.label}` : undefined
        isAgain.set(t, !!key && seen.has(key))
        if (key) seen.add(key)
    }
    const row = (step: string, rows: Timing[]): PlanStepRow => {
        const ends = rows.map(t => Date.parse(t.at)).filter(Number.isFinite)
        const starts = rows.map(t => Date.parse(t.at) - t.seconds * 1000).filter(Number.isFinite)
        const again = rows.filter(t => isAgain.get(t))
        const first = rows.filter(t => !isAgain.get(t))
        return {
            step,
            calls: rows.length,
            first: first.length,
            again: again.length,
            retries: rows.filter(t => t.outcome === 'retry').length,
            failed: rows.filter(t => t.outcome === 'failed').length,
            unknownUsage: rows.filter(t => t.completionTokens === undefined).length,
            promptTokens: sum(rows, t => t.promptTokens),
            outputTokens: sum(rows, t => t.completionTokens),
            firstOutputTokens: sum(first, t => t.completionTokens),
            againOutputTokens: sum(again, t => t.completionTokens),
            reasoningTokens: sum(rows, t => t.reasoningTokens),
            callSeconds: sum(rows, t => t.seconds),
            prefillSeconds: sum(rows, t => t.firstTokenSeconds),
            wallSeconds: ends.length ? (Math.max(...ends) - Math.min(...starts)) / 1000 : 0,
        }
    }
    const steps = [...new Set(llm.map(t => t.step ?? 'unknown step'))]
    return [
        ...steps.map(s =>
            row(
                s,
                llm.filter(t => (t.step ?? 'unknown step') === s),
            ),
        ),
        row('total', llm),
    ]
}

const minutes = (seconds: number) => {
    const s = Math.round(seconds)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** A Markdown table; the normed columns are output tokens decoded at 20 and 10 t/s, not measured times. */
export function formatPlanReport(rows: PlanStepRow[]): string {
    const head =
        '| Step | Calls (first/again) | Retries | Failed | Unknown usage | Prompt tok | Output tok (first/again) | Thinking tok | Wall | Call time | To first token | @20 t/s | @10 t/s |'
    const lines = rows.map(
        r =>
            `| ${r.step === 'total' ? '**total**' : r.step} | ${r.calls} (${r.first}/${r.again}) | ${r.retries} | ${r.failed} | ${r.unknownUsage} | ${r.promptTokens} | ${r.outputTokens} (${r.firstOutputTokens}/${r.againOutputTokens}) | ${r.reasoningTokens} | ${minutes(r.wallSeconds)} | ${minutes(r.callSeconds)} | ${minutes(r.prefillSeconds)} | ${minutes(r.outputTokens / 20)} | ${minutes(r.outputTokens / 10)} |`,
    )
    return [head, `|${'---|'.repeat(13)}`, ...lines].join('\n')
}
