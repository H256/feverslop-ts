import {readRests} from '../rests.ts'
import {briefTokens, rewriteBrief} from '../../shared/brief.ts'
import {createHash, randomUUID} from 'node:crypto'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {withProjectLock, lockHolder} from '../lock.ts'
import {busy} from '../service-error.ts'
import {writeJsonFile} from '../json-file.ts'
import type {Project} from '../project.ts'
import type {FilmProject} from '../film/types.ts'
import type {AskOptions} from '../llm.ts'
import type {DirectionRule, DirectionShot, DirectionView, DirectionProposal, DirectionVersion, DirectionChange, DirectionEdit} from '../../shared/direction.ts'
import {applyEdit, describeEdit, directionNotes, inScope, namesIn, written} from './edits.ts'
import {musicShots, putMusicShot, musicContext} from './music.ts'
import {filmShots, putFilmShot, filmContext} from './film.ts'
import {directionPrompt} from './prompt.ts'
export type DirectionTarget = {
    id: string
    dir: string
    kind: 'music' | 'film'
}
type Data = Project | FilmProject
/**
 * What differs between a music video and a film for the direction (#840): its shots and how one is put back, the groups they are
 * planned in (beats or scenes), the scopes it takes, and what a preview is told about the groups.
 */
type Shape = {
    film: boolean
    /** what bun run direction is told for this kind */
    flag: string
    shots: (t: DirectionTarget, d: Data) => DirectionShot[]
    context: (d: Data) => unknown
    put: (d: Data, id: string, s: Record<string, unknown>) => void
    /** the groups as the project has them - undefined when it has none yet */
    raw: (d: Data) => {id: string}[] | undefined
    /** a group as the page lists it */
    label: (group: {id: string}) => string
    /** the groups a rule for this character is about: a film's every scene, a music video's beats with the character in them */
    groupsWith: (d: Data, character: string) => string[]
    /** a scope this kind does not take, and why */
    wrongScope: (kind: DirectionRule['scope']['kind']) => string | undefined
    /** what a preview is told about the groups of the shots it rewrites */
    localContext: (d: Data, groups: Set<string>, ids: Set<string>) => object
}
const SHAPES: Record<DirectionTarget['kind'], Shape> = {
    film: {
        film: true,
        flag: ' --film',
        shots: (_, d) => filmShots(d as FilmProject),
        context: d => filmContext(d as FilmProject),
        put: (d, id, s) => putFilmShot(d as FilmProject, id, s),
        raw: d => (d as FilmProject).screenplay?.scenes,
        label: g => (g as {location?: string}).location ?? g.id,
        groupsWith: d => ((d as FilmProject).screenplay?.scenes ?? []).map(g => g.id),
        wrongScope: kind => (kind === 'time' || kind === 'beat' ? 'film uses scene scopes, not beat/time' : undefined),
        localContext: (d, groups, ids) => {
            const f = d as FilmProject
            return {
                scenes: f.screenplay?.scenes.filter(g => groups.has(g.id)),
                coverage: f.coverage?.filter(g => groups.has(g.sceneId)).map(({shots, ...g}) => g),
                cast: f.cast?.characters.filter(c => ids.has(c.id)),
                look: f.lookBrief,
            }
        },
    },
    music: {
        film: false,
        flag: '',
        shots: (t, d) => musicShots(d as Project, renderConfig(t)),
        context: d => musicContext(d as Project),
        put: (d, id, s) => putMusicShot(d as Project, id, s),
        raw: d => (d as Project).beats,
        label: g => (g as {id: string; summary: string}).summary,
        groupsWith: (d, character) => ((d as Project).beats ?? []).filter(b => b.characterIds.includes(character)).map(b => b.id),
        wrongScope: kind => (kind === 'scene' ? 'music uses beat scope' : undefined),
        localContext: (d, groups, ids) => {
            const m = d as Project
            return {
                beats: m.beats?.filter(g => groups.has(g.id)),
                blocking: Object.fromEntries(Object.entries(m.blocking ?? {}).filter(([id]) => groups.has(id))),
                cast: m.cast?.characters.filter(c => ids.has(c.id)),
                look: m.lookBrief,
            }
        },
    },
}
const shapeOf = (t: DirectionTarget) => SHAPES[t.kind]
const checkScope = (t: DirectionTarget, kind: DirectionRule['scope']['kind']) => {
    const wrong = shapeOf(t).wrongScope(kind)
    if (wrong) throw Error(wrong)
}
type State = {
    schema: 1
    rules: DirectionRule[]
    edits?: DirectionEdit[]
    proposal?: DirectionProposal
    versions: DirectionVersion[]
    activeVersion?: string
    appliedRules?: string
    appliedRuleHashes?: string[]
    restored?: boolean
    /** per beat or scene, the rules (ruleKey) its shots were last planned with as notes (#960) - written by a plan run */
    plannedWith?: Record<string, string[]>
}
const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex')
// the rules a preview rewrites the shots for and a take accepts - a rule for the planner only (planned, #765) is planned with
// when its beats are planned again and needs no review
const reviewed = (s: State) => s.rules.filter(r => !r.planned)
/** A rule in its present words and scope: what a plan run records it planned a beat with (#960) - another wording is another rule. */
const ruleKey = (r: DirectionRule) => hash({text: r.text.trim(), scope: r.scope, characterId: r.characterId ?? null})
const file = (t: DirectionTarget) => join(t.dir, 'direction.json')
const source = (t: DirectionTarget): Data => JSON.parse(readFileSync(join(t.dir, 'project.json'), 'utf8'))
const shots = (t: DirectionTarget, d: Data) => shapeOf(t).shots(t, d)
const context = (t: DirectionTarget, d: Data) => shapeOf(t).context(d)
const renderConfig = (t: DirectionTarget) => (existsSync(join(t.dir, 'config.json')) ? JSON.parse(readFileSync(join(t.dir, 'config.json'), 'utf8')) : {})
const fingerprint = (t: DirectionTarget, d: Data) => {
    const config = renderConfig(t)
    return hash({
        plan: context(t, d),
        config: {fightClips: config.fightClips ?? false, continuity: config.continuity ?? 'never', contextFrames: config.contextFrames ?? 0},
    })
}
const put = (t: DirectionTarget, d: Data, id: string, s: Record<string, unknown>) => shapeOf(t).put(d, id, s)
function state(t: DirectionTarget): State {
    if (!existsSync(file(t))) return {schema: 1, rules: [], versions: []}
    const s = JSON.parse(readFileSync(file(t), 'utf8')) as State
    if (s.schema !== 1 || !Array.isArray(s.rules) || !Array.isArray(s.versions)) throw Error('invalid direction.json')
    s.rules.forEach(validateRule)
    if (s.edits !== undefined && !Array.isArray(s.edits)) throw Error('invalid direction edits')
    ;(s.edits ?? []).forEach(validateEdit)
    for (const p of [...s.versions, ...(s.proposal ? [s.proposal] : [])]) {
        if (
            !p ||
            typeof p.id !== 'string' ||
            typeof p.sourceFingerprint !== 'string' ||
            typeof p.rulesFingerprint !== 'string' ||
            (p.shotId !== undefined && typeof p.shotId !== 'string') ||
            !Array.isArray(p.changes) ||
            !Array.isArray(p.conflicts) ||
            p.conflicts.some(c => typeof c !== 'string')
        )
            throw Error('invalid saved direction proposal/version')
        const ids = new Set<string>()
        for (const c of p.changes) {
            if (!c || typeof c.shotId !== 'string' || ids.has(c.shotId) || !c.before || !c.after) throw Error('invalid saved direction changes')
            ids.add(c.shotId)
        }
        if (p === s.proposal && p.shotId !== undefined && p.changes.some(c => c.shotId !== p.shotId)) throw Error('invalid saved shot proposal scope')
    }
    if (s.activeVersion !== undefined && !s.versions.some(v => v.id === s.activeVersion)) throw Error('invalid active direction version')
    return s
}
const save = (t: DirectionTarget, s: State) => writeJsonFile(file(t), s)
const active = new Set<string>()
async function locked<T>(t: DirectionTarget, fn: () => T | Promise<T>): Promise<T> {
    if (active.has(t.dir) || lockHolder(t.dir)) throw busy('project is being worked on by another run')
    active.add(t.dir)
    try {
        return await withProjectLock(t.dir, `direction ${t.id}`, fn)
    } finally {
        active.delete(t.dir)
    }
}
function validateRule(r: DirectionRule) {
    if (!r || typeof r.id !== 'string' || !r.id.trim() || typeof r.text !== 'string' || !r.text.trim() || !r.scope)
        throw Error('rule requires id, verbatim text and scope')
    const s = r.scope
    if (!['global', 'character', 'beat', 'scene', 'shot', 'time'].includes(s.kind)) throw Error('invalid direction scope')
    if (s.kind === 'time') {
        if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.end <= s.start) throw Error('invalid time range')
    } else if (s.kind !== 'global' && (typeof s.id !== 'string' || !s.id)) throw Error('scope requires id')
    if (r.characterId !== undefined && (typeof r.characterId !== 'string' || !r.characterId)) throw Error('invalid characterId')
    if (r.binding !== undefined && typeof r.binding !== 'string') throw Error('invalid binding')
    if (r.planned !== undefined && typeof r.planned !== 'boolean') throw Error('invalid planned')
    const p = r.presence
    if (p !== undefined && (!p || typeof p.in !== 'boolean' || !Array.isArray(p.characters) || p.characters.some(c => typeof c !== 'string' || !c)))
        throw Error('invalid presence')
}
function validateEdit(e: DirectionEdit) {
    if (!e || typeof e.id !== 'string' || !e.id.trim()) throw Error('edit requires id')
    validateRule({id: e.id, text: 'edit', scope: e.scope})
    if ([e.remove, e.add, e.size, e.camera, e.type, e.brief].filter(v => v !== undefined).length !== 1)
        throw Error('an edit removes a character, adds one, or sets the size, the camera, the shot type or what happens')
    if (e.brief !== undefined && (typeof e.brief !== 'string' || !e.brief.trim() || e.brief.length > 2000 || e.brief.includes('\0')))
        throw Error('invalid brief: up to 2000 characters')
    // one shot's words are not another's
    if (e.brief !== undefined && e.scope.kind !== 'shot') throw Error('what happens is written for one shot (scope shot:ID)')
    if (e.camera !== undefined && (typeof e.camera !== 'string' || !e.camera.trim() || e.camera.length > 300 || /[\n\r\0]/.test(e.camera)))
        throw Error('invalid camera: one line')
    if (e.type !== undefined && !['singing', 'playing', 'insert'].includes(e.type)) throw Error('invalid shot type: singing, playing or insert')
    if (e.remove !== undefined && (typeof e.remove !== 'string' || !e.remove)) throw Error('invalid character to remove')
    if (e.add !== undefined && (typeof e.add !== 'string' || !e.add)) throw Error('invalid character to add')
    // into one shot only: a beat or clips get people with --with (the beat planned again), which stages them with everyone
    if (e.add !== undefined && e.scope.kind !== 'shot') throw Error('a character is added to one shot (scope shot:ID); for beats or clips use --with')
    if (e.size !== undefined && !['wide', 'medium', 'close', 'extreme'].includes(e.size)) throw Error('invalid size: wide, medium, close or extreme')
    if (e.binding !== undefined && typeof e.binding !== 'string') throw Error('invalid binding')
}
const nameIn = (d: Data) => (id: string) => d.cast?.characters.find(c => c.id === id)?.name ?? id
const groupIds = (t: DirectionTarget, d: Data) => (shapeOf(t).raw(d) ?? []).map(g => g.id)
/**
 * The beats or scenes a rule is a note of for the planner, with the note's words (#765, #767): a rule on a stretch of time, or a
 * reviewed one on a shot, is none - it stays with the preview, which rewrites the shots that are there. A planned one on a shot of
 * a music video is a note of its beat for that shot, which the planner numbers the same.
 */
function plannerNotes(t: DirectionTarget, d: Data, r: DirectionRule): {groups: string[]; note: string} {
    const nameOf = nameIn(d)
    const text = r.text.trim()
    const about = r.characterId ? `for ${nameOf(r.characterId)}: ${text}` : text
    const sc = r.scope
    const shot = sc.kind === 'shot' && r.planned && t.kind === 'music' ? /^(.+):shot([1-9]\d*)$/.exec(sc.id) : null
    if (shot) return {groups: [shot[1]!], note: `shot ${shot[2]}: ${about}`}
    if (sc.kind === 'beat' || sc.kind === 'scene') return {groups: [sc.id], note: about}
    if (sc.kind === 'global') return {groups: groupIds(t, d), note: about}
    if (sc.kind === 'character') return {groups: shapeOf(t).groupsWith(d, sc.id), note: `for ${nameOf(sc.id)}: ${text}`}
    return {groups: [], note: about}
}
/**
 * A rule the shots it selects were all planned with, in its present words (#960): the planner wrote them with it as a note, so
 * there is nothing for a preview to rewrite. A beat planned again without it (the rule was off then) no longer counts.
 */
function inPlan(t: DirectionTarget, d: Data, s: State, r: DirectionRule): boolean {
    if (!s.plannedWith) return false
    const key = ruleKey(r)
    const selected = shots(t, d).filter(sh => matches(r, sh))
    return selected.length > 0 && selected.every(sh => s.plannedWith![sh.groupId]?.includes(key) === true)
}
/** The rules a preview has to write and a take to accept: the reviewed ones the shots were not planned with (#960). */
const openRules = (t: DirectionTarget, d: Data, s: State) => reviewed(s).filter(r => !inPlan(t, d, s, r))
const forShot = (rule: DirectionRule, id: string) => rule.scope.kind === 'shot' && rule.scope.id === id
/** A shot edit is bound to the shot it was chosen for: after a new plan it waits for an explicit rebind, like a rule. */
const editBinding = (t: DirectionTarget, d: Data, e: DirectionEdit) =>
    e.scope.kind === 'shot' ? binding(t, d, {id: e.id, text: 'edit', scope: e.scope}) : undefined
type EditIssue = DirectionView['editIssues'][number]
/** The edits on a copy of the plan - in their order, after the accepted version. `issues` collects what they could not do. */
function withEdits(t: DirectionTarget, source: Data, copy: Data, s: State, issues: EditIssue[] = []) {
    const edits = s.edits ?? []
    if (!edits.length) return copy
    const nameOf = nameIn(source)
    const bound = edits.filter(e => {
        if (e.binding === undefined || e.binding === editBinding(t, source, e)) return true
        issues.push({editId: e.id, stale: true, message: 'Made for the shot before it was planned again - it no longer applies.'})
        return false
    })
    for (const shot of shots(t, copy)) {
        let data = shot.data,
            changed = false
        const named: DirectionEdit[] = [],
            added: DirectionEdit[] = []
        for (const e of bound.filter(e => inScope(e, shot))) {
            const result = applyEdit(data, e, nameOf, shapeOf(t).film)
            if (result.issue) issues.push({editId: e.id, shotId: shot.id, message: result.issue})
            if (result.mentions) named.push(e)
            if (result.unwritten) added.push(e)
            if (result.data) {
                data = result.data
                changed = true
            }
        }
        // asked once all of them are out: words that named somebody only in the part of another one taken out are gone with it
        for (const e of named.filter(e => !((data.characters ?? []) as string[]).includes(e.remove!) && namesIn(data, nameOf(e.remove!))))
            issues.push({
                editId: e.id,
                shotId: shot.id,
                mentions: true,
                message: `The shot's text still names ${nameOf(e.remove!)} - a preview rewrites it.`,
            })
        // brought in, and not taken out again by a later edit: until they have a place in the shot, a preview writes it
        const people = data.people as Record<string, Record<string, unknown>> | undefined
        for (const e of added.filter(e => ((data.characters ?? []) as string[]).includes(e.add!) && (!people || !written(people[e.add!]))))
            issues.push({
                editId: e.id,
                shotId: shot.id,
                mentions: true,
                idle: true,
                message: `${nameOf(e.add!)} is in the shot with nothing to do yet - a preview writes where they are and what they do.`,
            })
        if (changed) put(t, copy, shot.id, data)
    }
    return copy
}
/** The rules the preview gets for the words an edit left: a person taken out of a shot whose texts still name them. */
function editRules(t: DirectionTarget, d: Data, s: State): DirectionRule[] {
    const issues: EditIssue[] = []
    withEdits(t, d, overlay(t, d, {...s, edits: []}), s, issues)
    const nameOf = nameIn(d)
    const joinAnd = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? ''))
    // one rule a shot, however many were taken out of it: the model writes the shot once, without all of them
    const out = new Map<string, string[]>(),
        into = new Map<string, string[]>()
    for (const i of issues.filter(i => i.mentions && i.shotId)) {
        const e = (s.edits ?? []).find(e => e.id === i.editId)!
        const map = e.add ? into : out
        const name = nameOf(e.add ?? e.remove!)
        const names = map.get(i.shotId!) ?? []
        if (!names.includes(name)) map.set(i.shotId!, [...names, name])
    }
    const without = [...out].map(([shotId, names]): DirectionRule => {
        const who = joinAnd(names)
        const them = names.length > 1 ? 'them' : who
        return {
            id: `edit:${shotId}`,
            text: `${who} ${names.length > 1 ? 'are' : 'is'} no longer in this shot: write it without ${them} - nobody in it is ${names.length > 1 ? 'one of them' : who}, looks at, speaks to or touches ${them}.`,
            scope: {kind: 'shot', id: shotId},
        }
    })
    // brought in by the director (#792): already among the shot's characters, with an empty entry in people - the words are the model's
    const within = [...into].map(([shotId, names]): DirectionRule => {
        const who = joinAnd(names)
        const many = names.length > 1
        const them = many ? 'them' : who
        return {
            id: `edit-add:${shotId}`,
            text: `${who} ${many ? 'are' : 'is'} now in this shot: write ${them} into it, at the place of this shot - in people, where ${many ? 'each one is' : 'they are'} at the start (state), where in the frame (frame) and how ${many ? 'each one moves' : 'they move'} (motion), and in the action. ${many ? 'They do' : `${who} does`} not sing; keep what the others do as far as it goes.`,
            scope: {kind: 'shot', id: shotId},
        }
    })
    return [...without, ...within]
}
/** The edits as notes for the planner, per beat or scene (lib/shot-planner.ts, the film's coverage): what a new plan keeps to. */
export function directionPlanNotes(t: DirectionTarget, d: Data): Record<string, string[]> {
    if (!existsSync(file(t))) return {}
    const s = state(t)
    const notes = directionNotes(s.edits ?? [], groupIds(t, d), nameIn(d))
    // the director's own words too, for the beats or scenes they are about: a plan made again keeps to them from the start
    // (#765) - a rule on a stretch of time, or a reviewed one on a shot, stays with the preview, which rewrites the shots that are
    // there; a planned one on a shot of a music video (#767) is a note of its beat for that shot, which the planner numbers the same
    for (const r of s.rules) {
        const {groups, note} = plannerNotes(t, d, r)
        for (const group of groups) (notes[group] ??= []).push(note)
    }
    return notes
}
/** Per beat or scene, the rules directionPlanNotes makes notes of - taken with the notes, before the plan run plans (#960). */
export function directionPlanRules(t: DirectionTarget, d: Data): Record<string, string[]> {
    if (!existsSync(file(t))) return {}
    const rules: Record<string, string[]> = {}
    for (const r of state(t).rules) for (const group of plannerNotes(t, d, r).groups) (rules[group] ??= []).push(ruleKey(r))
    return rules
}
/**
 * For a plan run (#960): the beats or scenes it planned, each with the rules it was given as notes (directionPlanRules before
 * it planned). A rule whose shots were all planned with it counts as taken - no preview, no warning. The run holds the
 * project's lock, so this writes direction.json directly.
 */
export function recordPlannedDirection(t: DirectionTarget, planned: string[], rules: Record<string, string[]>) {
    if (!planned.length || !existsSync(file(t))) return
    const s = state(t)
    s.plannedWith ??= {}
    for (const group of planned) s.plannedWith[group] = rules[group] ?? []
    // a proposal was made for the shots before
    delete s.proposal
    save(t, s)
}
export {describeEdit}
function matches(r: DirectionRule, s: DirectionShot) {
    if (r.characterId && !s.characters.includes(r.characterId)) return false
    const sc = r.scope
    switch (sc.kind) {
        case 'global':
            return true
        case 'character':
            return s.characters.includes(sc.id)
        case 'shot':
            return s.id === sc.id
        case 'beat':
        case 'scene':
            return s.groupId === sc.id
        case 'time':
            return s.start !== undefined && s.end !== undefined && s.start < sc.end && s.end > sc.start
    }
}
function binding(t: DirectionTarget, d: Data, r: DirectionRule): string | undefined {
    if (!['shot', 'scene', 'beat'].includes(r.scope.kind)) return undefined
    const selected = shots(t, d).filter(s => matches(r, s))
    if (!selected.length) return 'missing'
    const groupIds = new Set(selected.map(s => s.groupId))
    // the groups as the project has them: the binding is a hash of them, the same as before the shapes (#840)
    const groups = shapeOf(t)
        .raw(d)
        ?.filter(g => groupIds.has(g.id))
    return hash({groups, shots: selected})
}
function unresolved(t: DirectionTarget, d: Data, s: State) {
    // a rule saved for a beat or scene without shots yet ('missing') holds for the shots it is planned with (#765). The shots as the
    // direct edits leave them: a rule for someone brought into a shot (#792) selects it
    const edited = shots(t, withEdits(t, d, structuredClone(d), s))
    return openRules(t, d, s).flatMap(r =>
        r.binding !== undefined && r.binding !== 'missing' && r.binding !== binding(t, d, r)
            ? [{ruleId: r.id, stale: true, message: 'Its shots were planned again: rebind it to the shots as they are now, or remove it.'}]
            : !edited.some(sh => matches(r, sh))
              ? [{ruleId: r.id, message: 'It selects no shot of the plan as it is now: rebind or remove it.'}]
              : [],
    )
}
const scopeName = (r: DirectionRule) =>
    r.scope.kind === 'global' ? 'whole project' : r.scope.kind === 'time' ? `${r.scope.start}-${r.scope.end} s` : `${r.scope.kind} ${r.scope.id}`
const shortText = (text: string) => {
    const flat = text.trim().replace(/\s+/g, ' ')
    return flat.length > 70 ? `${flat.slice(0, 69)}…` : flat
}
/** The unresolved rules one per line, by scope and the start of their words, with what is wrong (#782). */
function unresolvedLines(t: DirectionTarget, d: Data, s: State, found = unresolved(t, d, s)): string[] {
    return found.map(u => {
        const r = s.rules.find(r => r.id === u.ruleId)!
        return `${scopeName(r)} "${shortText(r.text)}": ${u.message}`
    })
}
/** The rules not taken yet, and whether the plan waits for them - the open rules read once (#1159). */
function acceptedRuleHashes(t: DirectionTarget, d: Data, s: State, rules: DirectionRule[]) {
    if (!applied(t, d, s)) return new Set<string>()
    const saved = new Set(s.appliedRuleHashes)
    return new Set(s.appliedRules === hash(rules) ? rules.map(hash) : rules.map(hash).filter(rule => saved.has(rule)))
}
function pendingRules(t: DirectionTarget, d: Data, s: State) {
    const rules = openRules(t, d, s)
    const accepted = acceptedRuleHashes(t, d, s, rules)
    const open = rules.filter(rule => !accepted.has(hash(rule)))
    return {open, pending: open.length > 0}
}
/**
 * Whether the direction waits for a review before a run can build the clips (#782), read-only: the rules that have to be rebound
 * or removed first, one per line, and whether rules are not taken yet. Undefined when the project has no direction.
 */
export function directionReview(t: DirectionTarget): {pending: boolean; unresolved: string[]} | undefined {
    if (!existsSync(file(t)) || !existsSync(join(t.dir, 'project.json'))) return undefined
    const d = source(t),
        s = state(t)
    const {pending} = pendingRules(t, d, s)
    return {pending, unresolved: unresolvedLines(t, d, s)}
}
function applied(t: DirectionTarget, d: Data, s: State) {
    const v = s.versions.find(v => v.id === s.activeVersion)
    return v?.sourceFingerprint === fingerprint(t, d) ? v : undefined
}
function overlay(t: DirectionTarget, d: Data, s: State, issues?: EditIssue[]) {
    const copy = structuredClone(d)
    const changes = applied(t, d, s)?.changes ?? []
    if (!changes.length) return withEdits(t, d, copy, s, issues)
    const original = new Map(shots(t, d).map(shot => [shot.id, shot]))
    for (const c of changes) {
        const before = original.get(c.shotId)
        if (!before) throw Error('invalid saved direction shot')
        put(t, copy, c.shotId, validateAfter(t.kind, before.data, c.after, broughtInto(s, c.shotId)))
    }
    return withEdits(t, d, copy, s, issues)
}
export function readDirection(t: DirectionTarget): DirectionView {
    // a project whose run has not written project.json yet has no shots to direct: what is saved, nothing planned (#1424)
    if (!existsSync(join(t.dir, 'project.json'))) {
        const s = state(t)
        return {
            rules: s.rules,
            edits: s.edits ?? [],
            editIssues: [],
            shots: [],
            characters: [],
            groups: [],
            unresolved: [],
            inPlan: [],
            proposal: s.proposal,
            versions: s.versions,
            pending: false,
            restored: !!s.restored,
        }
    }
    const d = source(t),
        s = state(t)
    const cast = d.cast
    const accepted = applied(t, d, s)
    const editIssues: EditIssue[] = []
    const planned = overlay(t, d, s, editIssues)
    return {
        rules: s.rules,
        edits: s.edits ?? [],
        editIssues,
        shots: shots(t, planned),
        characters: cast?.characters.map(c => ({id: c.id, name: c.name, ...('propStem' in c && c.propStem ? {propStem: c.propStem} : {})})) ?? [],
        groups: (shapeOf(t).raw(d) ?? []).map(g => ({id: g.id, label: shapeOf(t).label(g)})),
        ...(t.kind === 'music' ? {rests: readRests(t.dir)} : {}),
        unresolved: unresolved(t, d, s),
        inPlan: reviewed(s)
            .filter(r => inPlan(t, d, s, r))
            .map(r => r.id),
        proposal: s.proposal,
        versions: s.versions,
        activeVersion: accepted?.id,
        pending: pendingRules(t, d, s).pending,
        restored: !!s.restored,
        proposalStale: !!s.proposal && (s.proposal.sourceFingerprint !== fingerprint(t, d) || s.proposal.rulesFingerprint !== hash(openRules(t, d, s))),
    }
}
/** Saves the edits (the whole list): a shot edit is bound to its current shot unless it keeps the binding it has. */
export async function setDirectionEdits(
    t: DirectionTarget,
    input: {
        edits: DirectionEdit[]
        /** The edits as the sender read them (JSON): refused when they are not the saved ones any more (#990). */
        basedOn?: string
    },
) {
    return locked(t, () => {
        if (!input || !Array.isArray(input.edits)) throw Error('expected {edits: [...]}')
        if (input.basedOn !== undefined && input.basedOn !== JSON.stringify(state(t).edits ?? []))
            throw Error('The edits were changed elsewhere (another tab?) since this page read them - reload the page, so that nothing saved there is replaced')
        const d = source(t),
            s = state(t)
        // a person brought in whose place in the shot was taken is in the accepted plan now: undoing the edit cannot take them
        // out of it - a Take out (a remove edit) does
        // - only where the plan itself does not have them: a shot planned again with them in it, or an edit made for a shot planned
        // again since (it no longer applies), goes without a word
        const taken = applied(t, d, s)?.changes ?? []
        for (const gone of (s.edits ?? []).filter(e => e.add && !input.edits?.some(n => n.id === e.id))) {
            const shotId = (gone.scope as {id: string}).id
            const after = taken.find(c => c.shotId === shotId)?.after
            const planned = ((shots(t, d).find(sh => sh.id === shotId)?.data.characters ?? []) as string[]).includes(gone.add!)
            const stale = gone.binding !== undefined && gone.binding !== editBinding(t, d, gone)
            if (!planned && !stale && ((after?.characters ?? []) as string[]).includes(gone.add!))
                throw Error(
                    `${nameIn(d)(gone.add!)} is in the taken plan of ${shotId}: take them out with Take out (--without), or restore an earlier plan version`,
                )
        }
        const ids = new Set<string>()
        s.edits = input.edits.map(e => {
            validateEdit(e)
            if (ids.has(e.id)) throw Error('duplicate edit id')
            ids.add(e.id)
            checkScope(t, e.scope.kind)
            if (e.remove && !d.cast?.characters.some(c => c.id === e.remove)) throw Error(`no character ${e.remove}`)
            if (e.add && !d.cast?.characters.some(c => c.id === e.add)) throw Error(`no character ${e.add} in the cast`)
            const bound = editBinding(t, d, e)
            if (bound === 'missing') throw Error(`no shot ${(e.scope as {id: string}).id}`)
            // the people of the cast written as the plan writes them, so that the prompt names their pictures
            const words = e.brief !== undefined ? {brief: briefTokens(e.brief.trim(), d.cast?.characters.map(c => c.name) ?? [])} : {}
            return {...e, ...words, ...(bound !== undefined ? {binding: e.binding ?? bound} : {})}
        })
        // a proposal was made from the shots as they were
        delete s.proposal
        save(t, s)
        return readDirection(t)
    })
}
/**
 * People taken out of one shot or brought into it (#790, #792, #830) - one save of the edits, and the director's words for what they do
 * there as an instruction on the shot. A person brought back whom an edit of this shot had taken out loses that edit instead. Says
 * whether the shot's words have to be written by a proposal (the words given, or the shot's text still names who left or gives who
 * came nothing to do) - else the prompts are only built again. `bun run direction --scope=shot:ID --with=… | --without=… [--add=…]`
 * and the Direction page both do it here.
 */
export async function shotPeople(
    t: DirectionTarget,
    input: {shotId: string; add?: string[]; remove?: string[]; words?: string},
): Promise<{view: DirectionView; propose: boolean; back: string[]}> {
    const add = input.add ?? [],
        remove = input.remove ?? []
    if (!add.length && !remove.length) throw Error('people to bring in (--with) or to take out (--without)')
    let edits = readDirection(t).edits
    const outHere = (e: DirectionEdit) => !!e.remove && add.includes(e.remove) && e.scope.kind === 'shot' && e.scope.id === input.shotId
    const back = edits.filter(outHere).map(e => e.remove!)
    edits = [
        ...edits.filter(e => !outHere(e)),
        ...add.filter(id => !back.includes(id)).map(id => ({id: randomUUID(), scope: {kind: 'shot' as const, id: input.shotId}, add: id})),
        ...remove.map(id => ({id: randomUUID(), scope: {kind: 'shot' as const, id: input.shotId}, remove: id})),
    ]
    let view = await setDirectionEdits(t, {edits})
    const words = input.words?.trim()
    if (words && add.length)
        view = await setDirectionRules(t, {
            rules: [
                ...view.rules,
                {id: randomUUID(), text: words, scope: {kind: 'shot', id: input.shotId}, ...(add.length === 1 ? {characterId: add[0]} : {})},
            ],
        })
    const propose = (!!words && add.length > 0) || view.editIssues.some(i => i.shotId === input.shotId && i.mentions)
    return {view, propose, back}
}
export async function setDirectionRules(
    t: DirectionTarget,
    input: {
        rules: DirectionRule[]
        /** The rules as the sender read them (JSON): refused when they are not the saved ones any more (#990). */
        basedOn?: string
    },
) {
    return locked(t, () => {
        if (!input || !Array.isArray(input.rules)) throw Error('expected {rules: [...]}')
        if (input.basedOn !== undefined && input.basedOn !== JSON.stringify(state(t).rules))
            throw Error('The rules were changed elsewhere (another tab?) since this page read them - reload the page, so that nothing saved there is replaced')
        const d = source(t),
            s = state(t)
        const ids = new Set<string>()
        const previous = openRules(t, d, s)
        s.appliedRuleHashes = [...acceptedRuleHashes(t, d, s, previous)]
        s.rules = input.rules.map(r => {
            validateRule(r)
            if (ids.has(r.id)) throw Error('duplicate rule id')
            ids.add(r.id)
            checkScope(t, r.scope.kind)
            return {...r, ...(binding(t, d, r) !== undefined ? {binding: r.binding ?? binding(t, d, r)} : {})}
        })
        if (!openRules(t, d, s).length && applied(t, d, s)) s.appliedRules = hash(openRules(t, d, s))
        delete s.proposal
        save(t, s)
        return readDirection(t)
    })
}
const editable = new Set(['action', 'framing', 'camera', 'view', 'hold', 'size', 'rest', 'people', 'characters', 'hands'])
/** Whoever the director brought into a shot (#792): a proposal may have them although the plan before it did not. */
const broughtInto = (s: State, shotId: string) => (s.edits ?? []).filter(e => e.add && e.scope.kind === 'shot' && e.scope.id === shotId).map(e => e.add!)
/** A shot is listed to the model with its id, group and times around it; whatever of that it hands back is not part of the shot (the shot is its data). */
const wrapperKeys = ['id', 'groupId', 'start', 'end', 'ruleIds', 'data']
function unwrapShot(before: Record<string, unknown>, after: unknown) {
    if (!after || typeof after !== 'object' || Array.isArray(after)) return after
    const a = after as Record<string, unknown>
    const inner = a.data
    if (!('data' in before) && inner && typeof inner === 'object' && !Array.isArray(inner)) return inner
    return Object.fromEntries(Object.entries(a).filter(([k]) => !wrapperKeys.includes(k) || k in before))
}
function validateAfter(kind: DirectionTarget['kind'], before: Record<string, unknown>, after: unknown, brought: string[] = []) {
    if (!after || typeof after !== 'object' || Array.isArray(after)) throw Error('invalid shot object')
    const a = after as Record<string, unknown>
    for (const key of new Set([...Object.keys(before), ...Object.keys(a)])) {
        if (!editable.has(key) && hash(before[key] ?? null) !== hash(a[key] ?? null)) throw Error(`protected shot field: ${key}`)
        if (
            editable.has(key) &&
            !['people', 'characters'].includes(key) &&
            a[key] !== undefined &&
            (key === 'hold' ? typeof a[key] !== 'boolean' : typeof a[key] !== 'string' || !(a[key] as string).trim())
        )
            throw Error(`invalid editable field ${key}`)
    }
    if (typeof a.action !== 'string' || !a.action.trim()) throw Error('missing shot action')
    if (a.size !== undefined && !['wide', 'medium', 'close', 'extreme'].includes(a.size as string)) throw Error('invalid size')
    const original = [...new Set([...((before.characters ?? []) as string[]), ...brought])],
        visible = (a.characters ?? []) as string[]
    if (!Array.isArray(visible) || visible.some(id => typeof id !== 'string' || !original.includes(id)) || new Set(visible).size !== visible.length)
        throw Error('protected cast identities')
    if (Array.isArray(before.lines) && before.lines.length && hash(before.characters ?? []) !== hash(visible.filter(id => !brought.includes(id))))
        throw Error('protected speaking characters')
    if (a.hands !== undefined && (typeof a.hands !== 'string' || !visible.includes(a.hands))) throw Error('hands must name visible player')
    const bp = {
            ...Object.fromEntries(brought.map(id => [id, {}])),
            ...((before.people ?? {}) as Record<string, Record<string, unknown>>),
        } as Record<string, Record<string, unknown>>,
        ap = (a.people ?? {}) as Record<string, Record<string, unknown>>
    if (
        !ap ||
        typeof ap !== 'object' ||
        Array.isArray(ap) ||
        Object.keys(ap).some(id => !bp[id] || !visible.includes(id)) ||
        Object.entries(bp).some(([id, p]) => (p.singing === true || p.playing === true) && !ap[id])
    )
        throw Error('protected people identities')
    let updatedPeople: typeof ap | undefined
    for (const [id, person] of Object.entries(ap)) {
        if (!person || typeof person !== 'object' || Array.isArray(person)) throw Error('invalid person')
        const previous = bp[id]!
        for (const key of new Set([...Object.keys(previous), ...Object.keys(person)])) {
            if (kind === 'music' && key === 'faceHidden') {
                if (person.faceHidden === undefined && typeof previous.faceHidden === 'boolean') {
                    updatedPeople ??= {...ap}
                    updatedPeople[id] = {...person, faceHidden: previous.faceHidden}
                } else if (person.faceHidden !== undefined && typeof person.faceHidden !== 'boolean') {
                    throw Error('invalid faceHidden: expected boolean')
                }
                continue
            }
            // Creative movement/pose fields may change; performance flags and all other structured facts stay.
            // a flag that is false says what a missing one says: "singing": false written for someone brought in is no change (#795)
            const fact = (value: unknown) => (value === false ? null : (value ?? null))
            if (!['frame', 'motion', 'state', 'facing', 'plays'].includes(key) && hash(fact(previous[key])) !== hash(fact(person[key])))
                throw Error(`protected person field ${key}`)
            if (
                ['frame', 'motion', 'state', 'facing', 'plays'].includes(key) &&
                person[key] !== undefined &&
                (typeof person[key] !== 'string' || !(person[key] as string).trim())
            )
                throw Error('invalid person motion')
            if (key === 'facing' && person[key] !== undefined && !['left', 'right', 'camera', 'away'].includes(person[key] as string))
                throw Error('invalid facing: left, right, camera or away')
        }
    }
    return updatedPeople ? {...a, people: updatedPeople} : a
}
function localContext(t: DirectionTarget, d: Data, selected: DirectionShot[]) {
    return shapeOf(t).localContext(d, new Set(selected.map(s => s.groupId)), new Set(selected.flatMap(s => s.characters)))
}
export type DirectionAsk = (options: AskOptions) => Promise<unknown>
export async function previewDirection(t: DirectionTarget, ask?: DirectionAsk, shotId?: string) {
    return locked(t, async () => {
        const d = source(t),
            s = state(t),
            initialFingerprint = fingerprint(t, d)
        if (!shots(t, d).length) throw Error('plan shots first')
        const open = unresolvedLines(
            t,
            d,
            s,
            unresolved(t, d, s).filter(issue => shotId === undefined || s.rules.some(rule => rule.id === issue.ruleId && forShot(rule, shotId))),
        )
        if (open.length)
            throw Error(
                `unresolved rules need explicit rebinding (--edit=ID --text=TEXT --scope=SCOPE, or --remove=ID; on the Direction page: Review current binding or Remove):\n${open.map(line => `  - ${line}`).join('\n')}`,
            )
        const current = shots(t, overlay(t, d, s))
        // the rules, and for a person an edit took out of a shot whose words still name them, a rule to write it without them
        const rules = [...openRules(t, d, s), ...editRules(t, d, s)].filter(rule => shotId === undefined || forShot(rule, shotId))
        const names = d.cast?.characters.map(c => c.name) ?? []
        const actionText = (action: unknown) => (typeof action === 'string' ? briefTokens(action.trim().replace(/\s+/gu, ' '), names) : '')
        const selected = current.flatMap(shot => {
            if (shotId !== undefined && shot.id !== shotId) return []
            const applicable = rules.filter(rule => matches(rule, shot))
            if (!applicable.length) return []
            const brief = applicable.map(rewriteBrief).find(Boolean)
            return [{...shot, ruleIds: applicable.map(rule => rule.id), ...(brief ? {rewriteBrief: briefTokens(brief, names)} : {})}]
        })
        if (!selected.length && reviewed(s).length && !openRules(t, d, s).length && !editRules(t, d, s).length)
            throw Error('nothing to preview: the shots were planned with every instruction - they are in the plan already')
        if (!selected.length) throw Error('no selected shots; restore a version to undo edits')
        // The model starts from the draft. The saved shot still supplies the preview's before fields and protected-field checks.
        const modelShots = selected.map(shot =>
            shot.rewriteBrief ? {...shot, previousAction: shot.data.action, data: {...shot.data, action: shot.rewriteBrief}} : shot,
        )
        const hasRewrite = selected.some(shot => shot.rewriteBrief)
        const run = ask ?? (await import('../llm.ts')).askJson
        let failure = ''
        let proposal: DirectionProposal | undefined
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const raw = await run(
                    directionPrompt({
                        kind: t.kind,
                        rules,
                        selected: modelShots,
                        context: localContext(t, d, selected),
                        neighbors: current.filter(
                            (sh, i) => selected.some(s => s.id === current[i - 1]?.id || s.id === current[i + 1]?.id) && !selected.some(s => s.id === sh.id),
                        ),
                        previousError: failure,
                    }),
                )
                if (!raw || typeof raw !== 'object') throw Error('invalid model response')
                const r = raw as {
                    changes: unknown[]
                    conflicts: unknown[]
                }
                if (
                    !Array.isArray(r.changes) ||
                    !Array.isArray(r.conflicts) ||
                    r.conflicts.some(c => typeof c !== 'string') ||
                    (!hasRewrite && r.changes.length === 0 && r.conflicts.length === 0) ||
                    r.changes.length > selected.length
                )
                    throw Error('response must contain chosen selected shots and conflicts')
                const conflicts = r.conflicts as string[]
                const seen = new Set<string>()
                const changes: DirectionChange[] = r.changes.map(entry => {
                    const c = entry as {
                        shotId: string
                        after: unknown
                    }
                    const sh = selected.find(sh => sh.id === c?.shotId)
                    if (!sh || seen.has(c.shotId)) throw Error('unknown or duplicate shot')
                    seen.add(c.shotId)
                    let data = unwrapShot(sh.data, c.after)
                    if (sh.rewriteBrief && data && typeof data === 'object' && !Array.isArray(data)) {
                        const action = actionText((data as Record<string, unknown>).action)
                        if (!action || action === actionText(sh.data.action)) data = {...data, action: sh.rewriteBrief}
                    }
                    const after = validateAfter(t.kind, sh.data, data)
                    return {shotId: c.shotId, before: sh.data, after}
                })
                for (const sh of selected) {
                    let change = changes.find(c => c.shotId === sh.id)
                    if (sh.rewriteBrief && !change) {
                        const after = validateAfter(t.kind, sh.data, {...sh.data, action: sh.rewriteBrief})
                        change = {shotId: sh.id, before: sh.data, after}
                        changes.push(change)
                        conflicts.push(`${sh.id}: the model omitted this shot. Review whether the existing staging fits the submitted action.`)
                    }
                    // whoever the director brought into a shot (#792) stays in it, with a place: the model may leave others out, not them
                    const people = (sh.data.people ?? {}) as Record<string, Record<string, unknown>>
                    for (const e of (s.edits ?? []).filter(
                        e => e.add && e.scope.kind === 'shot' && e.scope.id === sh.id && people[e.add] && !written(people[e.add]),
                    )) {
                        const after = change?.after
                        const placed = ((after?.people ?? {}) as Record<string, Record<string, unknown>>)[e.add!]
                        if (!after || !((after.characters ?? []) as string[]).includes(e.add!) || !written(placed))
                            throw Error(
                                `${nameIn(d)(e.add!)} was brought into ${sh.id}: keep them in characters and give them state, frame and motion in people`,
                            )
                    }
                }
                proposal = {
                    id: randomUUID(),
                    ...(shotId !== undefined ? {shotId} : {}),
                    sourceFingerprint: initialFingerprint,
                    rulesFingerprint: hash(openRules(t, d, s)),
                    changes,
                    conflicts,
                }
                break
            } catch (e) {
                failure = e instanceof Error ? e.message : String(e)
            }
        }
        if (!proposal) throw Error(`direction response rejected after 2 attempts: ${failure}`)
        if (fingerprint(t, source(t)) !== initialFingerprint) throw Error('stale plan changed during proposal')
        s.proposal = proposal
        save(t, s)
        return readDirection(t)
    })
}
/**
 * Takes the proposal. A proposal with conflicts is taken only when asked to anyway (despiteConflicts): the model reports both rules
 * that contradict each other and mere notes on continuity ("the cut to shot 4 changes the perspective"), and only the director can
 * tell which one it is - the proposal itself is checked like any other.
 */
export async function takeDirection(
    t: DirectionTarget,
    {despiteConflicts = false, shotId, proposalId}: {despiteConflicts?: boolean; shotId?: string; proposalId?: string} = {},
) {
    return locked(t, () => {
        const d = source(t),
            s = state(t),
            p = s.proposal
        if (!p) throw Error('no proposal')
        if (proposalId !== undefined && p.id !== proposalId) throw Error('The proposal changed. Reload and review it before taking it.')
        if (shotId !== undefined && (p.changes.length !== 1 || p.changes[0]?.shotId !== shotId))
            throw Error('This proposal can change more than one shot. Review it on the Direction page.')
        if (p.sourceFingerprint !== fingerprint(t, d) || p.rulesFingerprint !== hash(openRules(t, d, s))) throw Error('stale proposal')
        if (p.conflicts.length && !despiteConflicts)
            throw Error('the proposal reports conflicts: resolve them and preview again, or take it anyway (--despite-conflicts)')
        const all = shots(t, d)
        for (const c of p.changes) {
            const before = all.find(sh => sh.id === c.shotId)
            if (!before) throw Error('unknown shot')
            c.after = validateAfter(t.kind, before.data, c.after, broughtInto(s, c.shotId))
        }
        // Keep a baseline and complete overlays so removing a rule never implicitly undoes prior accepted action.
        if (!s.versions.some(v => v.sourceFingerprint === p.sourceFingerprint && v.id.startsWith('baseline-')))
            s.versions.push({
                id: `baseline-${randomUUID()}`,
                sourceFingerprint: p.sourceFingerprint,
                rulesFingerprint: p.rulesFingerprint,
                changes: [],
                conflicts: [],
                createdAt: new Date().toISOString(),
            })
        const merged = new Map((applied(t, d, s)?.changes ?? []).map(c => [c.shotId, c]))
        for (const c of p.changes) merged.set(c.shotId, c)
        s.versions.push({...p, changes: [...merged.values()], createdAt: new Date().toISOString()})
        const rules = openRules(t, d, s)
        const accepted = acceptedRuleHashes(t, d, s, rules)
        for (const rule of rules) {
            if (p.shotId === undefined || forShot(rule, p.shotId)) accepted.add(hash(rule))
        }
        s.appliedRuleHashes = [...accepted]
        s.appliedRules = rules.every(rule => accepted.has(hash(rule))) ? hash(rules) : undefined
        s.activeVersion = p.id
        s.restored = false
        delete s.proposal
        save(t, s)
        return readDirection(t)
    })
}
export async function dropDirection(t: DirectionTarget) {
    return locked(t, () => {
        const s = state(t)
        delete s.proposal
        save(t, s)
        return readDirection(t)
    })
}
export async function restoreDirection(t: DirectionTarget, id: string) {
    return locked(t, () => {
        const s = state(t),
            v = s.versions.find(v => v.id === id)
        if (!v) throw Error('unknown version')
        if (v.sourceFingerprint !== fingerprint(t, source(t))) throw Error('stale version belongs to a different source plan')
        const d = source(t)
        overlay(t, d, {...s, activeVersion: id})
        s.activeVersion = id
        s.appliedRules = hash(openRules(t, d, s))
        s.restored = true
        delete s.proposal
        save(t, s)
        return readDirection(t)
    })
}
/** Accepted plan overlay only. Never save this derived data back into project.json. */
/**
 * For a plan run (#801): the direct edits made for shots that have been planned again since cannot apply any more - there is
 * nothing to rebind them to, the new plan has shots of its own. They are dropped, and what was dropped is returned for the log.
 * The run holds the project's lock, so this writes direction.json directly.
 */
export function dropStaleEdits(t: DirectionTarget, d: Data): string[] {
    if (!existsSync(file(t))) return []
    const s = state(t)
    const stale = (s.edits ?? []).filter(e => e.binding !== undefined && e.binding !== editBinding(t, d, e))
    if (!stale.length) return []
    s.edits = (s.edits ?? []).filter(e => !stale.includes(e))
    // a proposal was made with them
    delete s.proposal
    save(t, s)
    const nameOf = nameIn(d)
    return stale.map(e => `${'id' in e.scope ? `${e.scope.id}: ` : ''}${describeEdit(e, nameOf)}`)
}
/** The instructions a run builds the clips without, for its log: not previewed and taken yet, or selecting no shot (#801). */
export function directionNotTaken(t: DirectionTarget, d: Data): string[] {
    if (!existsSync(file(t))) return []
    const s = state(t)
    const {open, pending} = pendingRules(t, d, s)
    if (!pending) return []
    const found = unresolved(t, d, s)
    const stuck = new Set(found.map(u => u.ruleId))
    return [...unresolvedLines(t, d, s, found), ...open.filter(r => !stuck.has(r.id)).map(r => `${scopeName(r)} "${shortText(r.text)}": not previewed yet`)]
}
export function applyDirectionOverlay<T extends Data>(
    t: DirectionTarget,
    d: T,
    options: {
        allowPending?: boolean
    } = {},
): T {
    const s = state(t)
    const {pending} = pendingRules(t, d, s)
    if (pending && !options.allowPending) {
        const open = unresolvedLines(t, d, s)
        throw Error(
            `Direction needs review: bun run direction ${t.id}${shapeOf(t).flag} --preview, then --take - or the Direction page of the workspace.` +
                (open.length
                    ? ` First ${open.length === 1 ? 'this instruction needs' : `these ${open.length} instructions need`} a shot of the plan as it is now ("Keep for the new shot" or Edit on the page, --edit=ID --scope=… in the terminal), or ${open.length === 1 ? 'is' : 'are'} removed:\n${open.map(line => `  - ${line}`).join('\n')}`
                    : ''),
        )
    }
    return overlay(t, d, s) as T
}
