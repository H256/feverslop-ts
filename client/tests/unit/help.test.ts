import {expect, test} from 'bun:test'
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {guideBlocks, inlineOf} from '../../src/lib/guide'
import {GUIDE_SECTIONS, helpTextsOf, slugOf} from '../../src/lib/help'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const doc = (name: string) => readFileSync(join(root, 'docs', name), 'utf8')
const sources = (readdirSync(join(root, 'client', 'src'), {recursive: true}) as string[])
  .filter(f => /\.(vue|ts)$/.test(f))
  .map(f => readFileSync(join(root, 'client', 'src', f), 'utf8'))
  .join('\n')
const headingsOf = (name: string) => guideBlocks(doc(name)).flatMap(b => (b.type === 'heading' ? [slugOf(b.text)] : []))

test('help: every "?" and line on the page has its text, and every text is shown', () => {
  const used = [...sources.matchAll(/(?:<Help(?:Tip|Line)[^>]*?\sid|\shelp)="([^"]+\/[^"]+)"/g)].map(m => m[1]!)
  const texts = helpTextsOf(doc('workspace-help.md'))
  expect([...new Set(used)].sort()).toEqual([...texts.keys()].sort())
  // the main pages have hints
  for (const page of ['Start', 'Timeline', 'Direction', 'Casting', 'Settings', 'Post-work']) expect(used.some(id => id.startsWith(`${page}/`))).toBe(true)
})

test('help: every page of the workspace has a part of the guide that is there', () => {
  const headings = headingsOf('workspace-guide.md')
  for (const section of Object.values(GUIDE_SECTIONS)) expect(headings).toContain(section)
})

test('tasks: at least five, each with its result, time, needs and steps', () => {
  const chapters = doc('tasks.md').split(/^## /m).slice(1)
  expect(chapters.length >= 5).toBe(true)
  for (const chapter of chapters) for (const part of ['**At the end:**', '**Time:**', '**You need:**', '\n1. ']) expect(chapter).toContain(part)
})

test('tasks and help texts name the buttons as the page writes them', () => {
  // put together on the page from the name of a stage
  const composed = ['Plan the story', 'Plan the cast', 'Plan the look', 'At the end:', 'Time:', 'You need:']
  const names = [doc('tasks.md'), doc('workspace-help.md')].flatMap(text => [...text.matchAll(/\*\*([^*]+)\*\*/g)].map(m => m[1]!.replace(/\s+/g, ' ')))
  expect(names.filter(name => !composed.includes(name) && !sources.includes(name))).toEqual([])
})

test('guide: lists with their own lists, tables, code, links - as data', () => {
  const blocks = guideBlocks(
    '1. One **bold `code`**\n   going on\n   - inner\n2. Two\n\n| a | b |\n|---|---|\n| [x](tasks.md#y) | <b> |\n\n```bash\nbun run editor\n```\n',
  )
  expect(blocks.map(b => b.type)).toEqual(['list', 'table', 'code'])
  const list = blocks[0] as Extract<(typeof blocks)[number], {type: 'list'}>
  expect(list.items).toHaveLength(2)
  expect(list.items[0]!.runs.map(r => r.text).join('')).toBe('One bold code going on')
  expect(list.items[0]!.children[0]!.type).toBe('list')
  expect(inlineOf('[x](tasks.md#y)')).toEqual([{text: 'x', href: 'tasks.md#y'}])
  expect(inlineOf('<script>')).toEqual([{text: '<script>'}])
})

test('guide: every link between the guides leads to a heading', () => {
  for (const name of ['workspace-guide.md', 'tasks.md']) {
    for (const [, file, anchor] of doc(name).matchAll(/\]\((workspace-guide\.md|tasks\.md)?#([^)\s]+)\)/g)) expect(headingsOf(file || name)).toContain(anchor!)
  }
})
