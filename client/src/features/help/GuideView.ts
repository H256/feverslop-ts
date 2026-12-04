import {defineComponent, h, type PropType, type VNode} from 'vue'
import {RouterLink} from 'vue-router'
import type {GuideBlock, Inline} from '../../lib/guide'
import {slugOf} from '../../lib/help'

const pictures = import.meta.glob<string>('../../../../docs/images/workspace/*.jpg', {eager: true, query: '?url', import: 'default'})
const pictureOf = (src: string) => pictures[`../../../../docs/${src}`]
const DOCS: Record<string, string> = {'workspace-guide.md': 'guide', 'tasks.md': 'tasks'}

/** A link of the docs: to a part of a guide shown here, out to the web, else the file named as text - it is not on this page. */
function link(href: string, content: VNode | string, doc: string) {
  if (/^https?:/.test(href)) return h('a', {href, target: '_blank', rel: 'noopener'}, [content])
  const [file = '', anchor = ''] = href.split('#')
  const target = file ? DOCS[file] : doc
  if (target) return h(RouterLink, {to: {path: '/help', query: {doc: target}, hash: anchor ? `#${anchor}` : ''}}, () => [content])
  return h('span', {title: `docs/${file} in the repository`}, [content])
}
const inline = (runs: Inline[], doc: string) =>
  runs.map(run => {
    let node: VNode | string = run.text
    if (run.code) node = h('code', node)
    if (run.strong) node = h('b', [node])
    if (run.em) node = h('em', [node])
    return run.href ? link(run.href, node, doc) : node
  })
function block(b: GuideBlock, doc: string): VNode | null {
  if (b.type === 'heading') return h(`h${Math.min(6, b.level + 1)}`, {id: slugOf(b.text), tabindex: -1}, inline(b.runs, doc))
  if (b.type === 'paragraph') return h('p', inline(b.runs, doc))
  if (b.type === 'quote') return h('blockquote', inline(b.runs, doc))
  if (b.type === 'code') return h('pre', [h('code', b.text)])
  if (b.type === 'image') return pictureOf(b.src) ? h('img', {src: pictureOf(b.src), alt: b.alt, loading: 'lazy'}) : null
  if (b.type === 'list')
    return h(
      b.ordered ? 'ol' : 'ul',
      b.items.map(item => h('li', [...inline(item.runs, doc), ...item.children.map(c => block(c, doc))])),
    )
  return h('div', {class: 'guide-table'}, [
    h('table', [
      h('thead', [
        h(
          'tr',
          b.head.map(cell => h('th', inline(cell, doc))),
        ),
      ]),
      h(
        'tbody',
        b.rows.map(row =>
          h(
            'tr',
            row.map(cell => h('td', inline(cell, doc))),
          ),
        ),
      ),
    ]),
  ])
}

export default defineComponent({
  props: {blocks: {type: Array as PropType<GuideBlock[]>, required: true}, doc: {type: String, required: true}},
  setup: props => () =>
    h(
      'article',
      {class: 'guide'},
      props.blocks.map(b => block(b, props.doc)),
    ),
})
