import type {EditorClip, EditorFreshness, EditorShot} from './workspace'

// The storyboard's other views (#1275) - chains, the script, the shot types - read the same way by the page and by `bun run status`.

export type Chain<C> = {number: number; clips: C[]}

/** The clips in chains: a clip that does not go on from another starts one, and the ones that go on from it follow. */
export function chainsOf<C extends Pick<EditorClip, 'id' | 'startsFrom'>>(clips: C[]): Chain<C>[] {
    const ids = new Set(clips.map(c => c.id))
    const next = new Map<string, C[]>()
    for (const clip of clips) if (clip.startsFrom && ids.has(clip.startsFrom)) next.set(clip.startsFrom, [...(next.get(clip.startsFrom) ?? []), clip])
    return clips
        .filter(c => !c.startsFrom || !ids.has(c.startsFrom))
        .map((root, i) => {
            const chain: C[] = []
            const walk = (clip: C) => {
                chain.push(clip)
                for (const after of next.get(clip.id) ?? []) walk(after)
            }
            walk(root)
            return {number: i + 1, clips: chain}
        })
}

export const SHOT_TYPES = ['singing', 'playing', 'insert'] as const
export type ShotType = (typeof SHOT_TYPES)[number]

/** What a shot is, by who is in it and what they do: somebody sings, else plays; nobody in it is an insert; else people act. */
export function shotTypeOf(shot: Pick<EditorShot, 'cast'>): ShotType | 'acting' | undefined {
    if (!shot.cast) return undefined
    if (!shot.cast.length) return 'insert'
    if (shot.cast.some(c => c.does.includes('sings'))) return 'singing'
    if (shot.cast.some(c => c.does.includes('plays'))) return 'playing'
    return 'acting'
}

export const CLIP_FILTERS = ['not-rendered', 'with-lines', 'pinned', 'flagged'] as const
export type ClipFilter = (typeof CLIP_FILTERS)[number]

type Filtered = Pick<EditorClip, 'id' | 'video' | 'lines' | 'marks' | 'shots' | 'group' | 'context'>

export const isPinned = (clip: Pick<EditorClip, 'video'>, fresh: EditorFreshness, id: string) =>
    !!clip.video && (clip.video.pinned === true || fresh.clips[id] === 'pinned')
const isStale = (clip: Pick<EditorClip, 'video'>, fresh: EditorFreshness, id: string) => !!clip.video && (!!clip.video.moved || fresh.clips[id] === 'stale')

export function matchesFilter(clip: Filtered, fresh: EditorFreshness, filter: ClipFilter): boolean {
    if (filter === 'not-rendered') return !clip.video
    if (filter === 'with-lines') return clip.lines.length > 0
    if (filter === 'pinned') return isPinned(clip, fresh, clip.id)
    return !clip.video || isStale(clip, fresh, clip.id) || clip.marks.length > 0
}

/** Everything a search looks in: the clip, its section and beat, the actions, who is in it and the lines. */
export const textOfClip = (clip: Filtered) =>
    [
        clip.id,
        clip.group,
        clip.context.label,
        clip.context.text,
        ...clip.shots.flatMap(s => [s.action, s.framing, s.camera, ...s.people.flatMap(p => [p.name, p.text])]),
        ...clip.lines.flatMap(l => [l.who, l.text]),
    ]
        .filter(Boolean)
        .join('\n')
        .toLocaleLowerCase()

export function filterClips<C extends Filtered>(clips: C[], fresh: EditorFreshness, filters: ReadonlySet<ClipFilter> | ClipFilter[], search = ''): C[] {
    const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return clips.filter(clip => {
        if ([...filters].some(filter => !matchesFilter(clip, fresh, filter))) return false
        if (!words.length) return true
        const text = textOfClip(clip)
        return words.every(word => text.includes(word))
    })
}

export type ShotRow = {
    clip: string
    /** its direction id, when the plan has the shot: what a change is made on */
    id?: string
    start: number
    seconds: number
    section: string
    words: string
    type?: ShotType | 'acting'
    action?: string
}

/** Every shot on the song's bars: when it is, in which section, how long, what is sung over it and its type. */
export function shotRows<C extends Pick<EditorClip, 'id' | 'start' | 'end' | 'group' | 'shots' | 'lines'>>(clips: C[]): ShotRow[] {
    return clips.flatMap(clip =>
        clip.shots.map((shot, i) => {
            const from = shot.at
            const to = clip.shots[i + 1]?.at ?? clip.end - clip.start
            return {
                clip: clip.id,
                id: shot.directionId,
                start: clip.start + from,
                seconds: to - from,
                section: clip.group,
                words: clip.lines
                    .filter(l => l.at < to && (l.end ?? l.at + 1) > from)
                    .map(l => l.text)
                    .join(' / '),
                type: shotTypeOf(shot),
                action: shot.action,
            }
        }),
    )
}
