// The brief of one shot (#1278): what happens in it, in your own words. The assistant buttons are fixed instructions of Direction
// for the shot, proposed at once; words of your own are a direct edit. Both survive a new plan as Direction's do.

import type {DirectionRule} from './direction.ts'

export const BRIEF_ASKS = {
    improve: 'Improve the description of what happens in this shot: clearer and more concrete, the same events, the same people.',
    another: 'Write another version of what happens in this shot: the same people, place and moment of the song, a different action.',
} as const
export type BriefAsk = keyof typeof BRIEF_ASKS | 'rewrite'

export const BRIEF_RULE = 'brief-'
const REWRITE_PREFIX = 'Rewrite this shot so that this is what happens in it: '

export const briefInstruction = (ask: BriefAsk, words = '') => (ask === 'rewrite' ? REWRITE_PREFIX + words.trim() : BRIEF_ASKS[ask])

export function rewriteBrief(rule: DirectionRule) {
    if (rule.id.startsWith(BRIEF_RULE) && rule.scope.kind === 'shot' && rule.text.startsWith(REWRITE_PREFIX))
        return rule.text.slice(REWRITE_PREFIX.length).trim()
}

/** The cast's names written as the plan writes people, {Name} - the names exactly as the cast has them, nothing looser. */
export function briefTokens(text: string, names: string[]): string {
    return [...names]
        .sort((a, b) => b.length - a.length)
        .reduce(
            (out, name) => out.replace(new RegExp(`(?<![\\p{L}\\p{N}{])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}}])`, 'gu'), `{${name}}`),
            text,
        )
}
