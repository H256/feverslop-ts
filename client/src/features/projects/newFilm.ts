import type {NewFilm} from '../../../../shared/workspace'
import {type CastRefDraft, castProblem, castRequest} from './castRefs'
import {suggestedId} from './newProject'

/** The form of a new film (#831): a story idea to write it from, or a screenplay to adopt - the options of `bun run film:init`. */
export type NewFilmDraft = {title: string; from: 'idea' | 'screenplay'; text: string; style: string; length: string; language: string; cast: CastRefDraft[]}
export const newFilmDraft = (): NewFilmDraft => ({title: '', from: 'idea', text: '', style: '', length: '', language: '', cast: []})

/** What the server is asked for: only what the chosen way has, empty fields left out. */
export function newFilmRequest(draft: NewFilmDraft): NewFilm {
  const said = (text: string) => (text.trim() ? text.trim() : undefined)
  return {
    // the folder id is made from the title, as the music form does it
    id: suggestedId(draft.title),
    ...(draft.from === 'idea' ? {idea: said(draft.text)} : {screenplay: said(draft.text)}),
    style: said(draft.style),
    length: said(draft.length),
    // a screenplay keeps the language it is written in
    language: draft.from === 'idea' ? said(draft.language) : undefined,
    cast: castRequest(draft.cast),
  }
}

/** What is wrong with the form before it is sent - undefined when it can be. The command checks the rest. */
export function newFilmProblem(draft: NewFilmDraft): string | undefined {
  if (!suggestedId(draft.title)) return 'A title with at least one letter or digit.'
  if (!draft.text.trim()) return draft.from === 'idea' ? 'The story idea the film is written from.' : 'The screenplay, or the path of its file.'
  return castProblem(draft.cast)
}
