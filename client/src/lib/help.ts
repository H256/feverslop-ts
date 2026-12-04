/**
 * The help texts of the workspace (#1273), read out of docs/workspace-help.md: "## Page", "### Name", one paragraph. Its id is
 * "Page/Name". And the part of the guide each page of the workspace belongs to. Pure, so that a test can hold both to the docs.
 */
export function helpTextsOf(markdown: string): Map<string, string> {
  const texts = new Map<string, string>()
  let page = ''
  let name = ''
  for (const line of markdown.replaceAll('\r\n', '\n').split('\n')) {
    if (line.startsWith('## ')) {
      page = line.slice(3).trim()
      name = ''
    } else if (line.startsWith('### ')) name = line.slice(4).trim()
    else if (name && line.trim()) {
      const id = `${page}/${name}`
      texts.set(id, [texts.get(id), line.trim()].filter(Boolean).join(' '))
    }
  }
  return texts
}

/** A heading as the anchor GitHub gives it, so that a link in the docs and one on the page are the same. */
export const slugOf = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[`*]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-')

/** The section of docs/workspace-guide.md for each page, by its route name. */
export const GUIDE_SECTIONS: Record<string, string> = {
  home: 'the-start-page',
  library: 'casting-and-the-library',
  lab: 'the-lab',
  stats: 'the-bar-at-the-top',
  timeline: 'watching-a-video',
  story: 'planning-a-project-in-stages',
  casting: 'casting-and-the-library',
  singers: 'who-sings-which-line',
  timing: 'when-the-lyrics-are-sung',
  look: 'planning-a-project-in-stages',
  references: 'changing-reference-pictures',
  direction: 'changing-the-direction-afterwards',
  postwork: 'before-publishing-the-post-work-tab',
  settings: 'changing-the-settings-of-a-project',
}
