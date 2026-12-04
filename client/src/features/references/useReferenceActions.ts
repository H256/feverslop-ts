import {h, reactive, ref, type Ref} from 'vue'
import type {EditorReference} from '../../../../shared/workspace'
import FormField from '../../components/FormField.vue'
import {sameText} from '../../composables/useDraft'
import {plural} from '../../lib/format'
import {useAsk} from '../../services/ask'
import {useProject} from '../project/session'
import {type OwnAnchor, ownAnchorForm, ownAnchorProblem} from './ownAnchor'
import OwnAnchorForm from './OwnAnchorForm.vue'

const VERSION_SOURCE: Record<string, string> = {again: 'rendered again', stale: 'from an older plan', library: 'before the library took over'}
export const versionAbout = (version: EditorReference['versions'][number]) =>
  [VERSION_SOURCE[version.source], version.seed !== undefined && `seed ${version.seed}`].filter(Boolean).join(' · ')

/**
 * What can be done with one reference picture, each asked first: render it again, take an older version back, put it into the library.
 * Only a picture played by the library is not rendered here: a pinned one - the user's own, or from an edited prompt - can be rendered
 * again, what is there is put away as an older version.
 */
export function useReferenceActions(reference: Ref<EditorReference>, done: () => Promise<unknown>) {
  const ask = useAsk()
  const {api, start, startVia, queueLines, running, takeServers} = useProject()
  const blocked = () => !!reference.value.library
  const sideEffects = () => [
    reference.value.clips.length > 0 &&
      `${plural(reference.value.clips.length, 'clip')} made from this picture will go stale. They are not rendered on their own.`,
    reference.value.readsViews &&
      'A new sheet changes what is read from it: the vision model reads the views again at the next run, and shots can get another view.',
  ]

  /**
   * A new sheet from the same anchor, or a new anchor; an edited prompt is kept with this picture alone, which stays pinned. The plan's
   * prompt again unpins it: an anchor drawn from an edited prompt goes then too (lib/render.ts putAwayPicture).
   */
  async function rerender(newAnchor: boolean, prompt: string) {
    const r = reference.value
    const edited = !sameText(prompt, r.prompt)
    const back = !edited && r.editedPrompt !== undefined
    // the user's own anchor stays for an edited prompt: the prompt is a note, the sheet is drawn from the anchor
    const anchorGoes = newAnchor || ((edited || back) && !r.ownAnchor)
    const asked = await api.estimatePictures(1).catch(() => undefined)
    const yes = await ask({
      title: `Render ${r.name} again?`,
      lines: [
        anchorGoes
          ? 'A new anchor: another person or place from another seed, and everything after it is new.'
          : 'A new sheet from the same anchor: the same person or place, other views.',
        asked?.estimate,
        edited &&
          'The edited prompt is kept with this picture, which stays pinned: the plan never replaces it on its own. The prompt of the plan stays as it was.',
        back && "It is rendered from the plan's prompt again: the new picture is not pinned and follows the plan from then on.",
        !anchorGoes && r.ownAnchor && 'The new sheet is drawn from your own anchor.',
      ],
      warnings: [
        r.ownPicture && 'The picture is your own: it is put away as an older version and rendered anew from the prompt.',
        anchorGoes && r.ownAnchor && 'The anchor is your own: it is put away as an older version and drawn anew from the prompt.',
        ...sideEffects(),
        anchorGoes && r.looks.length > 0 && `Its other looks are drawn from this anchor and go stale too: ${r.looks.join(', ')}.`,
        asked?.fixedSeed !== undefined && `"seed" is fixed in config.json (${asked.fixedSeed}): the same seed gives the same picture again.`,
      ],
      confirm: 'Render it',
      render: true,
    })
    if (!yes) return
    // while a run goes on it can wait behind it, the edited prompt with it (#837)
    await startVia(queue => {
      const servers = takeServers()
      return api.rerender(r.id, {newAnchor, ...(edited ? {prompt} : {}), ...(servers ? {servers} : {}), ...(queue ? {queue} : {})})
    })
  }
  /**
   * The user's own picture as the anchor - made in ComfyUI by hand, or anywhere: uploaded, put in by the CLI (--picture-anchor), the
   * sheet drawn from it. What is there now is put away as an older version; the prompt is kept with it as a note.
   */
  async function putOwnAnchor(prompt: string, file?: File) {
    const r = reference.value
    const readable = await api
      .vision()
      .then(v => v.readable)
      .catch(() => false)
    const draft = reactive<OwnAnchor>({prompt, how: 'keep', description: r.description, ...(file ? {file} : {})})
    // the form stays open until it is sent: while a run goes on, this question says itself that it waits behind it (#837)
    const queued = running()
    await ask({
      title: `Your own anchor for ${r.name}`,
      lines: [
        'Your picture becomes the anchor: the same person or place from then on, the sheet is drawn from it. The pipeline never replaces it on its own.',
        'What is there now is put away as an older version - Make current brings it back.',
        ...(queued ? queueLines() : []),
      ],
      warnings: [...sideEffects(), r.looks.length > 0 && `Its other looks are drawn from this anchor and go stale too: ${r.looks.join(', ')}.`],
      body: () => h(OwnAnchorForm, {draft, readable}),
      confirm: queued ? 'Put it in the queue' : 'Put it in',
      render: true,
      submit: async () => {
        const problem = ownAnchorProblem(draft)
        if (problem) throw new Error(problem)
        await startVia(
          queue => {
            const form = ownAnchorForm(draft, takeServers())
            if (queue) form.set('queue', 'true')
            return api.ownAnchor(r.id, form)
          },
          {asked: true},
        )
      },
    })
  }
  async function pick(version: EditorReference['versions'][number]) {
    const yes = await ask({
      title: 'Make this version the current one?',
      lines: ['What is there now is put away and stays selectable.'],
      warnings: sideEffects(),
      confirm: 'Make it current',
    })
    if (!yes) return
    await api.pickReference(reference.value.id, version.id)
    await done()
  }
  async function putIntoLibrary() {
    const r = reference.value
    const as = ref(r.id)
    await ask({
      title: `Put ${r.name} into the library?`,
      lines: [
        r.kind === 'prop'
          ? 'Its picture and its description are copied - a prop is one picture. A prop the library already has is never overwritten.'
          : 'Its picture, its whole sheet and its texts are copied. An asset the library already has is never overwritten.',
      ],
      body: () =>
        h(FormField, {label: 'Library id'}, () =>
          h('input', {
            type: 'text',
            required: true,
            value: as.value,
            onInput: (event: Event) => {
              as.value = (event.target as HTMLInputElement).value
            },
          }),
        ),
      confirm: 'Put it in',
      submit: () => start({type: 'export-asset', asset: r.id, as: as.value.trim()}),
    })
  }
  return {blocked, rerender, putOwnAnchor, pick, putIntoLibrary}
}

/**
 * All stale pictures at once, each a new sheet from the anchor it has: the same person or place, its views drawn again from the plan's
 * prompt - bun index.ts <id> --render=images --only=<ids> --again. Not one played by the library: it is not rendered here.
 */
export function useRenderStale() {
  const ask = useAsk()
  const {api, start} = useProject()
  return async function renderStale(stale: EditorReference[]) {
    if (!stale.length) return
    const asked = await api.estimatePictures(stale.length).catch(() => undefined)
    const clips = new Set(stale.flatMap(r => r.clips))
    const looks = [...new Set(stale.flatMap(r => r.looks))]
    const yes = await ask({
      title: `Render ${plural(stale.length, 'stale picture')} again?`,
      lines: [
        stale.map(r => r.name).join(', '),
        'Each a new sheet from the anchor it has: the same person or place, other views - drawn from the prompt the plan has now.',
        asked?.estimate,
      ],
      warnings: [
        'The anchor stays: a change of the prompt that changes the look itself (clothes, hair, the room) does not come into it - New anchor on its picture does that.',
        stale.some(r => r.ownPicture) && 'Your own pictures among them are put away as older versions and rendered anew from the prompt.',
        clips.size > 0 && `${plural(clips.size, 'clip')} made from these pictures will go stale. They are not rendered on their own.`,
        looks.length > 0 && `Their other looks are drawn from these anchors and go stale too: ${looks.join(', ')}.`,
        asked?.fixedSeed !== undefined && `"seed" is fixed in config.json (${asked.fixedSeed}): the same seed gives the same picture again.`,
      ],
      confirm: 'Render them',
      render: true,
    })
    if (yes) await start({type: 'pictures', ids: stale.map(r => r.id), again: true})
  }
}

/**
 * Pictures drawn again for the project's look (#1228), asked first: `restyle` draws each anchor again in the look with the image
 * edit model - the same person or place, the only way for your own and the library's pictures - `prompt` makes a new anchor from
 * the plan's prompt (not for one played by the library). bun index.ts <id> --render=images --only=<ids> --again --restyle | --new-anchor
 */
export function useRedrawPictures() {
  const ask = useAsk()
  const {api, start} = useProject()
  return async function redraw(references: EditorReference[], mode: 'restyle' | 'prompt') {
    const chosen = mode === 'prompt' ? references.filter(r => !r.library) : references
    if (!chosen.length) return
    const asked = await api.estimatePictures(chosen.length).catch(() => undefined)
    const clips = new Set(chosen.flatMap(r => r.clips))
    const yes = await ask({
      title: mode === 'restyle' ? `Draw ${plural(chosen.length, 'picture')} again in the look?` : `New ${plural(chosen.length, 'picture')} from the prompt?`,
      lines: [
        chosen.map(r => r.name).join(', '),
        mode === 'restyle'
          ? 'Each anchor is drawn again in the look of the project by the image edit model - the same person or place - and a new sheet is drawn from it.'
          : 'Each gets a new anchor and sheet from the prompt the plan has now - another person or place, in the look.',
        asked?.estimate,
      ],
      warnings: [
        'What is there now is put away as an older version, never deleted.',
        mode === 'prompt' && references.length > chosen.length && 'The ones played by the library are left out: they have no prompt here.',
        clips.size > 0 && `${plural(clips.size, 'clip')} made from these pictures will go stale. They are not rendered on their own.`,
      ],
      confirm: mode === 'restyle' ? 'Draw them again' : 'Render them',
      render: true,
    })
    if (yes) await start({type: 'pictures', ids: chosen.map(r => r.id), again: true, ...(mode === 'restyle' ? {restyle: true} : {newAnchor: true})})
  }
}
