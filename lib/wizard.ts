// Prompt helpers for the interactive CLIs (@clack/prompts), shared by the wizards of the music video (tools/init.ts) and
// the film (tools/film-init.ts). The other tools take answer() and pass what a cancel means for them.
import * as p from '@clack/prompts'
import {existsSync} from 'node:fs'
import {createInterface} from 'node:readline/promises'
import type {Resolution} from '../comfy/helpers.ts'
import {log, styles} from './log.ts'
import {STYLE_TAGS, styleLine} from '../shared/style-tags.ts'
import type {InitCast} from './init-cast.ts'
import {libraryIds} from './library.ts'
import {toSlug} from './slug.ts'

// cancelled with Ctrl+C / Esc
export function answer<T>(value: T, cancelMessage = 'Cancelled - nothing written'): Exclude<T, symbol> {
    if (p.isCancel(value)) {
        log.cancel(cancelMessage)
        process.exit(1)
    }
    return value as Exclude<T, symbol>
}

/** Text from a file path or typed on the spot (clack's text prompt is single-line, unsuited to lyrics, a story or a screenplay). */
export async function askText(label: string, options: {required?: boolean} = {}): Promise<string | undefined> {
    const mode = answer(
        await p.select({
            message: label,
            options: [
                {value: 'type', label: 'Type it now'},
                {value: 'file', label: 'Read from a file'},
                ...(options.required ? [] : [{value: 'skip', label: 'Skip'}]),
            ],
        }),
    )
    if (mode === 'skip') return undefined
    if (mode === 'file') return readFromFile()
    return multiline(label)
}

async function readFromFile() {
    const path = answer(await p.text({message: 'File path', validate: v => (v && existsSync(v) ? undefined : 'file not found')}))
    return (await Bun.file(path).text()).trim()
}

/**
 * The film style for input/style.txt: any of the style tags plus words of your own, comma-joined - or nothing, and the
 * look brief chooses the look from the story. The music video's wizard (tools/init.ts) and the film's
 * (tools/film-init.ts) ask it.
 */
export async function askStyle(): Promise<string | undefined> {
    const tags = answer(
        await p.multiselect({
            message: 'Visual style - pick any tags (space toggles, Enter goes on; none = the first run chooses from the story)',
            options: STYLE_TAGS.map(tag => ({value: tag, label: tag})),
            required: false,
        }),
    )
    const more = answer(await p.text({message: 'More style words, comma-separated (optional)', placeholder: 'e.g. rain-soaked 35mm, film noir'}))
    return styleLine(tags, more ?? '') || undefined
}

const unquote = (path: string) => path.trim().replace(/^(["'])(.*)\1$/, '$2')

/**
 * People and places set before the story (#1252) - the questions of --character / --location: one of the library, or a picture
 * of your own, with a description or none (the vision model writes it on the first run). `was`: the answers before, asked again.
 */
export async function askInitCast(library: string, was: Required<InitCast> = {characters: [], locations: []}): Promise<Required<InitCast>> {
    const cast: Required<InitCast> = {characters: [], locations: []}
    const before = [...was.characters, ...was.locations]
    if (before.length && answer(await p.confirm({message: `Keep ${before.map(e => e.name).join(', ')}, set before?`})))
        Object.assign(cast, {characters: [...was.characters], locations: [...was.locations]})
    while (true) {
        const kind = answer(
            await p.select({
                message: 'Set a person or a place before the story? The story is told around them.',
                options: [
                    {value: 'done', label: cast.characters.length + cast.locations.length ? 'No more' : 'No - the story invents its cast'},
                    {value: 'character', label: 'A person'},
                    {value: 'location', label: 'A place'},
                ],
            }),
        )
        if (kind === 'done') return cast
        const section = kind === 'character' ? cast.characters : cast.locations
        const assets = libraryIds(library, kind)
        const from = assets.length
            ? answer(
                  await p.select({
                      message: 'From',
                      options: [
                          {value: 'library', label: 'The library'},
                          {value: 'picture', label: 'A picture of mine'},
                      ],
                  }),
              )
            : 'picture'
        const source =
            from === 'library'
                ? `library:${answer(await p.select({message: `The ${kind} of the library`, options: assets.map(id => ({value: id, label: id}))}))}`
                : unquote(
                      answer(
                          await p.text({
                              message: 'The picture (a path)',
                              validate: value => (value?.trim() && existsSync(unquote(value)) ? undefined : 'no such file'),
                          }),
                      ),
                  )
        const name = answer(
            await p.text({
                message: kind === 'character' ? 'Their name in the story' : 'The name of the place',
                validate: value => {
                    const text = value?.trim() ?? ''
                    if (!text || !toSlug(text)) return 'required'
                    if (text.includes('=')) return 'no "=" in a name'
                    if (section.some(e => toSlug(e.name) === toSlug(text))) return 'set already'
                },
            }),
        ).trim()
        const description =
            from === 'picture'
                ? answer(await p.text({message: 'What it shows (optional - empty: the vision model writes it on the first run)'}))?.trim()
                : undefined
        section.push({name, source, ...(description ? {description} : {})})
    }
}

/** The people and places in a line, for a summary. */
export const initCastLine = (cast: Required<InitCast>) =>
    [...cast.characters, ...cast.locations].map(e => `${e.name} (${e.source.startsWith('library:') ? e.source : 'picture'})`).join(', ') ||
    'none - the story invents its cast'

/**
 * Clack has no multiline prompt - reads plain lines until two in a row are empty, after the current clack prompt
 * closed. A single empty line doesn't end it: lyrics, stories and screenplays routinely have blank lines in them.
 */
export async function multiline(label: string): Promise<string> {
    log.prompt(styles.muted(`  ${label} - end with two empty lines (press Enter twice when done):`))
    const rl = createInterface({input: process.stdin})
    const lines: string[] = []
    let blankStreak = 0
    for await (const line of rl) {
        if (line === '') {
            blankStreak++
            if (blankStreak >= 2 && lines.length) break
        } else {
            blankStreak = 0
        }
        lines.push(line)
    }
    rl.close()
    while (lines.length && lines.at(-1) === '') lines.pop()
    return lines.join('\n').trim()
}

export async function askResolution(label: string): Promise<Resolution> {
    const mode = answer(
        await p.select({
            message: label,
            options: [
                {value: 'default', label: 'Workflow default', hint: 'default'},
                {value: 'megapixels', label: 'Megapixels (e.g. 1.1)'},
                {value: 'fixed', label: 'Fixed size (WIDTHxHEIGHT)'},
            ],
        }),
    )
    if (mode === 'default') return -1
    if (mode === 'megapixels')
        return Number(answer(await p.text({message: 'Megapixels', placeholder: '1.1', validate: v => (Number(v) > 0 ? undefined : 'a positive number')})))
    return answer(
        await p.text({message: 'Size', placeholder: '1920x1088', validate: v => (v && /^\d+x\d+$/.test(v) ? undefined : 'e.g. 1920x1088')}),
    ) as `${number}x${number}`
}

// workflows in comfy/workflows/ that are not picked for a project's pictures or clips: the film pipeline's own and the helpers
const NOT_A_PROJECT_WORKFLOW = /-film|interpolate|upscale|refine|sequence-to-sheet|song/

/** The workflows init offers for the pictures or the clips: any file name in comfy/workflows/ but the film pipeline's and the helpers - a workflow of your own is found by "video" in its name, everything else is a picture workflow. */
export const projectWorkflows = (names: string[], kind: 'image' | 'video'): string[] =>
    names.filter(n => !NOT_A_PROJECT_WORKFLOW.test(n) && n.includes('video') === (kind === 'video'))
