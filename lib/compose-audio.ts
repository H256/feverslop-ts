import {MAX_REF_AUDIOS} from '../comfy/helpers.ts'
import {mixStem, type MixStem} from './compose-assets.ts'
import type {ClipSubjects} from './compose-subjects.ts'
import {activeSpans} from './compose-timing.ts'
import {round} from './frames.ts'
import type {PropActivity, PropStem, Slot} from './project.ts'

interface AudioContext {
    slot: Slot
    propActivity: PropActivity | undefined
    stemsAvailable: boolean
    singerIds: string[]
    plannedIds: string[]
    clipSubjects: ClipSubjects
}

export type Part = {stem: PropStem; subjects: ClipSubjects['castSubjects']}
export type Track = {label: string; stem: 'drums' | PropStem | 'vocals' | 'song' | MixStem; subjects: ClipSubjects['castSubjects']; parts?: Part[]}

export type ClipAudio = ReturnType<typeof buildAudio>

export function buildAudio({slot, propActivity, stemsAvailable, singerIds, plannedIds, clipSubjects}: AudioContext) {
    const {castSubjects, performing, singerSubjects, vocals} = clipSubjects
    // The vocals track's audio still covers the whole clip (see tracks below - same "always full clip length"
    // reasoning), but the prompt has to say in words where inside it the singing actually happens, or the
    // model reads an open-ended vocal reference as the singer performing for the whole clip.
    // Padded slightly so the on/offset word isn't clipped, clamped back into the clip's own span.
    const vocalsWindow = performing
        ? (() => {
              const pad = 0.2
              const from = slot.start + Math.min(...vocals.map(v => v.start))
              const to = slot.start + Math.max(...vocals.map(v => v.end))
              return {start: round(Math.max(slot.start, from - pad)), end: round(Math.min(slot.end, to + pad))}
          })()
        : undefined

    // Same idea as vocalsWindow, for an instrument track: a clip-wide "partially_copy" claim outweighs the
    // per-shot idle notes below when the instrument is only active in some of this clip's shots (e.g. a
    // guitarist who picks the guitar up partway through) - state the real window explicitly.
    // Where in the clip an instrument is heard, in song time: every span of its own, a little wider - undefined when it is
    // heard (nearly) all through the clip. One window from the first to the last moment it is heard lost a silent stretch
    // in between: in an a-cappella line in the middle of a clip the band played on (tides slot-025, #325)
    const instrumentSpans = (stem: PropStem) => {
        const pad = 0.2
        const ranges = (propActivity?.[stem] ?? []).map(r => ({start: r.start - pad, end: r.end + pad}))
        return activeSpans({start: slot.start, end: slot.end}, ranges)
            ?.reduce<{start: number; end: number}[]>((all, r) => {
                const last = all.at(-1)
                if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
                else all.push({...r})
                return all
            }, [])
            .map(r => ({start: round(r.start), end: round(r.end)}))
    }
    // Multi-track audio: one <Audio N> per stem actually audible on screen, cut to the clip's full length
    // (never a narrower window - a short snippet has no clear position inside an 8.5s latent unless it
    // starts at the clip's own t=0, so "the whole clip, with real silence where nothing plays" is the only
    // version that's unambiguously aligned). Drums is always included, purely for cut/blocking timing, even
    // with no drummer on screen - every other stem only appears when a castSubject on that propStem is
    // actually active somewhere in this clip. Subjects sharing a propStem (two guitars, or several
    // characters lumped onto demucs' "other" stem) share the one track for that stem. Without separated
    // stems (alignLyrics: false - clip mode, nobody sings) there's no drums stem either, so the anchor
    // falls back to the whole, unseparated song - same role (cut/blocking timing only), weaker claim.
    // Order matters: whichever track drives an actual visible performance (vocals' lip movement, an active
    // instrument's playing motion - partially_copy) goes first; the always-present anchor track, which only
    // ever grounds cut/blocking timing (weak_reference, never a performance), goes last. Tested live -
    // drums-first measurably desynced lip movement from the vocals track even though the vocals audio
    // itself was untouched; putting the performance-driving track at <Audio 1> fixed it.
    // parts: a track mixed of several stems (stem "mix-..."), with who plays which of them
    const clipActive = (stem: PropStem) => (propActivity?.[stem] ?? []).some(r => r.end > slot.start && r.start < slot.end)
    const propGroups = new Map<PropStem, typeof castSubjects>()
    // a player no shot of the clip shows is heard off camera: their track drives nobody's hands (a "performance
    // reference for <Subject 5>'s drumming" put the drummer into every clip, without her kit)
    const shown = (id: string) => !plannedIds.length || plannedIds.includes(id) || singerIds.includes(id)
    for (const s of castSubjects) if (s.propStem && shown(s.id)) propGroups.set(s.propStem, [...(propGroups.get(s.propStem) ?? []), s])

    // MAX_REF_AUDIOS: MiniMaxH3ReferenceToVideo only has 3 ref_audio slots (see comfy/helpers.ts). The vocals (lip-sync)
    // and the drums (cut/blocking timing, and the drummer's playing) always have their own; the other players heard in the
    // clip share what is left - a track each while there are slots, else the last of them one mix of their stems
    // (mixStem, made by lib/music.ts mixStems). Dropping the players that did not fit left the bass of a four-piece band
    // with no audio at all, behind vocals, guitar and the drums. Their activity still comes from each stem on its own.
    const players: Part[] = [...propGroups].filter(([stem]) => stem !== 'drums' && clipActive(stem)).map(([stem, subjects]) => ({stem, subjects}))
    // No drummer in the picture: the drum track only times the cuts, and the whole song is locked into the latent for that
    // already (MiniMaxH3AddGuide in the clip workflows) - its slot goes to the players, so bass and guitar keep a track
    // each instead of one mix (tides: the bass was heard and the bassist did not play, the mix could not tell them apart).
    // A clip with nothing else to give keeps the drums: a workflow needs at least one track.
    const drummerShown = clipActive('drums') && (propGroups.get('drums')?.length ?? 0) > 0
    const anchorKept = !stemsAvailable || drummerShown || (!performing && !players.length)
    const freeSlots = MAX_REF_AUDIOS - (anchorKept ? 1 : 0) - (performing ? 1 : 0)
    const own = players.length <= freeSlots ? players : players.slice(0, Math.max(0, freeSlots - 1))
    const mixed = players.slice(own.length)
    const performanceTracks: Track[] = [
        ...(performing ? [{label: '', stem: 'vocals' as const, subjects: singerSubjects}] : []),
        ...own.map(p => ({label: '', stem: p.stem, subjects: p.subjects})),
        ...(mixed.length > 1
            ? [{label: '', stem: mixStem(mixed.map(p => p.stem)), subjects: mixed.flatMap(p => p.subjects), parts: mixed}]
            : mixed.map(p => ({label: '', stem: p.stem, subjects: p.subjects}))),
    ]
    const anchorTrackDef: Track = stemsAvailable
        ? {label: '', stem: 'drums' as const, subjects: clipActive('drums') ? (propGroups.get('drums') ?? []) : []}
        : {label: '', stem: 'song' as const, subjects: []}
    const tracks = [...performanceTracks.slice(0, MAX_REF_AUDIOS - (anchorKept ? 1 : 0)), ...(anchorKept ? [anchorTrackDef] : [])]
    tracks.forEach((t, n) => (t.label = `<Audio ${n + 1}>`))
    const anchorTrack = tracks.find(t => t.stem === 'drums' || t.stem === 'song')
    const vocalsTrack = performing ? tracks.find(t => t.stem === 'vocals') : undefined
    return {tracks, anchorTrack, vocalsTrack, vocalsWindow, instrumentSpans}
}
