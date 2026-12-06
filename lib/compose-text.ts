import {escapeRegExp} from './shot-plan.ts'

export const legacyNames = (c: {name: string; id: string}) => new RegExp(`\\b(?:${escapeRegExp(c.name)}|${escapeRegExp(c.id)})\\b`, 'gi')

/** The layout sentence of a clip (see buildClip): the beat's staging where it opens, else the place's own floor plan. */
export function layoutLine(opensScene: boolean, staging: string, placeLayout: string | undefined) {
    if (opensScene) return `Layout of the place when the scene begins - a floor plan, not a shot of its own; the clip opens on [Shot 1]: ${staging}`
    if (placeLayout) return `Layout of the place - a floor plan, not a shot of its own: ${placeLayout}`
    return `Layout of the place as the scene began - a floor plan, not a shot of its own; everyone is now where the shots below put them: ${staging}`
}

// "The smiths raise ..." reads on after "while" as "the smiths raise ..." - names and labels keep their case
export function continueWith(moment: string) {
    return moment.replace(/^(The|A|An|They|He|She|His|Her|Their|It|Its)\b/, word => word.toLowerCase())
}

// the guide wants one or two style sentences before [Shot 1]
export function styleOpening(lookBrief: string) {
    // only the first sentence: the second describes the world of every location - the video model draws the kitchen into the attic
    return splitSentences(lookBrief).slice(0, 1).join(' ')
}

// a full stop that ends an abbreviation, not a sentence
const ABBREVIATION_END = /\b(?:e\.g|i\.e|vs|approx|cf|Mr|Mrs|Ms|Dr|St)\.$/
export function splitSentences(text: string) {
    const sentences: string[] = []
    for (const piece of text.split(/(?<=[.!?])\s+/).map(s => s.trim())) {
        if (!piece) continue
        const last = sentences.length - 1
        if (last >= 0 && ABBREVIATION_END.test(sentences[last]!)) sentences[last] += ' ' + piece
        else sentences.push(piece)
    }
    return sentences
}

// items k of n: spreads a list evenly, repeating the nearest item if there are fewer items than parts
export function spread<T>(items: T[], k: number, n: number): T[] {
    if (items.length === 0) return []
    const from = Math.floor((k * items.length) / n)
    const to = Math.floor(((k + 1) * items.length) / n)
    return to > from ? items.slice(from, to) : [items[Math.min(from, items.length - 1)]!]
}

// Basic punctuation; a continuation fragment keeps its open hyphen instead of a full stop.
export function normalizeLyric(line: string) {
    const clean = line
        .replace(/\.{2,}|…/g, '.')
        .replace(/[~*]+/g, '')
        .replace(/([!?.,])\1+/g, '$1')
        .trim()
        .replace(/[,;:]+$/, '')
    return /[.?!-]$/.test(clean) ? clean : `${clean}.`
}

/**
 * A name with its article, once: the cast step names a place "the empty rooms" as readily as "Blackwood Forest", and "the " in front
 * of the first made every clip say "the the empty rooms" (#821). A name that brings an article keeps its own.
 */
export const the = (name: string) => (/^(the|a|an)\s/i.test(name) ? name : `the ${name}`)
export const joinAnd = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''))

// how the clip puts a player at an instrument that stands in the place: the spot of the place says only where the
// instrument stands - written by the layout step, it put the drummer "facing the throne", at the back of the kit (tides-261115)
export const playedFrom = 'on the side it is played from, never at its back'
