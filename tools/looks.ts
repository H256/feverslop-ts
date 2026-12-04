import {cli} from '../lib/cli.ts'
// The looks there are (#1277): shipped and your own, the workflows each was seen to hold on, and one preview picture per look,
// made on your ComfyUI servers into the library.
// usage: bun run looks [--json] | preview [<look>…] | tested <look> <workflow>
import {copyFileSync, existsSync, mkdirSync, mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {defaults} from '../lib/config.ts'
import {libraryDir} from '../lib/library.ts'
import {jsonOutput, log, styles} from '../lib/log.ts'
import {allLooks, markTested, previewFile} from '../lib/looks.ts'
import {removeHeld} from '../lib/previous-output.ts'
import {Renderer} from '../lib/render.ts'
import {loadSettings} from '../lib/settings.ts'
cli('looks')

const usage = 'usage: bun run looks [--json] | preview [<look>…] | tested <look> <workflow>'
const [command, ...rest] = Bun.argv.slice(2).filter(a => a !== '--json')
const library = await libraryDir()
const looks = allLooks(library)

if (!command) {
    if (jsonOutput()) log.json(looks.map(look => ({...look, preview: existsSync(previewFile(library, look.id))})))
    else
        for (const look of looks)
            log.line(
                `${styles.name(look.id.padEnd(16))} ${look.group.padEnd(10)} ${look.name} ${styles.muted(look.testedOn.length ? `- tested on ${look.testedOn.join(', ')}` : '- not tested on any workflow yet')}`,
            )
} else if (command === 'tested') {
    const [id, workflow] = rest
    if (!id || !workflow) log.usageError('tested: which look, on which workflow', usage)
    await markTested(id!, workflow!).catch((e: Error) => log.usageError(e.message, usage))
    log.success(`${id} noted as holding on ${workflow}`)
} else if (command === 'preview') {
    const unknown = rest.filter(id => !looks.some(l => l.id === id))
    if (unknown.length) log.usageError(`no look "${unknown[0]}"`, usage)
    // the ones asked for are made again, without a name those that have none yet
    const wanted = rest.length ? looks.filter(l => rest.includes(l.id)) : looks.filter(l => !existsSync(previewFile(library, l.id)))
    if (!wanted.length) {
        log.success('every look has its preview')
        process.exit(0)
    }
    const work = mkdtempSync(join(tmpdir(), 'looks-'))
    try {
        using renderer = new Renderer('looks', work, {...defaults, imageResolution: 0.4}, (await loadSettings()).comfy)
        for (const look of wanted) {
            const file = `assets/locations/${look.id}.png`
            await renderer.renderPicture({
                kind: 'location',
                id: look.id,
                name: look.name,
                file,
                // the same scene in every look, so the tiles are told apart by the look alone
                prompt: `${look.style}. ${look.framing} A person in a long coat stands in an open doorway at the end of a day, looking toward the viewer, the room behind them.`,
                description: look.name,
                seed: 1277,
            })
            const target = previewFile(library, look.id)
            mkdirSync(dirname(target), {recursive: true})
            copyFileSync(join(work, file), target)
            log.step('Preview', target)
        }
    } finally {
        removeHeld(work)
    }
} else log.usageError(`"${command}": preview or tested`, usage)
