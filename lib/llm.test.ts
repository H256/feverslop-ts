import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {applyReasoning, ask, askJson, configureLlm, EmptyAnswerError, modelNames, thinkingFor, TruncatedError} from './llm.ts'
import {llmProblem} from './config.ts'

// A fake server that speaks the part of the OpenAI Responses API the pipelines use (model list, a streamed answer), so ask() and askJson() are
// tested with their retries - cut-off and empty answers - without a language model.
type Reply = {text: string; outputTokens?: number; incomplete?: boolean; failed?: boolean; noEnd?: boolean}
let replies: Reply[] = []
const requests: {max_output_tokens: number; instructions: string; temperature?: number}[] = []
let server: ReturnType<typeof Bun.serve>

const sse = (events: object[]) => events.map(e => `event: ${(e as {type: string}).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const path = new URL(req.url).pathname
            if (path.endsWith('/models')) return Response.json({object: 'list', data: [{id: 'fake-model', object: 'model', created: 0, owned_by: 'test'}]})
            const body = (await req.json()) as {max_output_tokens: number; instructions: string; temperature?: number}
            requests.push({max_output_tokens: body.max_output_tokens, instructions: body.instructions, temperature: body.temperature})
            const reply = replies.shift() ?? {text: ''}
            const response = {
                id: 'r',
                object: 'response',
                created_at: 0,
                model: 'fake-model',
                output: [],
                usage: {input_tokens: 1, output_tokens: reply.outputTokens ?? reply.text.length, total_tokens: 1},
            }
            const events: object[] = [
                ...(reply.text ? [{type: 'response.output_text.delta', delta: reply.text, sequence_number: 1}] : []),
                ...(reply.noEnd
                    ? []
                    : [
                          reply.failed
                              ? {
                                    type: 'response.failed',
                                    response: {...response, status: 'failed', error: {code: 'server_error', message: 'boom'}},
                                    sequence_number: 2,
                                }
                              : reply.incomplete
                                ? {
                                      type: 'response.incomplete',
                                      response: {...response, status: 'incomplete', incomplete_details: {reason: 'max_output_tokens'}},
                                      sequence_number: 2,
                                  }
                                : {type: 'response.completed', response: {...response, status: 'completed'}, sequence_number: 2},
                      ]),
            ]
            return new Response(sse(events), {headers: {'content-type': 'text/event-stream'}})
        },
    })
    configureLlm({url: `http://localhost:${server.port}/v1`})
})
afterAll(() => server.stop(true))

const run = async <T>(list: Reply[], fn: () => Promise<T>) => {
    replies = [...list]
    requests.length = 0
    return fn()
}

describe('ask', () => {
    test('a temperature is sent when the call has one, and not otherwise (#998)', async () => {
        await run([{text: 'a'}], () => ask({instructions: 'i', input: 'x', maxTokens: 100, temperature: 0.2}))
        expect(requests[0]!.temperature).toBe(0.2)
        await run([{text: 'a'}], () => ask({instructions: 'i', input: 'x', maxTokens: 100}))
        expect(requests[0]!.temperature).toBeUndefined()
    })
    test('returns the answer, trimmed', async () => {
        expect(await run([{text: '  hello \n'}], () => ask({instructions: 'i', input: 'x', maxTokens: 100}))).toBe('hello')
    })
    test('a cut-off answer is asked again once with twice the room', async () => {
        const answer = await run([{text: '{"a":', incomplete: true}, {text: 'done'}], () => ask({instructions: 'i', input: 'x', maxTokens: 100}))
        expect(answer).toBe('done')
        expect(requests.map(r => r.max_output_tokens)).toEqual([100, 200])
    })
    test('a second cut-off is an error, not a loop', async () => {
        const result = run([{text: 'a', incomplete: true}, {text: 'b', incomplete: true}, {text: 'never'}], () =>
            ask({instructions: 'i', input: 'x', maxTokens: 100}),
        )
        await expect(result).rejects.toBeInstanceOf(TruncatedError)
        expect(requests).toHaveLength(2)
    })
    test('an empty answer is asked again - the second time with a prompt that asks for short thinking', async () => {
        const answer = await run([{text: ''}, {text: 'finally'}], () => ask({instructions: 'i', input: 'x', maxTokens: 100}))
        expect(answer).toBe('finally')
        expect(requests.map(r => r.max_output_tokens)).toEqual([100, 200])
        expect(requests[1]!.instructions).toContain('Keep your thinking short')
        expect(requests[0]!.instructions).not.toContain('Keep your thinking short')
    })
    test('a failed response is an error even when text came before it', async () => {
        await expect(run([{text: '{"valid":true}', failed: true}], () => ask({instructions: 'i', input: 'x'}))).rejects.toThrow('boom')
        expect(requests).toHaveLength(1)
    })
    test('a stream without a terminal event is an error', async () => {
        await expect(run([{text: 'half', noEnd: true}], () => ask({instructions: 'i', input: 'x'}))).rejects.toThrow('without a completed')
    })
    test('three empty answers are an error', async () => {
        await expect(run([{text: ''}, {text: ''}, {text: ''}], () => ask({instructions: 'i', input: 'x', maxTokens: 100}))).rejects.toBeInstanceOf(
            EmptyAnswerError,
        )
    })
})

describe('askJson', () => {
    test('takes the JSON out of a fenced answer with a sentence around it', async () => {
        const answer = await run([{text: 'Here you go:\n```json\n{"a": [1, 2], "b": "x"}\n```\nDone.'}], () =>
            askJson<{a: number[]; b: string}>({instructions: 'i', input: 'x'}),
        )
        expect(answer).toEqual({a: [1, 2], b: 'x'})
    })
    test('a raw newline inside a string is escaped', async () => {
        const answer = await run([{text: '{"lyrics": "line one\nline two"}'}], () => askJson<{lyrics: string}>({instructions: 'i', input: 'x'}))
        expect(answer.lyrics).toBe('line one\nline two')
    })
    test('a missing closing bracket is closed', async () => {
        const answer = await run([{text: '{"a": [{"b": 1}'}], () => askJson<{a: {b: number}[]}>({instructions: 'i', input: 'x'}))
        expect(answer.a[0]!.b).toBe(1)
    })
    test('an answer that is not JSON at all is an error', async () => {
        await expect(run([{text: '{"a": nope}'}], () => askJson({instructions: 'i', input: 'x'}))).rejects.toThrow(/valid JSON/)
    })
})

describe('applyReasoning', () => {
    const prompt = (model: string) => ({model, input: 'x', stream: true as const})
    test('none switches the thinking of a Qwen 3 model off - it takes no level', () => {
        expect(applyReasoning(prompt('Qwen3.6-35B-A3B-MTP-GGUF-UD-Q4_K_XL'), 'none')).toMatchObject({chat_template_kwargs: {enable_thinking: false}})
        expect(applyReasoning(prompt('Qwen3.6-35B-A3B'), 'none')).not.toHaveProperty('reasoning')
        expect(applyReasoning(prompt('Qwen3.6-35B-A3B'), 'medium')).toMatchObject({reasoning: {effort: 'medium'}})
        // Gemma 4 thinks on reasoning_effort "low" - off is enable_thinking false, never a low effort (#1258)
        expect(applyReasoning(prompt('gemma-4-E4B-it-GGUF-Q4_K_M'), 'none')).toMatchObject({chat_template_kwargs: {enable_thinking: false}})
        expect(applyReasoning(prompt('gemma-4-E4B-it-GGUF-Q4_K_M'), 'none')).not.toHaveProperty('reasoning')
        expect(applyReasoning(prompt('Qwen3.6-35B-A3B'), 'medium')).not.toHaveProperty('chat_template_kwargs')
    })
    test('Qwen 3.8 keeps its level, and none switches it off', () => {
        expect(applyReasoning(prompt('qwen3.8-30b'), 'low')).toMatchObject({chat_template_kwargs: {enable_thinking: true, reasoning_effort: 'low'}})
        expect(applyReasoning(prompt('qwen3.8-30b'), 'none')).toMatchObject({chat_template_kwargs: {enable_thinking: false}})
    })
    test('Qwen4 uses its chat template and maps medium to low', () => {
        const qwen4 = prompt('Qwen4-35B-A3B-GGUF')
        expect(applyReasoning(qwen4, 'none')).toMatchObject({chat_template_kwargs: {enable_thinking: false}})
        expect(applyReasoning(qwen4, 'none')).not.toHaveProperty('reasoning')
        expect(applyReasoning(qwen4, 'medium')).toMatchObject({chat_template_kwargs: {reasoning_effort: 'low'}})
        for (const effort of ['low', 'high', 'xhigh'] as const)
            expect(applyReasoning(qwen4, effort)).toMatchObject({chat_template_kwargs: {reasoning_effort: effort}})
    })
    test('a project can select xhigh for a planning step', () => {
        expect(llmProblem({thinking: {beats: 'xhigh'}})).toBeUndefined()
    })
    test('Gemma switches it off for none, a model that cannot thinks at low (#1258)', () => {
        expect(applyReasoning(prompt('gemma-4-26b'), 'none')).toMatchObject({chat_template_kwargs: {enable_thinking: false}})
        expect(applyReasoning(prompt('muse-glimmer'), 'none').instructions).toContain('Reasoning strength: low')
    })
})

describe('the model behind an alias', () => {
    test('the names of a model: its id, and what the server says it is', () => {
        // Strata: an alias as the id, the model in meta.label
        expect(modelNames({id: 'iq3_s', meta: {label: 'Qwen3.8-Flash-Next IQ3_S', aliases: ['iq3_s']}})).toBe('iq3_s Qwen3.8-Flash-Next IQ3_S')
        // Lemonade: the checkpoint; vLLM: the folder it was loaded from
        expect(modelNames({id: 'Gemma-4-26B-A4B-it-GGUF', checkpoint: 'unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_M'})).toBe(
            'Gemma-4-26B-A4B-it-GGUF unsloth/gemma-4-26B-A4B-it-GGUF:UD-Q4_K_M',
        )
        expect(modelNames({id: 'Qwen3.8-27B', root: '/models/Qwen3.8-27B-awq', parent: null})).toBe('Qwen3.8-27B /models/Qwen3.8-27B-awq')
        expect(modelNames({id: 'fake-model'})).toBe('fake-model')
    })
    test('the reasoning follows the name, the call keeps the id', () => {
        const prompt = {model: 'iq3_s', input: 'x', stream: true as const}
        expect(applyReasoning(prompt, 'none')).toMatchObject({reasoning: {effort: 'low'}})
        expect(applyReasoning(prompt, 'none', 'iq3_s Qwen3.8-Flash-Next IQ3_S')).toMatchObject({model: 'iq3_s', chat_template_kwargs: {enable_thinking: false}})
    })
    test('a server that serves Qwen 3.8 as "iq3_s" gets its thinking switched off for none', async () => {
        const bodies: Record<string, unknown>[] = []
        const strata = Bun.serve({
            port: 0,
            async fetch(req) {
                if (new URL(req.url).pathname.endsWith('/models'))
                    return Response.json({
                        object: 'list',
                        data: [{id: 'iq3_s', object: 'model', owned_by: 'strata', meta: {label: 'Qwen3.8-Flash-Next IQ3_S', aliases: ['iq3_s']}}],
                    })
                bodies.push((await req.json()) as Record<string, unknown>)
                const response = {
                    id: 'r',
                    object: 'response',
                    created_at: 0,
                    model: 'iq3_s',
                    output: [],
                    usage: {input_tokens: 1, output_tokens: 1, total_tokens: 2},
                }
                return new Response(
                    sse([
                        {type: 'response.output_text.delta', delta: 'ok', sequence_number: 1},
                        {type: 'response.completed', response: {...response, status: 'completed'}, sequence_number: 2},
                    ]),
                    {headers: {'content-type': 'text/event-stream'}},
                )
            },
        })
        try {
            configureLlm({url: `http://localhost:${strata.port}/v1`})
            expect(await ask({instructions: 'i', input: 'x', reasoning: 'none'})).toBe('ok')
            expect(bodies[0]).toMatchObject({model: 'iq3_s', chat_template_kwargs: {enable_thinking: false}})
            // strata reads only this on the Responses API - chat_template_kwargs is ignored there
            expect(bodies[0]).toMatchObject({reasoning: {effort: 'none'}})
        } finally {
            configureLlm({url: `http://localhost:${server.port}/v1`})
            void strata.stop(true)
        }
    })
})

describe('thinking per planning step (#1258)', () => {
    test("a step set in the project sends its calls with that level; default and unset keep the call's own, the shots, beats and blocking think off by default (#1250)", () => {
        const thinking = {shotMoments: 'off', beats: 'high', other: 'low'} as const
        expect(thinkingFor(thinking, 'shotMoments', 'medium')).toBe('none')
        expect(thinkingFor(thinking, 'beats', 'none')).toBe('high')
        expect(thinkingFor({shotMoments: 'default'}, 'shotMoments', 'medium')).toBe('none')
        expect(thinkingFor({}, 'shotMoments', 'low')).toBe('none')
        expect(thinkingFor({shotMoments: 'low'}, 'shotMoments', 'medium')).toBe('low')
        expect(thinkingFor({}, 'blocking', 'low')).toBe('none')
        expect(thinkingFor({}, 'beats', 'medium')).toBe('none')
        expect(thinkingFor({}, 'shotViews', 'low')).toBe('low')
        // a step without a setting of its own, and a call outside any step, take "other"
        expect(thinkingFor(thinking, 'characterLooks', 'medium')).toBe('low')
        expect(thinkingFor(thinking, undefined, 'medium')).toBe('low')
        expect(thinkingFor({shotMoments: 'off'}, 'shotViews', 'medium')).toBe('medium')
        // the looks, descriptions and layouts think off unless "other" is set; the rest of "other" keeps its own level
        expect(thinkingFor({}, 'characterLooks', 'low')).toBe('none')
        expect(thinkingFor({}, 'locationLayouts', 'low')).toBe('none')
        expect(thinkingFor({}, 'story', 'low')).toBe('low')
    })
})
