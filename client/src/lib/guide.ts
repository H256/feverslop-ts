/**
 * The Markdown of the guide as data (#1273): headings, paragraphs, lists (nested by indent), tables, code, quotes and pictures, with
 * bold, italic, code and links in a line. Never HTML: what is in the text is shown as text. For our own docs, not for anything typed.
 */
export type Inline = {text: string; strong?: boolean; em?: boolean; code?: boolean; href?: string}
export type Item = {runs: Inline[]; children: GuideBlock[]}
export type GuideBlock =
  | {type: 'heading'; level: number; text: string; runs: Inline[]}
  | {type: 'paragraph'; runs: Inline[]}
  | {type: 'quote'; runs: Inline[]}
  | {type: 'list'; ordered: boolean; items: Item[]}
  | {type: 'table'; head: Inline[][]; rows: Inline[][][]}
  | {type: 'code'; text: string}
  | {type: 'image'; alt: string; src: string}

export function inlineOf(text: string, style: Omit<Inline, 'text'> = {}): Inline[] {
  const out: Inline[] = []
  for (const part of text.split(/(`[^`]+`|\*\*(?:`[^`]*`|[^*])+\*\*|\[[^\]]+\]\([^)\s]+\)|(?<![\w*])\*[^*\n]+\*(?![\w*]))/)) {
    if (!part) continue
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) out.push({...style, text: part.slice(1, -1), code: true})
    else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) out.push(...inlineOf(part.slice(2, -2), {...style, strong: true}))
    else if (link) out.push(...inlineOf(link[1]!, {...style, href: link[2]!}))
    else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) out.push(...inlineOf(part.slice(1, -1), {...style, em: true}))
    else out.push({...style, text: part})
  }
  return out
}

const ITEM = /^(\s*)(?:([-*])|(\d+)\.)\s+(.*)$/
const IMAGE = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map(cell => inlineOf(cell.trim().replaceAll('\\|', '|')))
const indentOf = (line: string) => line.length - line.trimStart().length
const starts = (line: string) => /^(#{1,6}\s|```|>|\||!\[)/.test(line.trimStart()) || ITEM.test(line)

export function guideBlocks(markdown: string): GuideBlock[] {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const blocks: GuideBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    const image = IMAGE.exec(trimmed)
    if (!trimmed) i++
    else if (trimmed.startsWith('```')) {
      const code: string[] = []
      const indent = indentOf(line)
      for (i++; i < lines.length && !lines[i]!.trim().startsWith('```'); i++) code.push(lines[i]!.slice(indent))
      i++
      blocks.push({type: 'code', text: code.join('\n')})
    } else if (heading) {
      blocks.push({type: 'heading', level: heading[1]!.length, text: heading[2]!, runs: inlineOf(heading[2]!)})
      i++
    } else if (image) {
      blocks.push({type: 'image', alt: image[1]!, src: image[2]!})
      i++
    } else if (trimmed.startsWith('|')) {
      const table: string[] = []
      for (; i < lines.length && lines[i]!.trim().startsWith('|'); i++) table.push(lines[i]!)
      blocks.push({type: 'table', head: cells(table[0]!), rows: table.slice(2).map(cells)})
    } else if (trimmed.startsWith('>')) {
      const quote: string[] = []
      for (; i < lines.length && lines[i]!.trim().startsWith('>'); i++) quote.push(lines[i]!.trim().replace(/^>\s?/, ''))
      blocks.push({type: 'quote', runs: inlineOf(quote.join(' '))})
    } else if (ITEM.test(line)) {
      const first = ITEM.exec(line)!
      const indent = first[1]!.length
      const ordered = !!first[3]
      const items: Item[] = []
      while (i < lines.length) {
        const item = ITEM.exec(lines[i]!)
        if (!item || item[1]!.length !== indent || !!item[3] !== ordered) break
        const text = [item[4]!]
        const below: string[] = []
        // what is indented below an item belongs to it: its text going on, then lists and blocks of its own
        for (i++; i < lines.length; i++) {
          const next = lines[i]!
          if (!next.trim()) {
            if (lines[i + 1] && lines[i + 1]!.trim() && indentOf(lines[i + 1]!) > indent) below.push('')
            else break
          } else if (indentOf(next) <= indent) break
          else if (!below.length && !starts(next)) text.push(next.trim())
          else below.push(next)
        }
        const cut = Math.min(...below.filter(l => l.trim()).map(indentOf))
        items.push({runs: inlineOf(text.join(' ')), children: below.length ? guideBlocks(below.map(l => l.slice(cut)).join('\n')) : []})
        if (!lines[i]?.trim() && ITEM.exec(lines[i + 1] ?? '')?.[1]?.length === indent) i++
      }
      blocks.push({type: 'list', ordered, items})
    } else {
      const text = [trimmed]
      for (i++; i < lines.length && lines[i]!.trim() && !starts(lines[i]!); i++) text.push(lines[i]!.trim())
      blocks.push({type: 'paragraph', runs: inlineOf(text.join(' '))})
    }
  }
  return blocks
}
