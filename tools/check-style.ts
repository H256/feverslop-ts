import {cli} from '../lib/cli.ts'
// Are the reference pictures in the project's look (#1228)? Each picture not made from its prompt - from the library, imported,
// your own, kept from before the look changed - is judged by the vision model against the look brief; the answer is kept in
// assets/style-checks.json until the picture or the look changes. Nothing is rendered: what does not match is drawn again with
// bun index.ts <id> --render=images --only=<ids> --again --restyle (bun film.ts for a film), or on the workspace's References page.
// usage: bun run check-style <project-id> [--film]
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {loadProjectConfig} from '../lib/config.ts'
import {loadFilmConfig} from '../lib/film/config.ts'
import {filmDir, filmExists} from '../lib/film/setup.ts'
import {configureLlm} from '../lib/llm.ts'
import {log, styles} from '../lib/log.ts'
import {projectDir, projectExists} from '../lib/project-setup.ts'
import type {PictureJob} from '../lib/render.ts'
import {loadSettings} from '../lib/settings.ts'
import {checkStyles} from '../lib/style-check.ts'
cli('check-style')

const usage = 'usage: bun run check-style <project-id> [--film]'
const args = Bun.argv.slice(2)
const film = args.includes('--film')
const [id] = args.filter(a => !a.startsWith('--'))
if (!id || !(film ? filmExists(id) : projectExists(id))) log.usageError(id ? `${film ? 'films' : 'projects'}/${id} does not exist` : 'which project?', usage)
const dir = film ? filmDir(id!) : projectDir(id!)
const {lookBrief} = (await Bun.file(join(dir, 'project.json')).json()) as {lookBrief?: string}
if (!lookBrief) log.usageError(`no look yet - plan up to the look first`, usage)
// the pictures of the last plan run: output/assets.json of a music video, assets.json of a film
const listed = join(dir, film ? 'assets.json' : join('output', 'assets.json'))
if (!existsSync(listed)) log.usageError(`no pictures planned yet (${listed}) - plan the project first`, usage)
const pictures = (await Bun.file(listed).json()) as PictureJob[]
const config = film ? await loadFilmConfig(dir) : await loadProjectConfig(dir)
configureLlm((await loadSettings({projectModel: config.llm.model})).llm)

log.section('STYLE CHECK - the pictures not made from their prompts, against the look')
const results = await checkStyles(dir, pictures, lookBrief!, config.sequenceSheets)
if (!results.length) log.step('Nothing', styles.muted('every picture is made from its prompt - in the look by construction'))
for (const {id: picture, check, kept} of results)
    log.step(check.matches ? 'In the look' : 'Off-style', `${styles.name(picture)} ${styles.muted(`- ${check.why}${kept ? ' (asked before)' : ''}`)}`)
const off = results.filter(r => !r.check.matches).map(r => r.id)
if (off.length)
    log.step(
        'Next',
        `bun ${film ? 'film.ts' : 'index.ts'} ${id} --render=images --only=${off.join(',')} --again --restyle ${styles.muted('- draws them again in the look')}`,
    )
