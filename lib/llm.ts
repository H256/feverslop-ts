import {OpenAI} from 'openai/client'
import type {ResponseCreateParamsStreaming, ResponseStreamEvent} from 'openai/resources/responses/responses'
import {currentStep, readTimings, recordTiming} from './timings.ts'
import {nameService} from './service-error.ts'
import {predictLlmSeconds} from './predict.ts'
import {countWords, failRun, formatDuration, formatRate, log, showsDetails, startSpinner, styles, suffix} from './log.ts'
import {THINKING_STEPS, type Thinking, type VisionSettings} from './settings.ts'

export type LlmSettings = {url?: string; apiKey?: string; model?: string; parallel?: number; vision?: VisionSettings}

// One server and model the calls go to: the text one, and the one a call with pictures goes to - the same, unless
// llm.vision names another server or model (a text server without a vision projector). Connected on first use.
type Endpoint = {
    url?: string
    apiKey?: string
    model?: string
    // "Model" or "Vision model" in the log
    label: string
    client?: OpenAI
    modelId?: Promise<string>
    // what the server says the model is, beyond its id - the reasoning adapters match on it (see modelNames)
    modelName?: string
    // whether the server takes a JSON schema on Chat Completions (see openChat)
    chatSchema?: boolean
    // false once the server answered the Responses API with 404 - it only has Chat Completions (see fetchAndDisplayResponse)
    responses?: boolean
    // checked once, on the first call with a picture
    vision?: Promise<void>
}

let settings: LlmSettings = {}
let text: Endpoint = {label: 'Model'}
let vision: Endpoint = text
let endsRun = false

/**
 * The server cannot be asked at all - none is configured, or it does not answer (refused, reset, timed out). Not a bad answer:
 * asking again or going on with a fallback helps nothing, so a pipeline run ends on it (#815).
 */
export class LlmUnavailableError extends Error {}

/** What a transport failure of a call comes to, undefined for everything else (a bad answer, a refusal with a status). */
function unavailable(e: unknown, endpoint: Endpoint): LlmUnavailableError | undefined {
    if (e instanceof LlmUnavailableError) return e
    if (!(e instanceof OpenAI.APIConnectionError)) return undefined
    // the system's word for it (ECONNREFUSED, ETIMEDOUT) where there is one: the runtime's sentence helps nobody
    const code = (e.cause as {code?: unknown} | undefined)?.code
    const cause = typeof code === 'string' && code ? code : e.cause instanceof Error && e.cause.message ? e.cause.message : e.message
    const setup = endpoint === text ? 'bun run setup llm' : 'bun run setup vision'
    return new LlmUnavailableError(
        `The LLM server ${endpoint.url} does not answer (${cause}) - start it or wait until it has loaded its model, then repeat the command: finished steps are kept. Another server: ${setup}`,
    )
}

/**
 * Sets the server for the following calls - the connection itself is made on the first call. `endsRun`: a server that cannot be
 * asked ends the process as a failed run, whoever catches the error of the call - the pipelines, whose steps otherwise take a
 * fallback for every element of a step in turn and report the run as done.
 */
export function configureLlm(llm: LlmSettings, options: {endsRun?: boolean} = {}) {
    endsRun = !!options.endsRun
    settings = llm
    text = {url: llm.url, apiKey: llm.apiKey, model: llm.model, label: 'Model'}
    const v = llm.vision
    // only a model: the text server (and its key) with another model
    vision =
        v?.url || v?.model || v?.apiKey
            ? {
                  url: v.url ?? llm.url,
                  apiKey: v.url ? v.apiKey : (v.apiKey ?? llm.apiKey),
                  model: v.model ?? (v.url ? undefined : llm.model),
                  label: 'Vision model',
              }
            : text
}

// local servers ignore the key, but the OpenAI client needs one
const newClient = (url: string, apiKey?: string, timeout?: number) =>
    new OpenAI({baseURL: url, apiKey: apiKey || 'none', ...(timeout ? {timeout, maxRetries: 0} : {})})

function getClient(endpoint: Endpoint = text) {
    if (!endpoint.url) throw new LlmUnavailableError('No LLM server configured - run: bun run setup llm (or set FEVERSLOP_LLM_URL, or pass --llm-url)')
    return (endpoint.client ??= newClient(endpoint.url, endpoint.apiKey))
}

/** The model ids on a server - used by the setup and to check the configured model. */
export async function listModels(url: string, apiKey?: string, timeout?: number) {
    const ids: string[] = []
    for await (const model of newClient(url, apiKey, timeout).models.list()) ids.push(model.id)
    return ids
}

// resolved on first use, so a fully cached project runs without the server - once, also when the first calls run at once
function getModelId(endpoint: Endpoint = text) {
    endpoint.modelId ??= resolveModelId(endpoint).catch(e => {
        endpoint.modelId = undefined
        throw e
    })
    return endpoint.modelId
}

/**
 * The names a server gives a model, its id first. The id can be an alias - Strata serves "Qwen3.8-Flash-Next IQ3_S" as
 * "iq3_s" - and the model itself is then in meta.label (Strata), checkpoint (Lemonade) or root (vLLM). Only to know the
 * model by: the calls name it by its id.
 */
export function modelNames(model: {id: string} & Record<string, unknown>): string {
    const meta = model.meta as {label?: unknown} | undefined
    return [model.id, meta?.label, model.checkpoint, model.root].filter((n): n is string => typeof n === 'string' && n !== '').join(' ')
}

async function resolveModelId(endpoint: Endpoint) {
    const client = getClient(endpoint)
    const ids: string[] = []
    const names = new Map<string, string>()
    // asked once, without the client's own retries: a server that is not there is said at once
    for await (const model of client.models.list({maxRetries: 0})) {
        ids.push(model.id)
        names.set(model.id, modelNames(model as unknown as {id: string} & Record<string, unknown>))
    }
    const list = ids.join(', ') || 'none'
    const setup = endpoint === text ? 'bun run setup llm-model' : 'bun run setup vision'
    let id: string
    if (endpoint.model) {
        if (!ids.includes(endpoint.model))
            throw new Error(`The LLM server ${endpoint.url} has no model "${endpoint.model}" (it has: ${list}) - pick one with: ${setup}`)
        id = endpoint.model
    } else if (ids.length === 1) {
        id = ids[0]!
    } else if (!ids.length) {
        throw new Error(`The LLM server ${endpoint.url} lists no models - load one on the server`)
    } else {
        throw new Error(`Several models on ${endpoint.url} (${list}) - pick one with: ${setup}`)
    }
    const parallel = endpoint === text && (settings.parallel ?? 1) > 1 ? `, up to ${settings.parallel} calls at once` : ''
    endpoint.modelName = names.get(id)
    log.step(endpoint.label, `${styles.name(id)} ${styles.muted(`on ${endpoint.url}${parallel}`)}`)
    return id
}

/**
 * Whether a model takes pictures, as far as the server tells: llama.cpp (/props: the modalities of the loaded model, in
 * router mode of the one asked for), Ollama (/api/show: its capabilities), LM Studio (/api/v0/models: vlm or llm).
 * undefined when the server tells nothing (vLLM, a proxy) - the call then simply tries.
 */
export async function takesPictures(url: string, model: string, apiKey?: string, timeoutMs = 5000): Promise<boolean | undefined> {
    const root = url.replace(/\/v1$/, '')
    const auth: Record<string, string> = apiKey ? {Authorization: `Bearer ${apiKey}`} : {}
    const get = async (path: string, init: RequestInit = {}) => {
        try {
            const response = await fetch(`${root}${path}`, {
                ...init,
                headers: {...auth, ...(init.headers as Record<string, string>)},
                signal: AbortSignal.timeout(timeoutMs),
            })
            return response.ok ? ((await response.json()) as Record<string, unknown>) : undefined
        } catch {
            return undefined
        }
    }
    const props = (await get(`/props?model=${encodeURIComponent(model)}`)) as {modalities?: {vision?: unknown}} | undefined
    if (typeof props?.modalities?.vision === 'boolean') return props.modalities.vision
    const show = (await get('/api/show', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({model})})) as
        {capabilities?: unknown} | undefined
    if (Array.isArray(show?.capabilities)) return show.capabilities.includes('vision')
    const lmStudio = (await get(`/api/v0/models/${encodeURIComponent(model)}`)) as {type?: unknown} | undefined
    if (lmStudio?.type === 'vlm') return true
    if (lmStudio?.type === 'llm') return false
    return undefined
}

// what to do about a model that takes no pictures - another one, or the text model's own vision projector
const visionHint = (endpoint: Endpoint) =>
    endpoint === text
        ? 'name a vision model for pictures: bun run setup vision (or FEVERSLOP_VISION_URL / FEVERSLOP_VISION_MODEL), or load the model with its vision projector (llama-server --mmproj)'
        : 'pick another: bun run setup vision'

/**
 * Can pictures be read - known for sure? A vision model of its own is set (bun run setup vision), or the server says the text
 * model takes pictures. Unknown counts as no: a server that drops the picture lets a text model answer from the words alone,
 * and it makes up what it would have seen.
 */
export async function picturesReadable(): Promise<boolean> {
    if (vision !== text) return true
    if (!text.url) return false
    try {
        return (await takesPictures(text.url, await getModelId(text), text.apiKey)) === true
    } catch {
        return false
    }
}

/** Before the first picture goes to the endpoint: a model the server says takes none stops here, with what to do. */
function checkVision(endpoint: Endpoint) {
    endpoint.vision ??= (async () => {
        const id = await getModelId(endpoint)
        if ((await takesPictures(endpoint.url!, id, endpoint.apiKey)) === false)
            throw new Error(`${id} on ${endpoint.url} takes no pictures - ${visionHint(endpoint)}`)
    })().catch(e => {
        endpoint.vision = undefined
        throw e
    })
    return endpoint.vision
}

/**
 * Runs `run` for every item, as many at once as the server takes (llm.parallel, default 1 = one after the other) - for
 * calls that don't depend on each other. The results are in the order of the items.
 */
export async function llmMap<T, R>(items: T[], run: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length)
    let next = 0
    const worker = async () => {
        while (next < items.length) {
            const i = next++
            results[i] = await run(items[i]!, i)
        }
    }
    await Promise.all(Array.from({length: Math.min(Math.max(1, settings.parallel ?? 1), items.length)}, worker))
    return results
}

// none: no thinking at all, for a call that only picks or copies (a view number, a phrase out of a description) - for a
// model that cannot switch it off, it is low
export type ReasoningStrength = 'none' | 'low' | 'medium' | 'high' | 'xhigh'

let thinkingBySteps: Thinking = {}
/** A project's thinking per step (config.json `llm.thinking`) for the calls of this run. */
export function configureThinking(thinking: Thinking | undefined) {
    thinkingBySteps = thinking ?? {}
}
/** The level a call is sent with: its own, unless the step's setting says otherwise ("default" keeps the call's own). */
export function thinkingFor(thinking: Thinking, step: string | undefined, own: ReasoningStrength): ReasoningStrength {
    const named = (THINKING_STEPS as readonly string[]).includes(step ?? '') ? (step as keyof Thinking) : 'other'
    const set = thinking[named]
    return !set || set === 'default'
        ? (STEP_DEFAULTS[named] ?? (named === 'other' ? OTHER_DEFAULTS[step ?? ''] : undefined) ?? own)
        : set === 'off'
          ? 'none'
          : set
}
// steps of "other" that think off too (#1250): looks, descriptions and layouts of a 10-character project on a 27B 11.1 -> 1.2
// min, the same fields filled and as detailed; 4 of 15 look calls had thought until the limit and been asked again
const OTHER_DEFAULTS: Record<string, ReasoningStrength> = {
    characterLooks: 'none',
    characterDescriptions: 'none',
    locationDescriptions: 'none',
    locationLayouts: 'none',
}
// the planning steps think off unless a project says otherwise (#1250): the shots ~9x faster on a 35B model and judged as
// good or better; beats and blocking on a 27B 6.0 -> 0.8 and 7.8 -> 0.9 min for 21 beats, the beats more varied and closer
// to the song, the blocking as complete
const STEP_DEFAULTS: Partial<Record<keyof Thinking, ReasoningStrength>> = {shotMoments: 'none', beats: 'none', blocking: 'none'}

// Models control their thinking differently - the first matching entry wins,
// everything else gets the standard `reasoning.effort` field.
const reasoningAdapters: {
    match: RegExp
    apply: (p: ResponseCreateParamsStreaming, level: ReasoningStrength) => ResponseCreateParamsStreaming
}[] = [
    // Muse Glimmer reads its reasoning effort from the system prompt
    {
        match: /muse/i,
        apply: (p, level) => ({...p, instructions: `Reasoning strength: ${level === 'none' ? 'low' : level}\n\n${p.instructions ?? ''}`}),
    },
    // Qwen 3.8 reads reasoning_effort from chat_template_kwargs, but only while enable_thinking is also true -
    // thinking is off by default, so reasoning_effort alone is silently ignored (no thinking at all, any level); strata
    // ignores chat_template_kwargs on the Responses API and thought ~6,000 tokens per blocking beat - reasoning.effort none stops it
    {
        match: /qwen3\.8/i,
        apply: (p, level) =>
            ({
                ...p,
                ...(level === 'none'
                    ? {chat_template_kwargs: {enable_thinking: false}, reasoning: {effort: 'none' as const}}
                    : {chat_template_kwargs: {enable_thinking: true, reasoning_effort: level}}),
            }) as ResponseCreateParamsStreaming,
    },
    // Qwen4 reads low, high and xhigh from its template. Map medium down to low for existing project settings.
    {
        match: /qwen[- ]?4\b/i,
        apply: (p, level) =>
            ({
                ...p,
                chat_template_kwargs: level === 'none' ? {enable_thinking: false} : {reasoning_effort: level === 'medium' ? 'low' : level},
            }) as ResponseCreateParamsStreaming,
    },
    // The other Qwen 3 models think by default and take no level: reasoning_effort low and high came out the same with
    // Qwen3.6-35B-A3B on llama.cpp (~330 tokens of thinking for a one-number question) - only enable_thinking switches it
    // off, on the Chat Completions and the Responses API alike
    // Gemma 4 the same: reasoning_effort "low" turns its thinking ON (2,360 characters for a two-shot question), only
    // enable_thinking false keeps it off (#1258)
    {
        match: /qwen3|gemma/i,
        apply: (p, level) =>
            level === 'none' ? ({...p, chat_template_kwargs: {enable_thinking: false}} as ResponseCreateParamsStreaming) : {...p, reasoning: {effort: level}},
    },
]

// name: what the model is known by (modelNames) - its id, unless the server tells more
export function applyReasoning(prompt: ResponseCreateParamsStreaming, level: ReasoningStrength, name = prompt.model ?? '') {
    const adapter = reasoningAdapters.find(a => a.match.test(name))
    return adapter ? adapter.apply(prompt, level) : {...prompt, reasoning: {effort: level === 'none' ? ('low' as const) : level}}
}

// A JSON schema the answer must follow - the server then constrains the decoding to it, so the JSON cannot break. The
// Responses API of llama.cpp ignores text.format without a word; its Chat Completions API honours response_format (also
// with reasoning), so an answer with a schema is asked there. A server that refuses it is asked the plain way for the rest
// of the run, and the answer is read and repaired as before.
export type JsonSchema = Record<string, unknown>

export async function fetchAndDisplayResponse(
    prompt: ResponseCreateParamsStreaming,
    reasoning: ReasoningStrength = 'low',
    schema?: JsonSchema,
    label?: string,
    endpoint: Endpoint = text,
) {
    // the project's thinking for this step (#1258), and over it the benchmark switch for the whole process (#1250)
    reasoning = thinkingFor(thinkingBySteps, currentStep(), reasoning)
    if (process.env.FEVERSLOP_REASONING === 'none') reasoning = 'none'
    let thinking = ''
    let answer = ''
    let usage: ResponseUsage | undefined
    // the first streamed text: before it the server reads the prompt (prefill), after it the model writes (decode)
    let firstAt: number | undefined
    let incomplete: string | undefined
    // a stream that ends without a terminal event was cut off by the connection or the server - what came before is not an answer
    let finished = false
    // the names the server gave belong to its own model - a prompt that names one is matched by that name alone
    prompt = prompt.model ? applyReasoning(prompt, reasoning) : applyReasoning({...prompt, model: await getModelId(endpoint)}, reasoning, endpoint.modelName)
    const started = Date.now()
    const expected = predictLlmSeconds(readTimings(), prompt.model ?? '', currentStep())

    const stopSpinner = startSpinner(() => {
        if (answer) return `${styles.answer('writing')} ${styles.muted(`${countWords(answer)} words`)}`
        if (thinking) return `${styles.thinking('thinking')} ${styles.muted(`${countWords(thinking)} words`)}`
        return styles.muted(`waiting for model${expected ? ` (usually ~${formatDuration(expected * 1000)})` : ''}`)
    })
    try {
        let chat = schema && endpoint.chatSchema !== false ? await openChat(endpoint, prompt, schema) : undefined
        let events: AsyncIterable<ResponseStreamEvent> | undefined
        if (!chat && endpoint.responses === false) chat = await openChat(endpoint, prompt)
        else if (!chat)
            try {
                events = await getClient(endpoint).responses.create(prompt)
            } catch (e) {
                // a server with Chat Completions only (a proxy in front of the model) does not know /responses
                if ((e as {status?: number}).status !== 404) throw e
                endpoint.responses = false
                log.warn('the LLM server has no Responses API (404) - using Chat Completions for the rest of the run')
                chat = await openChat(endpoint, prompt)
            }
        if (chat)
            for await (const chunk of chat) {
                const delta = chunk.choices[0]?.delta as {content?: string | null; reasoning_content?: string | null; reasoning?: string | null} | undefined
                thinking += delta?.reasoning_content ?? delta?.reasoning ?? ''
                answer += delta?.content ?? ''
                if (!firstAt && (thinking || answer)) firstAt = Date.now()
                const reason = chunk.choices[0]?.finish_reason
                if (reason) {
                    finished = true
                    if (reason === 'length') incomplete = 'max_output_tokens'
                }
                if (chunk.usage)
                    usage = {
                        input_tokens: chunk.usage.prompt_tokens,
                        output_tokens: chunk.usage.completion_tokens,
                        input_tokens_details: {cached_tokens: chunk.usage.prompt_tokens_details?.cached_tokens},
                        output_tokens_details: {reasoning_tokens: chunk.usage.completion_tokens_details?.reasoning_tokens},
                    }
            }
        else if (events)
            for await (const event of events) {
                switch (event.type) {
                    case 'response.reasoning_text.delta':
                    case 'response.reasoning_summary_text.delta':
                        thinking += event.delta
                        firstAt ??= Date.now()
                        break
                    case 'response.output_text.delta':
                        answer += event.delta
                        firstAt ??= Date.now()
                        break
                    case 'response.completed':
                        finished = true
                        usage = event.response.usage
                        break
                    case 'response.incomplete':
                        finished = true
                        usage = event.response.usage
                        incomplete = event.response.incomplete_details?.reason ?? 'unknown reason'
                        break
                    case 'response.failed':
                        throw new Error(
                            `the LLM server reported a failed response: ${event.response.error?.message ?? event.response.error?.code ?? 'no reason given'}`,
                        )
                    case 'error':
                        throw new Error(event.message)
                    // the other events of the stream (audio, tool calls, output items) say nothing a text answer needs
                    default:
                        break
                }
            }
    } catch (e) {
        keepCall(endpoint, prompt, {started, firstAt, label, reasoning}, usage, thinking, 'failed', e instanceof Error ? e.name : 'error')
        throw e
    } finally {
        stopSpinner()
    }
    const took = Date.now() - started
    const outputTokens = usage?.output_tokens
    if (!finished) {
        keepCall(endpoint, prompt, {started, firstAt, label, reasoning}, usage, thinking, 'failed', 'no-end')
        throw new Error('the LLM stream ended without a completed or incomplete event - the answer is not complete')
    }
    log.step(
        'Done',
        (label ? `${styles.name(label)} ` : '') +
            styles.muted(
                `${countWords(thinking)} words thinking (${reasoning}), ${countWords(answer)} words answer${outputTokens ? `, ${outputTokens} of ${prompt.max_output_tokens} tokens` : ''} · ${suffix(formatDuration(took), formatRate(outputTokens, took))}`,
            ),
    )
    // llama.cpp reports a cut-off answer as "completed" - all tokens used up means cut off, too
    const limit = prompt.max_output_tokens
    const truncated = incomplete === 'max_output_tokens' || (!!limit && outputTokens !== undefined && outputTokens >= limit)
    // a cut-off or empty answer is asked for again (ask) - the call is kept as a retry, its tokens were spent all the same
    keepCall(
        endpoint,
        prompt,
        {started, firstAt, label, reasoning},
        usage,
        thinking,
        truncated ? 'retry' : answer.trim() ? undefined : 'retry',
        truncated ? 'truncated' : answer.trim() ? undefined : 'empty',
    )
    if (truncated) throw new TruncatedError(limit ?? 0)
    if (incomplete) log.warn(`the answer is incomplete: ${incomplete}`)
    return {thinking, answer}
}

/**
 * The same request on the Chat Completions API, with the schema as response_format - undefined (and the plain way for the
 * rest of the run) when the server refuses it. Without a schema, errors are thrown.
 */
async function openChat(endpoint: Endpoint, prompt: ResponseCreateParamsStreaming, schema?: JsonSchema) {
    const extra = prompt as ResponseCreateParamsStreaming & {chat_template_kwargs?: unknown}
    try {
        const stream = await getClient(endpoint).chat.completions.create({
            model: prompt.model!,
            messages: [
                ...(prompt.instructions ? [{role: 'system' as const, content: prompt.instructions}] : []),
                {role: 'user' as const, content: chatContent(prompt.input)},
            ],
            ...(prompt.max_output_tokens ? {max_tokens: prompt.max_output_tokens} : {}),
            ...(typeof prompt.temperature === 'number' ? {temperature: prompt.temperature} : {}),
            ...(prompt.reasoning?.effort ? {reasoning_effort: prompt.reasoning.effort as 'low'} : {}),
            ...(extra.chat_template_kwargs ? {chat_template_kwargs: extra.chat_template_kwargs} : {}),
            ...(schema ? {response_format: {type: 'json_schema', json_schema: {name: 'answer', strict: true, schema}}} : {}),
            stream: true,
            stream_options: {include_usage: true},
        } as Parameters<OpenAI['chat']['completions']['create']>[0] & {stream: true})
        if (schema) endpoint.chatSchema = true
        return stream
    } catch (e) {
        if (!schema) throw e
        const status = (e as {status?: number}).status
        if (endpoint.chatSchema === true || !status || status >= 500) throw e
        endpoint.chatSchema = false
        log.warn(`the LLM server does not take a JSON schema (${status}) - asking without one for the rest of the run`)
        return undefined
    }
}

type ResponseUsage = {
    input_tokens?: number
    output_tokens?: number
    input_tokens_details?: {cached_tokens?: number}
    output_tokens_details?: {reasoning_tokens?: number}
}

/** Keeps one call in the central timings: durations and the token numbers the endpoint reported - nothing is estimated, and no text. */
function keepCall(
    endpoint: Endpoint,
    prompt: ResponseCreateParamsStreaming,
    {started, firstAt, label, reasoning}: {started: number; firstAt?: number; label?: string; reasoning: ReasoningStrength},
    usage: ResponseUsage | undefined,
    thinking: string,
    outcome?: 'retry' | 'failed',
    reason?: string,
) {
    const ms = Date.now() - started
    const tokensPerSecond = usage?.output_tokens && ms > 0 ? Math.round((usage.output_tokens / (ms / 1000)) * 10) / 10 : undefined
    const host = endpoint.url ? new URL(endpoint.url).host : undefined
    recordTiming({
        kind: 'llm',
        name: prompt.model ?? '',
        seconds: Math.round(ms / 100) / 10,
        ...(currentStep() ? {step: currentStep()} : {}),
        ...(label ? {label} : {}),
        reasoning,
        ...(firstAt ? {firstTokenSeconds: Math.round((firstAt - started) / 100) / 10} : {}),
        ...(outcome ? {outcome, reason} : {}),
        ...(host ? {endpoint: host} : {}),
        ...(usage?.input_tokens !== undefined ? {promptTokens: usage.input_tokens} : {}),
        ...(prompt.instructions ? {instructionChars: prompt.instructions.length} : {}),
        ...(usage?.output_tokens !== undefined ? {completionTokens: usage.output_tokens} : {}),
        ...(usage?.output_tokens_details?.reasoning_tokens !== undefined ? {reasoningTokens: usage.output_tokens_details.reasoning_tokens} : {}),
        ...(usage?.input_tokens_details?.cached_tokens !== undefined ? {cachedTokens: usage.input_tokens_details.cached_tokens} : {}),
        ...(thinking ? {thinkingWords: countWords(thinking)} : {}),
        ...(tokensPerSecond ? {tokensPerSecond} : {}),
    })
}

/** The model hit max_output_tokens - thinking and answer together - before the answer was finished. */
export class TruncatedError extends Error {
    constructor(readonly maxTokens: number) {
        super(`the answer was cut off at max_output_tokens (${maxTokens}) - thinking and answer share that limit`)
    }
}

export type AskOptions = {
    instructions: string
    input: string
    maxTokens?: number
    reasoning?: ReasoningStrength
    /** The sampling temperature of this call; without it the server's own default decides. Lower is steadier - for JSON and line formats. */
    temperature?: number
    // data URLs (e.g. "data:image/png;base64,...") - only for a vision-capable model; see tools/replace-character.ts
    images?: string[]
    // askJson only: the shape of the answer - the server keeps the decoding to it (see fetchAndDisplayResponse)
    schema?: JsonSchema
    // what the call is for ("beat-03 · shots 5-8") - in the log, where calls running at once cannot be told apart otherwise
    label?: string
}

/** The model finished every attempt without writing an answer - it only thought. */
export class EmptyAnswerError extends Error {
    constructor(readonly attempts: number) {
        super(`the model gave no answer in ${attempts} attempts, it only thought - try a lower reasoning effort or another model (bun run setup llm-model)`)
    }
}

const emptyAnswerNote = '\n\nKeep your thinking short and then write the answer itself - an empty answer is not acceptable.'

export async function ask({instructions, input, maxTokens = 8192, reasoning = 'low', temperature, images, schema, label}: AskOptions) {
    const of = label ? `${label}: ` : ''
    const requestInput = images?.length
        ? [
              {
                  role: 'user' as const,
                  content: [
                      {type: 'input_text' as const, text: input},
                      ...images.map(image_url => ({type: 'input_image' as const, image_url, detail: 'auto' as const})),
                  ],
              },
          ]
        : input
    // pictures go to the vision model - checked first, so a text-only model says so instead of failing somewhere
    const endpoint = images?.length ? vision : text
    if (images?.length) await checkVision(endpoint)
    // A cut-off answer is useless (half a JSON), an empty one even more so - the model spent everything on thinking, which
    // varies a lot from run to run, and a small quant can loop in its thinking - more room at the same effort only
    // lets it loop longer. So the second try already has the prompt rewritten (think briefly, then answer) with a low
    // reasoning effort, and the last try gets even more room.
    // how much the model is told before the input (#825): with -v or --show=<step>, per call
    if (showsDetails(currentStep() ?? ''))
        log.line(`  ${of}instructions ${instructions.length.toLocaleString('en')} characters, input ${input.length.toLocaleString('en')}`)
    const retryLevel: ReasoningStrength = reasoning === 'none' ? 'none' : 'low'
    const attempts = [
        {limit: maxTokens, level: reasoning, note: ''},
        {limit: maxTokens * 2, level: retryLevel, note: emptyAnswerNote},
        {limit: maxTokens * 4, level: retryLevel, note: emptyAnswerNote},
    ]
    for (const [i, {limit, level, note}] of attempts.entries()) {
        try {
            const {answer} = await fetchAndDisplayResponse(
                {
                    max_output_tokens: limit,
                    input: requestInput,
                    instructions: instructions + note,
                    stream: true,
                    ...(temperature !== undefined ? {temperature} : {}),
                },
                level,
                schema,
                label,
                endpoint,
            )
            if (answer.trim()) return answer.trim()
            if (i === attempts.length - 1) throw new EmptyAnswerError(attempts.length)
            log.warn(
                `${of}empty answer - the model only thought - asking again with ${attempts[i + 1]!.limit}${attempts[i + 1]!.note ? ' and a shorter-thinking prompt' : ''}`,
            )
        } catch (e) {
            const gone = unavailable(e, endpoint)
            if (gone) {
                if (endsRun) failRun(gone)
                throw gone
            }
            // a server that could not tell beforehand refuses the picture now (llama.cpp without --mmproj: "image input is not supported")
            if (images?.length && /image|vision|mmproj|multimodal/i.test((e as Error).message)) {
                throw new Error(`${await getModelId(endpoint)} on ${endpoint.url} took no picture (${(e as Error).message}) - ${visionHint(endpoint)}`)
            }
            // only the first cut-off gets a second chance - after that the answer is too long for the model, not just unlucky
            if (!(e instanceof TruncatedError) || i !== 0)
                throw nameService(e, `LLM ${endpoint.url}, ${[currentStep(), label].filter(Boolean).join(' ') || 'a call'}`, endpoint.url)
            log.warn(`${of}${e.message} - asking again with ${attempts[1]!.limit} and a shorter-thinking prompt`)
        }
    }
    throw new Error('unreachable')
}

// Local models often put a raw newline/tab inside a JSON string (e.g. multi-line lyrics) instead of the \n escape -
// technically invalid JSON, so JSON.parse rejects it with "Unterminated string". Escaping control characters found
// inside string literals (tracking quotes/backslashes so it doesn't touch the JSON's own structural whitespace)
// fixes that without needing a smarter parser.
function escapeControlCharsInStrings(text: string): string {
    let out = ''
    let inString = false
    let escaped = false
    for (const ch of text) {
        if (!inString) {
            out += ch
            if (ch === '"') inString = true
            continue
        }
        if (escaped) {
            out += ch
            escaped = false
        } else if (ch === '\\') {
            out += ch
            escaped = true
        } else if (ch === '"') {
            out += ch
            inString = false
        } else if (ch === '\n') {
            out += '\\n'
        } else if (ch === '\r') {
            out += '\\r'
        } else if (ch === '\t') {
            out += '\\t'
        } else {
            out += ch
        }
    }
    return out
}

// Long answers sometimes lose or mix up closing brackets - e.g. ..."}} or ..."]]} instead of ..."]}} at the end of the
// last array, with everything before it complete. Closing what is still open, by type, repairs that: a closer that
// doesn't match the innermost open bracket first closes the ones the model forgot (or, if that kind isn't open at all,
// is taken as the innermost one), and at the end the rest is closed. A closer that would close the whole answer while it goes on
// (a comma and more after it: ..."}}, "shots": [...] where the "ends" object had been closed already) is one too many and is left out.
// Strings are tracked (as in escapeControlCharsInStrings) so brackets inside text are left alone.
export function closeOpenBrackets(text: string): string {
    const open: string[] = []
    let out = ''
    let inString = false
    let escaped = false
    for (const [i, ch] of [...text].entries()) {
        if (inString) {
            if (escaped) escaped = false
            else if (ch === '\\') escaped = true
            else if (ch === '"') inString = false
        } else if (ch === '"') {
            inString = true
        } else if (ch === '{' || ch === '[') {
            open.push(ch === '{' ? '}' : ']')
        } else if (ch === '}' || ch === ']') {
            if (open.length === 1 && open[0] === ch && /^\s*,/.test(text.slice(i + 1))) continue
            if (open.includes(ch)) {
                while (open.at(-1) !== ch) out += open.pop()
                open.pop()
            } else if (open.length > 0) {
                // wrong kind, e.g. ..."]]} instead of ..."]}}: it stands for the innermost open bracket
                out += open.pop()
                continue
            }
        }
        out += ch
    }
    return out + (inString ? '"' : '') + open.reverse().join('')
}

// End (exclusive) of the first complete top-level value starting at `start`, or -1 if it never closes. Strings are
// tracked as in closeOpenBrackets, so brackets in the prose after the JSON are not taken for part of it.
function firstValueEnd(text: string, start: number): number {
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < text.length; i++) {
        const ch = text[i]!
        if (inString) {
            if (escaped) escaped = false
            else if (ch === '\\') escaped = true
            else if (ch === '"') inString = false
        } else if (ch === '"') {
            inString = true
        } else if (ch === '{' || ch === '[') {
            depth++
        } else if ((ch === '}' || ch === ']') && --depth === 0) {
            return i + 1
        }
    }
    return -1
}

// Models like to wrap JSON in ```json fences or add a sentence around it
export async function askJson<T>(options: AskOptions): Promise<T> {
    const answer = await ask(options)
    const start = Math.max(answer.search(/[{[]/), 0)
    // candidates, best first: the first complete value (prose with a bracket after it is left out); up to the last
    // closer (a bracket mix-up the repair can fix); everything from the start (a cut-off answer - the repair closes
    // what is still open)
    const lastCloser = Math.max(answer.lastIndexOf('}'), answer.lastIndexOf(']'))
    const first = firstValueEnd(answer, start)
    const candidates = [
        ...new Set([
            ...(first > 0 ? [answer.slice(start, first)] : []),
            ...(lastCloser >= start ? [answer.slice(start, lastCloser + 1)] : []),
            answer.slice(start).replace(/\s*```\s*$/, ''),
        ]),
    ].map(escapeControlCharsInStrings)
    let error: unknown
    for (const json of candidates) {
        try {
            return JSON.parse(json)
        } catch (e) {
            error ??= e
        }
        try {
            const repaired = JSON.parse(closeOpenBrackets(json))
            log.warn('the answer lacked a closing bracket - closed it')
            return repaired
        } catch {}
    }
    log.box('Unparsable answer', answer)
    throw new Error(`LLM did not answer with valid JSON: ${(error as Error).message}`)
}

// the one user message of ask() - text, or text and pictures - as Chat Completions content
function chatContent(input: ResponseCreateParamsStreaming['input']) {
    if (typeof input === 'string' || !input) return input as string
    const parts = (input[0] as {content: {type: string; text?: string; image_url?: string}[]}).content
    return parts.map(part =>
        part.type === 'input_text' ? {type: 'text' as const, text: part.text!} : {type: 'image_url' as const, image_url: {url: part.image_url!}},
    )
}
