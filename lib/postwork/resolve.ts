import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {FPS} from '../frames.ts'

// The cut as a timeline for DaVinci Resolve (#1274): FCPXML 1.9, which Resolve imports with File > Import > Timeline. Chosen over
// an EDL (CMX 3600): an EDL names reels, not files, holds one track of picture and finds its media by hand; FCPXML names every
// file by its path, keeps the song on its own track, and a gap is an element with a length - a clip not rendered yet keeps its
// place and its time. Paths are absolute: after the project folder moves, relink in Resolve or export again.

export type ResolveClip = {id: string; frameStart: number; frames: number; file?: string; hasAudio?: boolean}
export type ResolveTimeline = {
    name: string
    width: number
    height: number
    clips: ResolveClip[]
    song?: {file: string; seconds: number}
}

const esc = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'})[c]!)
const time = (frames: number) => (frames % FPS === 0 ? `${frames / FPS}s` : `${frames}/${FPS}s`)

export function fcpxml({name, width, height, clips, song}: ResolveTimeline): string {
    const songFrames = song ? Math.round(song.seconds * FPS) : 0
    const total = Math.max(0, ...clips.map(c => c.frameStart + c.frames))
    const assets = clips.flatMap((clip, i) =>
        clip.file
            ? [
                  `    <asset id="a${i + 1}" name="${esc(clip.id)}" start="0s" duration="${time(clip.frames)}" format="r1" hasVideo="1"${clip.hasAudio ? ' hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000"' : ''}>`,
                  `      <media-rep kind="original-media" src="${esc(pathToFileURL(clip.file).href)}"/>`,
                  '    </asset>',
              ]
            : [],
    )
    if (song)
        assets.push(
            `    <asset id="song" name="song" start="0s" duration="${time(songFrames)}" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">`,
            `      <media-rep kind="original-media" src="${esc(pathToFileURL(song.file).href)}"/>`,
            '    </asset>',
        )
    const spine: string[] = []
    // a connected clip counts in the time of the clip it hangs on - the first one starts at 0, so the song sits at the start
    const connected = song ? [`            <asset-clip ref="song" lane="-1" offset="0s" name="song" start="0s" duration="${time(songFrames)}"/>`] : []
    let cursor = 0
    const element = (tag: string, attributes: string, inside: string[]) =>
        inside.length ? [`          <${tag} ${attributes}>`, ...inside, `          </${tag}>`] : [`          <${tag} ${attributes}/>`]
    const gap = (from: number, frames: number, label: string) =>
        spine.push(...element('gap', `name="${esc(label)}" offset="${time(from)}" start="0s" duration="${time(frames)}"`, spine.length ? [] : connected))
    for (const [i, clip] of clips.entries()) {
        if (clip.frameStart > cursor) gap(cursor, clip.frameStart - cursor, 'no clip')
        if (!clip.file) gap(clip.frameStart, clip.frames, `${clip.id} not rendered`)
        else {
            // under the song the clips' own sound is muted
            const mute = song && clip.hasAudio ? ['            <adjust-volume amount="-96dB"/>'] : []
            spine.push(
                ...element(
                    'asset-clip',
                    `ref="a${i + 1}" name="${esc(clip.id)}" offset="${time(clip.frameStart)}" start="0s" duration="${time(clip.frames)}"`,
                    [...mute, ...(spine.length ? [] : connected)],
                ),
            )
        }
        cursor = clip.frameStart + clip.frames
    }
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE fcpxml>',
        '<fcpxml version="1.9">',
        '  <resources>',
        `    <format id="r1" frameDuration="1/${FPS}s" width="${width}" height="${height}"/>`,
        ...assets,
        '  </resources>',
        '  <library>',
        `    <event name="${esc(name)}">`,
        `      <project name="${esc(name)}">`,
        `        <sequence format="r1" duration="${time(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
        '          <spine>',
        ...spine.map(line => `  ${line}`),
        '          </spine>',
        '        </sequence>',
        '      </project>',
        '    </event>',
        '  </library>',
        '</fcpxml>',
        '',
    ].join('\n')
}

export const RESOLVE_FILE = 'timeline-resolve.fcpxml'
export const clipFile = (dir: string, id: string) => {
    const file = join(dir, 'videos', `${id}.mp4`)
    return existsSync(file) ? file : undefined
}
