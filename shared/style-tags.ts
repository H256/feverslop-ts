// Style tags for input/style.txt: a few words the user combines, plus their own. The look brief (lookBriefPrompt in
// lib/prompts.ts) turns them into the film's look - there is no list of finished styles to pick from (#1225).

/** The tags the wizards offer - medium, era and material, mood. Any other words go in as free text. */
export const STYLE_TAGS = ['cinematic', 'epic', 'fantasy', 'cyberpunk', 'noir', 'anime', 'vintage film', 'VHS', 'claymation', 'dreamy']

/** Tags and free text as one style line: split on commas only ("film noir" stays whole), trimmed, each once. */
export function styleLine(tags: string[], freeText = ''): string {
    const words = [...tags, ...freeText.split(',')].map(word => word.trim()).filter(Boolean)
    return words.filter((word, i) => words.findIndex(other => other.toLowerCase() === word.toLowerCase()) === i).join(', ')
}
