import {cli} from '../lib/cli.ts'
import {log} from '../lib/log.ts'
// Sets up the LLM server, the ComfyUI servers and the transcription - writes the global settings file (see the README, section "Setup").
// usage: bun run setup [llm | llm-model | vision | comfy | whisper | show]
//        bun run setup llm --url= [--key= | --key-file=PATH | --key-env=NAME] [--model=] [--parallel=] · vision --url= [--key=] [--model=] | --off · comfy --add=URL [--name=] [--token=] | --remove=NAME · show --json
//        (by options nothing is asked, #827)
import * as p from '@clack/prompts'
import {existsSync, readFileSync} from 'node:fs'
import {listModels, takesPictures} from '../lib/llm.ts'
import {styles} from '../lib/log.ts'
import {answer as wizardAnswer} from '../lib/wizard.ts'
import {changeSettings, givesSetup, SETUP_OPTIONS, type SetupOptions, settingsView} from '../lib/setup-options.ts'
import {
    type ComfyEntry,
    type ComfyServer,
    defaultComfy,
    describeDevices,
    loadSettings,
    loadWhisperSettings,
    maskSecret,
    normalizeUrl,
    parseComfyEntries,
    probeComfy,
    readSettingsFile,
    saveSettings,
    type SettingsFile,
    settingsPath,
    type Source,
    whisperProblem,
    type WhisperSettings,
} from '../lib/settings.ts'
cli('setup')

const commands = {
    all: 'everything below but whisper, in order',
    llm: 'the LLM server: URL, API key and model',
    'llm-model': 'only the model of the configured LLM server',
    vision: 'the model that describes pictures: another model or server, or the text model',
    render: 'the render servers, ComfyUI and wan2gp: add, remove, test',
    comfy: 'the same as render (its name before wan2gp servers, #1204)',
    whisper: 'the transcription of the vocals stem: model, beams, temperatures',
    show: 'the effective settings and where each comes from',
}
const command = (Bun.argv[2] ?? 'all') as keyof typeof commands
if (!(command in commands)) {
    log.error(
        `usage: bun run setup [${Object.keys(commands)
            .filter(c => c !== 'all')
            .join(' | ')}]\n`,
    )
    for (const [name, what] of Object.entries(commands)) log.error(`  ${(name === 'all' ? '(none)' : name).padEnd(10)} ${what}`)
    process.exit(1)
}

// the effective settings as data, the keys masked: for a script and the workspace
if (command === 'show' && Bun.argv.includes('--json')) {
    log.json(await settingsView())
    process.exit(0)
}
if (command === 'show') {
    await show()
    process.exit(0)
}
// by options, nothing asked (#827): a script, the workspace
{
    const option = (name: string) => Bun.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
    // a key or token on the command line is in the shell history and the process list: --key-file=PATH or --key-env=NAME give it
    // from a file or the environment instead (#1003)
    const secret = (name: string): string | undefined => {
        const file = option(`${name}-file`)
        if (file !== undefined) {
            if (!existsSync(file)) log.usageError(`--${name}-file: no file ${file}`, 'usage: bun run setup llm --url= [--key-file=PATH]')
            return readFileSync(file, 'utf8').trim()
        }
        const variable = option(`${name}-env`)
        if (variable !== undefined) {
            const value = process.env[variable]
            if (value === undefined)
                log.usageError(`--${name}-env: the environment variable ${variable} is not set`, 'usage: bun run setup llm --url= [--key-env=NAME]')
            return value
        }
        return option(name)
    }
    const options: SetupOptions = {
        ...(Object.fromEntries(
            SETUP_OPTIONS.flatMap(name => {
                const value = name === 'key' || name === 'token' || name === 'companion-token' ? secret(name) : option(name)
                return value === undefined ? [] : [[name, value]]
            }),
        ) as Record<string, string>),
        ...(Bun.argv.includes('--off') ? {off: true} : {}),
    }
    if (givesSetup(options)) {
        try {
            const {file: next, said} = changeSettings(await readSettingsFile(), command, options)
            await saveSettings(next)
            for (const line of said) log.step('Saved', line)
            // what the LLM server says to it - not a reason to refuse: it may be started later
            if (command === 'llm' && next.llm?.url) {
                const ids = await listModels(next.llm.url, next.llm.apiKey, 15_000).catch((e: Error) => e)
                if (ids instanceof Error) log.warn(`${next.llm.url} does not answer (${ids.message}) - saved all the same`)
                else if (next.llm.model && !ids.includes(next.llm.model))
                    log.warn(`${next.llm.url} has no model "${next.llm.model}" - it has ${ids.join(', ') || 'none'}`)
                else log.step('Server', `${ids.length} model(s)`)
            }
            log.output(settingsPath())
            process.exit(0)
        } catch (e) {
            log.usageError(
                (e as Error).message,
                'usage: bun run setup llm --url= [--key=] [--model=] [--parallel=] | vision --url= [--model=] | --off | render --add=URL [--name=] [--token=] [--engine=wan2gp] | --remove=NAME',
            )
        }
    }
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
    printWithoutTerminal()
    process.exit(1)
}

const file = await readSettingsFile()
log.section(`feverslop-ts setup ${styles.muted(settingsPath())}`)
if (command === 'all' || command === 'llm') await setupLlm()
if (command === 'llm-model') await setupModel()
if (command === 'all' || command === 'vision') await setupVision()
if (command === 'all' || command === 'render' || command === 'comfy') await setupComfy()
if (command === 'whisper') await setupWhisper()
log.success('Done - see the result with: bun run setup show')

// cancelled with Ctrl+C / Esc: stop without saving the current part
function answer<T>(value: T) {
    return wizardAnswer(value, 'Cancelled - nothing more saved')
}

async function save(what: string) {
    await saveSettings(file)
    log.success(`Saved ${what} to ${settingsPath()}`)
}

function validateUrl(value?: string) {
    try {
        normalizeUrl(value ?? '', 'URL')
    } catch (e) {
        return (e as Error).message.replace(/^URL: /, '')
    }
}

/** Lists the models - null when the server doesn't answer. */
async function fetchModels(url: string, apiKey?: string) {
    const spinner = p.spinner()
    spinner.start(`Connecting to ${url}`)
    try {
        const ids = await listModels(url, apiKey, 15_000)
        spinner.stop(`${url}: ${ids.length} model(s)`)
        return ids
    } catch (e) {
        spinner.error(`${url}: ${(e as Error).message}`)
        return null
    }
}

async function selectModel(ids: string[], current?: string) {
    if (!ids.length) {
        log.warn('The server lists no models - load one, then run: bun run setup llm-model')
        return undefined
    }
    return answer(
        await p.select({
            message: 'Model',
            options: ids.map(id => ({value: id, ...(id === current ? {hint: 'current'} : {})})),
            initialValue: ids.includes(current ?? '') ? current : ids[0],
            maxItems: 12,
        }),
    )
}

async function setupLlm() {
    log.info('LLM server - any OpenAI-compatible server with the Responses API')
    const url = normalizeUrl(
        answer(
            await p.text({
                message: 'URL (with /v1)',
                placeholder: 'http://localhost:8080/v1',
                initialValue: file.llm?.url ?? '',
                validate: validateUrl,
            }),
        ),
        'URL',
    )
    const current = file.llm?.apiKey
    const typed =
        answer(
            await p.password({
                message: current ? `API key - empty keeps ${maskSecret(current)}, "-" removes it` : 'API key - empty if the server needs none',
            }),
        ) ?? ''
    const apiKey = typed === '-' ? undefined : typed || current

    const ids = await fetchModels(url, apiKey)
    let model = file.llm?.model
    if (ids) {
        model = await selectModel(ids, model)
    } else if (!answer(await p.confirm({message: 'The server does not answer - save anyway?', initialValue: false}))) {
        return log.info('LLM settings unchanged')
    }
    file.llm = {
        url,
        ...(apiKey ? {apiKey} : {}),
        ...(model ? {model} : {}),
        ...(file.llm?.parallel ? {parallel: file.llm.parallel} : {}),
        ...(file.llm?.vision ? {vision: file.llm.vision} : {}),
    }
    await save('the LLM server')
}

async function setupModel() {
    // the effective server - it may come from an env var
    const {llm, sources} = await loadSettings()
    if (!llm.url) {
        log.error('No LLM server configured - run: bun run setup llm')
        process.exit(1)
    }
    if (sources.llmModel === 'env') log.warn('FEVERSLOP_LLM_MODEL is set - it overrides the model saved here')
    const ids = await fetchModels(llm.url, llm.apiKey)
    if (!ids) process.exit(1)
    const model = await selectModel(ids, llm.model)
    if (!model) return
    file.llm = {...file.llm, model}
    await save(`the model ${model}`)
}

async function setupVision() {
    log.info('Vision model - describes pictures (replace-character, import-asset, create-asset); for a text server without a vision projector')
    if (process.env.FEVERSLOP_VISION_URL || process.env.FEVERSLOP_VISION_MODEL)
        log.warn('FEVERSLOP_VISION_URL / FEVERSLOP_VISION_MODEL is set - it overrides what is saved here')
    // the effective text server - it may come from an env var
    const {llm} = await loadSettings()
    const current = file.llm?.vision
    const where = answer(
        await p.select({
            message: 'Pictures are described by',
            options: [
                {value: 'text', label: 'The text model', hint: llm.model ?? "the server's only model"},
                ...(llm.url ? [{value: 'same', label: 'Another model on the text server', hint: llm.url}] : []),
                {value: 'other', label: 'A model on another server'},
            ],
            initialValue: current?.url ? 'other' : current?.model && llm.url ? 'same' : 'text',
        }),
    )
    if (where === 'text') {
        if (file.llm?.vision) {
            delete file.llm.vision
            await save('no vision model - the text model describes pictures')
        }
        const ids = llm.model ? [llm.model] : llm.url ? await fetchModels(llm.url, llm.apiKey) : null
        if (llm.url && ids?.length === 1) await reportVision(llm.url, ids[0]!, llm.apiKey)
        return
    }
    let url = llm.url!
    let apiKey = llm.apiKey
    if (where === 'other') {
        url = normalizeUrl(
            answer(
                await p.text({
                    message: 'URL (with /v1)',
                    placeholder: 'http://localhost:8081/v1',
                    initialValue: current?.url ?? '',
                    validate: validateUrl,
                }),
            ),
            'URL',
        )
        const typed =
            answer(
                await p.password({
                    message: current?.apiKey
                        ? `API key - empty keeps ${maskSecret(current.apiKey)}, "-" removes it`
                        : 'API key - empty if the server needs none',
                }),
            ) ?? ''
        apiKey = typed === '-' ? undefined : typed || current?.apiKey
    }
    const ids = await fetchModels(url, apiKey)
    let model = current?.model
    if (ids) {
        model = await selectModel(ids, model)
        if (model) await reportVision(url, model, apiKey)
    } else if (!answer(await p.confirm({message: 'The server does not answer - save anyway?', initialValue: false}))) {
        return log.info('Vision settings unchanged')
    }
    if (where === 'same' && !model) return log.info('Vision settings unchanged')
    file.llm = {...file.llm, vision: where === 'other' ? {url, ...(apiKey ? {apiKey} : {}), ...(model ? {model} : {})} : {model}}
    await save(`the vision model${model ? ` ${model}` : ''}`)
}

/** Says whether the model takes pictures, as far as the server tells (lib/llm.ts takesPictures). */
async function reportVision(url: string, model: string, apiKey?: string) {
    const takes = await takesPictures(url, model, apiKey)
    if (takes === true) log.success(`${model} takes pictures`)
    else if (takes === false) log.warn(`${model} takes no pictures, the server says - describing a picture will fail (llama-server: load it with --mmproj)`)
    else log.info(styles.muted(`${url} does not tell whether ${model} takes pictures - the first picture will show`))
}

async function setupComfy() {
    log.info('ComfyUI servers - pictures and clips are rendered on all of them in parallel')
    if (process.env.FEVERSLOP_COMFY || process.env.COMFY) log.warn('FEVERSLOP_COMFY / COMFY is set - it overrides the servers saved here')
    while (true) {
        const entries = file.comfy ?? []
        const servers = entries.length ? parseComfyEntries(entries, 'comfy') : []
        await showComfyStatus(servers)

        const action = answer(
            await p.select({
                message: 'ComfyUI servers',
                options: [
                    {value: 'add', label: 'Add a server'},
                    ...(servers.length ? [{value: 'remove', label: 'Remove a server'}] : []),
                    {value: 'test', label: 'Test again'},
                    {value: 'done', label: 'Done'},
                ],
                initialValue: servers.length ? 'done' : 'add',
            }),
        )
        if (action === 'done') return
        if (action === 'add') await addComfy(entries)
        if (action === 'remove') {
            const index = answer(
                await p.select({
                    message: 'Remove which server?',
                    options: servers.map((s, i) => ({value: i, label: s.name, hint: s.url})),
                }),
            )
            entries.splice(index, 1)
            if (entries.length) file.comfy = entries
            else delete file.comfy
            await save(`the servers (${servers[index]!.name} removed)`)
        }
    }
}

async function showComfyStatus(servers: ComfyServer[]) {
    if (!servers.length) return log.info(`No servers saved - ${defaultComfy} is used`)
    const spinner = p.spinner()
    spinner.start(`Testing ${servers.length} server(s)`)
    const results = await Promise.all(servers.map(s => probeComfy(s).then(describeDevices, (e: Error) => new Error(e.message))))
    spinner.stop(`${results.filter(r => !(r instanceof Error)).length} of ${servers.length} reachable`)
    const lines = servers.map((s, i) => {
        const result = results[i]!
        const auth = s.credentials ? styles.muted(s.credentials.type === 'basic' ? ' (password)' : ' (token)') : ''
        const engine = s.engine === 'wan2gp' ? styles.muted(' (wan2gp)') : ''
        return `${result instanceof Error ? '✗' : '✓'} ${s.name}  ${styles.muted(s.url)}${engine}${auth}\n    ${result instanceof Error ? `unreachable - ${result.message}` : result}`
    })
    p.note(lines.join('\n'), 'Servers')
}

async function addComfy(entries: ComfyEntry[]) {
    const url = normalizeUrl(
        answer(
            await p.text({
                message: 'URL',
                placeholder: defaultComfy,
                validate: validateUrl,
            }),
        ),
        'URL',
    )
    // what renders there (#1204): ComfyUI, or wan2gp with the FeverSlop bridge plugin (docs/wan2gp.md)
    const engine = answer(
        await p.select({
            message: 'Engine',
            options: [
                {value: 'comfy', label: 'ComfyUI'},
                {value: 'wan2gp', label: 'wan2gp', hint: 'with the bridge plugin: bun run wan2gp install <its folder>'},
            ],
        }),
    )
    const host = new URL(url).host
    const name =
        answer(
            await p.text({
                message: 'Name - shown in the log and used in the client id',
                placeholder: host,
                defaultValue: host,
                validate: value => (!value || /^[\w.:-]+$/.test(value) ? undefined : 'only letters, digits, ".", ":", "_" and "-"'),
            }),
        ) || host
    const auth = answer(
        await p.select({
            message: 'Authentication',
            options: [
                {value: 'none', label: 'None'},
                {value: 'token', label: 'Bearer token'},
                {value: 'basic', label: 'Username and password'},
            ],
        }),
    )
    const entry: Exclude<ComfyEntry, string> = {url, ...(name !== host ? {name} : {}), ...(engine === 'wan2gp' ? {engine: 'wan2gp' as const} : {})}
    if (auth === 'token') entry.token = answer(await p.password({message: 'Token', validate: v => (v ? undefined : 'required')}))
    if (auth === 'basic') {
        entry.username = answer(await p.text({message: 'Username', validate: v => (v ? undefined : 'required')}))
        entry.password = answer(await p.password({message: 'Password', validate: v => (v ? undefined : 'required')}))
    }

    const [server] = parseComfyEntries([entry], 'new server')
    const spinner = p.spinner()
    spinner.start(`Testing ${url}`)
    try {
        spinner.stop(`${server!.name}: ${describeDevices(await probeComfy(server!))}`)
    } catch (e) {
        spinner.error(`${server!.name}: ${(e as Error).message}`)
        if (!answer(await p.confirm({message: 'The server does not answer - save anyway?', initialValue: false}))) return
    }
    // a plain URL stays a plain string in the file
    entries.push(entry.name || entry.token || entry.username || entry.engine ? entry : url)
    file.comfy = entries
    await save(`the server ${server!.name}`)
}

// the presets - the first two are tools/vocals.py's own defaults on a GPU and on a CPU
const whisperPresets: Record<string, {label: string; hint: string; settings?: WhisperSettings}> = {
    auto: {label: 'By device', hint: 'GPU: large-v3, 5 beams - CPU: large-v3-turbo, 2 beams'},
    full: {
        label: 'Best',
        hint: 'large-v3, 5 beams, temperatures 0-1 - a GPU, or a lot of patience',
        settings: {model: 'large-v3', beamSize: 5, temperatures: [0, 0.2, 0.4, 0.6, 0.8, 1]},
    },
    fast: {
        label: 'Fast',
        hint: 'large-v3-turbo, 2 beams, temperatures 0, 0.4, 0.8',
        settings: {model: 'large-v3-turbo', beamSize: 2, temperatures: [0, 0.4, 0.8]},
    },
    custom: {label: 'Custom', hint: 'model, beams and temperatures of your own'},
}

async function setupWhisper() {
    log.info('Transcription - faster-whisper on the vocals stem (tools/vocals.py)')
    if (Object.keys(process.env).some(key => key.startsWith('FEVERSLOP_WHISPER_'))) log.warn('FEVERSLOP_WHISPER_* is set - it overrides what is saved here')
    const current = file.whisper
    const matching = Object.entries(whisperPresets).find(([, preset]) => preset.settings && JSON.stringify(preset.settings) === JSON.stringify(current))?.[0]
    const choice = answer(
        await p.select({
            message: 'Settings',
            options: Object.entries(whisperPresets).map(([value, {label, hint}]) => ({value, label, hint})),
            initialValue: !current ? 'auto' : (matching ?? 'custom'),
        }),
    )
    if (choice === 'auto') {
        if (!current) return log.info('Transcription settings unchanged')
        delete file.whisper
        return save('the transcription settings (by device)')
    }
    let whisper = whisperPresets[choice]!.settings
    if (!whisper) {
        const model = answer(
            await p.text({
                message: 'Model',
                placeholder: 'large-v3-turbo',
                initialValue: current?.model ?? '',
                validate: v => (v?.trim() ? undefined : 'required'),
            }),
        ).trim()
        const beamSize = Number(
            answer(
                await p.text({
                    message: 'Beams - 1 is greedy and fastest',
                    initialValue: String(current?.beamSize ?? 2),
                    validate: v => whisperProblem({beamSize: Number(v)}),
                }),
            ),
        )
        const temperatures = answer(
            await p.text({
                message: 'Temperatures, comma-separated - a failed window is decoded again at each one',
                initialValue: (current?.temperatures ?? [0, 0.4, 0.8]).join(', '),
                validate: v => whisperProblem({temperatures: (v ?? '').split(',').map(Number)}),
            }),
        )
            .split(',')
            .map(Number)
        whisper = {model, beamSize, temperatures}
    }
    file.whisper = whisper
    await save(`the transcription settings (${whisper.model}, ${whisper.beamSize} beams)`)
}

async function show() {
    const path = settingsPath()
    const {llm, comfy, sources} = await loadSettings()
    const source = (s: Source) => styles.muted(`(${s === 'file' ? 'settings file' : s})`)
    log.info(`Settings file: ${path}${existsSync(path) ? '' : styles.muted(' (none yet - run: bun run setup)')}\n`)
    log.info('LLM')
    log.info(`  url      ${llm.url ?? styles.muted('not set')} ${source(sources.llmUrl)}`)
    log.info(`  api key  ${llm.apiKey ? maskSecret(llm.apiKey) : styles.muted('none')} ${source(sources.llmApiKey)}`)
    log.info(`  model    ${llm.model ?? styles.muted("not set - the server's only model")} ${source(sources.llmModel)}`)
    log.info(`  parallel ${llm.parallel} ${styles.muted(llm.parallel > 1 ? 'calls at once' : 'call at a time')} ${source(sources.llmParallel)}`)
    log.info('\nVision (describing pictures)')
    if (!llm.vision) log.info(`  ${styles.muted('the text model')}`)
    else {
        log.info(`  url      ${llm.vision.url ?? styles.muted('the text server')} ${source(sources.visionUrl)}`)
        log.info(`  api key  ${llm.vision.apiKey ? maskSecret(llm.vision.apiKey) : styles.muted('none')} ${source(sources.visionApiKey)}`)
        log.info(`  model    ${llm.vision.model ?? styles.muted("not set - the server's only model")} ${source(sources.visionModel)}`)
    }
    log.info(`\nComfyUI ${source(sources.comfy)}`)
    for (const server of comfy) {
        const auth =
            server.credentials?.type === 'bearer_token'
                ? ` token ${maskSecret(server.credentials.token)}`
                : server.credentials?.type === 'basic'
                  ? ` user ${server.credentials.username}, password ${maskSecret(server.credentials.password)}`
                  : ''
        log.info(`  ${server.name.padEnd(20)} ${server.url}${styles.muted(auth)}`)
    }
    const {whisper, sources: whisperSources} = await loadWhisperSettings()
    log.info('\nTranscription (whisper)')
    log.info(`  model        ${whisper.model ?? styles.muted('by device: large-v3 on a GPU, large-v3-turbo on a CPU')} ${source(whisperSources.model)}`)
    log.info(`  beams        ${whisper.beamSize ?? styles.muted('by device: 5 on a GPU, 2 on a CPU')} ${source(whisperSources.beamSize)}`)
    log.info(
        `  temperatures ${whisper.temperatures?.join(', ') ?? styles.muted('by device: 0-1 in steps of 0.2 on a GPU, 0, 0.4, 0.8 on a CPU')} ${source(whisperSources.temperatures)}`,
    )
    log.info(styles.muted('\nOverrides, lowest first: settings file → project config.json ("llm": {"model": …}) → env vars → flags'))
}

function printWithoutTerminal() {
    const example: SettingsFile = {
        llm: {url: 'http://localhost:8080/v1', apiKey: '…', model: '<model id>', vision: {url: 'http://localhost:8081/v1', model: '<vision model id>'}},
        comfy: [defaultComfy, {url: 'https://gpu2.lan:8188', name: 'gpu2', token: '…'}],
    }
    log.info(`No terminal to ask in - give the values as options (bun run setup llm --url=… --model=…, comfy --add=URL), or set them instead:

  env vars:   FEVERSLOP_LLM_URL=http://localhost:8080/v1
              FEVERSLOP_LLM_API_KEY=…
              FEVERSLOP_LLM_MODEL=<model id>
              FEVERSLOP_LLM_PARALLEL=2     (as many calls at once as the server has slots, default 1)
              FEVERSLOP_VISION_URL=http://localhost:8081/v1   (describing pictures - default: the text server)
              FEVERSLOP_VISION_API_KEY=…
              FEVERSLOP_VISION_MODEL=<vision model id>       (default: the text model)
              FEVERSLOP_COMFY=http://localhost:8188,http://gpu2.lan:8188
              FEVERSLOP_WHISPER_MODEL=large-v3-turbo   (default: large-v3 on a GPU, large-v3-turbo on a CPU)
              FEVERSLOP_WHISPER_BEAM_SIZE=2            (default: 5 on a GPU, 2 on a CPU)
              FEVERSLOP_WHISPER_TEMPERATURES=0,0.4,0.8

  per run:    bun index.ts --llm-url=… --llm-model=… --llm-parallel=2 --comfy=http://a:8188,http://b:8188

  or write ${settingsPath()}:
${JSON.stringify(example, null, 2).replace(/^/gm, '    ')}`)
}
