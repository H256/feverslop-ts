// The cost of a planning run per step (#1250): LLM calls, first calls and repeats, tokens, wall and prefill time, and
// the decode time at 20 and 10 t/s. Reads the central timing store, or one run's file with FEVERSLOP_TIMINGS=<file>.
import {parseArgs} from 'node:util'
import {cli} from '../lib/cli.ts'
import {formatPlanReport, planReport} from '../lib/plan-report.ts'
import {parseSince} from '../lib/stats-report.ts'
import {readTimings} from '../lib/timings.ts'

cli('plan-report')
const {values} = parseArgs({args: Bun.argv.slice(2), options: {project: {type: 'string'}, since: {type: 'string'}, json: {type: 'boolean'}}})
const since = values.since ? parseSince(values.since) : undefined
const timings = readTimings().filter(t => (!values.project || t.project === values.project) && (since === undefined || Date.parse(t.at) >= since))
const rows = planReport(timings)
console.log(values.json ? JSON.stringify(rows, null, 2) : formatPlanReport(rows))
