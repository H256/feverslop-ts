import {existsSync} from 'node:fs'
import {basename, join} from 'node:path'
import {renderAll, warnFixedSeed} from '../batch.ts'
import type {RenderConfig} from '../config.ts'
import {pictureSeed} from '../film/pictures.ts'
import {log, styles} from '../log.ts'
import {hasOwnAnchor, installOwnPicture, ownPictureTarget} from '../own-picture.ts'
import {renameHeld} from '../previous-output.ts'
import {askJson} from '../llm.ts'
import {pictureStyleLine, pictureStylePrompt, restylePrompt} from '../prompts.ts'
import {pinnedSidecar} from '../provenance.ts'
import {namedPictures, type PictureJob, pinEditedPicture, putAwayPicture, type Renderer} from '../render.ts'
import {pictureEstimate} from '../render-state.ts'

// --render=images for both pipelines (#1149): the pictures named in --only (all without it), again with --again, from an edited
// prompt with --picture-prompt, your own with --picture-anchor. The music video and the film had a copy each.

/** What the run asked of its pictures. */
export type PictureAsk = {
    again: boolean
    'new-anchor': boolean
    restyle?: boolean
    'picture-prompt'?: string
    'picture-anchor'?: string
}

export type PictureRun = {
    dir: string
    config: Pick<RenderConfig, 'sequenceSheets' | 'sequenceWorkflow' | 'imageWorkflow' | 'imageResolution' | 'seed'>
    servers: string[]
    render: Set<string>
    only: Set<string>
    args: PictureAsk
    // the look brief: what --restyle draws the pictures in
    look?: string
    // the style the pictures are drawn again in, from the look (an LLM call; a test answers it)
    pictureStyle?: (look: string) => Promise<string>
}

/** A picture with `baseId` is another look of that character: drawn after it, with its seed - that keeps the face. */
export async function renderPictures(renderer: Renderer, pictures: (PictureJob & {baseId?: string})[], run: PictureRun) {
    const {dir, config, servers, render, only, args, look} = run
    log.step('Pictures', `${pictures.length}${config.sequenceSheets ? styles.muted(' (multi-angle reference sheets)') : ''}`)
    const named = namedPictures(pictures, only, args.again && !render.has('videos'))
    // an edited prompt: this one picture, from these words, kept as it is from then on
    const edited = args['picture-prompt'] ? await Bun.file(args['picture-prompt']).text() : undefined
    if (edited !== undefined && named.length !== 1) throw new Error('--picture-prompt goes with one picture in --only')
    const chosen = edited === undefined ? named : named.map(p => ({...p, prompt: edited}))
    // --restyle (#1228): each anchor drawn again in the look first, while it is still in place - it goes in as the anchor below
    const restyled = new Map<string, string>()
    if (args.restyle) {
        if (!look) throw new Error('--restyle needs the look of the project - plan up to the look first')
        const style = (await (run.pictureStyle ?? (async (l: string) => pictureStyleLine(await askJson(pictureStylePrompt(l)))))(look)).trim()
        log.step('Style', styles.muted(style))
        for (const picture of chosen) {
            const anchor = join(dir, ownPictureTarget(picture, config.sequenceSheets))
            if (!existsSync(anchor)) {
                log.warn(`${picture.id}: no picture to draw again yet - it is rendered from its prompt, in the look`)
                continue
            }
            const target = `${anchor}.restyled.png`
            await renderer.restylePicture(picture, anchor, restylePrompt(picture.kind, style), target)
            restyled.set(picture.id, target)
        }
    }
    // --again always comes with --only (lib/run-options.ts): it is about the pictures among them
    if (args.again && pictures.some(p => only.has(p.id))) {
        warnFixedSeed(config.seed)
        // a new anchor for an edited prompt - but the user's own anchor stays, its prompt is a note (lib/own-picture.ts)
        const newAnchor = (picture: PictureJob) =>
            args['new-anchor'] ||
            !!args['picture-anchor'] ||
            restyled.has(picture.id) ||
            (edited !== undefined && !hasOwnAnchor(picture, dir, config.sequenceSheets))
        for (const picture of chosen)
            log.step('Again', `${picture.id} ${styles.muted(`- the old one is in ${putAwayPicture(picture, dir, config, newAnchor(picture))}`)}`)
    }
    if (args['picture-anchor'])
        log.step(
            'Own',
            `${chosen[0]!.id} ${styles.muted(`- your picture is ${await installOwnPicture(chosen[0]!, dir, config.sequenceSheets, args['picture-anchor'])}`)}`,
        )
    for (const picture of chosen) {
        const drawn = restyled.get(picture.id)
        if (!drawn) continue
        const anchor = join(dir, ownPictureTarget(picture, config.sequenceSheets))
        renameHeld(drawn, anchor)
        // kept as it is from then on, like the user's own: its prompt is a note, the look is what it was drawn in
        await Bun.write(
            `${anchor}.json`,
            JSON.stringify({...pinnedSidecar(`drawn again in the project's look from the picture before`), restyledIn: look}, null, 2),
        )
        log.step('Restyled', `${picture.id} ${styles.muted(`- ${basename(anchor)} drawn again in the look, its sheet next`)}`)
    }
    const todo = chosen.filter(p => !existsSync(join(dir, p.file)))
    log.step('Estimate', styles.muted(await pictureEstimate(todo.length, config, servers)))
    const renderOne = (picture: PictureJob) =>
        config.sequenceSheets && picture.kind !== 'prop' ? renderer.renderSequenceSheet(picture) : renderer.renderPicture(picture)
    await renderAll(
        chosen.filter(p => !p.baseId),
        renderOne,
    )
    await renderAll(
        chosen.filter(p => p.baseId),
        p => renderOne({...p, seed: pictureSeed(dir, p.baseId!)}),
    )
    if (edited !== undefined) pinEditedPicture(chosen[0]!, dir, edited)
}
