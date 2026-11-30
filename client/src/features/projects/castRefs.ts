import type {NewCastRef} from '../../../../shared/workspace'

/**
 * A person or place set in the form of a new music video or film (#1252): one of the library, or a picture sent from this
 * machine - the story is told around it. Empty description: the vision model writes one on the first run.
 */
export type CastRefDraft = {
  kind: 'character' | 'location'
  name: string
  from: 'library' | 'picture'
  library: string
  /** where the server put the picture sent, and the name it had */
  picture?: {file: string; name: string}
  description: string
}
export const newCastRef = (kind: CastRefDraft['kind'] = 'character'): CastRefDraft => ({kind, name: '', from: 'library', library: '', description: ''})

/** What the server is asked for - undefined when nobody is set. */
export function castRequest(list: CastRefDraft[]): NewCastRef[] | undefined {
  if (!list.length) return undefined
  return list.map(ref => ({
    kind: ref.kind,
    name: ref.name.trim(),
    source: ref.from === 'library' ? `library:${ref.library}` : (ref.picture?.file ?? ''),
    ...(ref.description.trim() ? {description: ref.description.trim()} : {}),
  }))
}

/** What is wrong with the people and places before they are sent - undefined when nothing is. */
export function castProblem(list: CastRefDraft[]): string | undefined {
  const names = new Set<string>()
  for (const ref of list) {
    const name = ref.name.trim()
    if (!name) return `Each set ${ref.kind === 'character' ? 'person' : 'place'} needs a name - the story calls them by it.`
    if (name.includes('=')) return `"${name}": no "=" in a name.`
    if (names.has(name.toLowerCase())) return `"${name}" is set twice.`
    names.add(name.toLowerCase())
    if (ref.from === 'library' && !ref.library) return `${name}: choose one of the library, or send a picture.`
    if (ref.from === 'picture' && !ref.picture) return `${name}: choose the picture, or take one of the library.`
  }
  return undefined
}
