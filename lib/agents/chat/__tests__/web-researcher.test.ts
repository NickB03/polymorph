import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream, tool, type UIMessage } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { isSubagentToolName, SUBAGENT_TOOL_NAMES } from '../subagents/names'
import {
  markSubagentStopped,
  STOPPED_BEFORE_FINISHING_NOTE,
  wasSubagentStopped
} from '../subagents/stopped-run'
import {
  createWebResearcherTool,
  WEB_RESEARCHER_MAX_STEPS,
  WEB_RESEARCHER_SYSTEM_PROMPT,
  webResearcherInputSchema
} from '../subagents/web-researcher'

type CreateArgs = Parameters<typeof createWebResearcherTool>[0]

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined }
}

function textChunks(
  text: string,
  pieces: number = 3
): LanguageModelV3StreamPart[] {
  const size = Math.ceil(text.length / pieces)
  const deltas: LanguageModelV3StreamPart[] = []
  for (let i = 0; i < text.length; i += size) {
    deltas.push({
      type: 'text-delta',
      id: 't1',
      delta: text.slice(i, i + size)
    })
  }
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't1' },
    ...deltas,
    { type: 'text-end', id: 't1' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage
    }
  ]
}

function streamingModel(
  chunks: LanguageModelV3StreamPart[],
  chunkDelayInMs: number | null = null
) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks, chunkDelayInMs })
    })
  })
}

function toolCallChunks(
  toolCallId: string,
  toolName: string,
  input: unknown
): LanguageModelV3StreamPart[] {
  return [
    { type: 'stream-start', warnings: [] },
    {
      type: 'tool-call',
      toolCallId,
      toolName,
      input: JSON.stringify(input)
    },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'tool_use' },
      usage
    }
  ]
}

/** A model whose Nth call streams the Nth entry; an Error entry is thrown. */
function sequenceModel(steps: Array<LanguageModelV3StreamPart[] | Error>) {
  let call = 0
  return new MockLanguageModelV3({
    doStream: async () => {
      const step = steps[Math.min(call++, steps.length - 1)]
      if (step instanceof Error) throw step
      return { stream: simulateReadableStream({ chunks: step }) }
    }
  })
}

const failingSearch = tool({
  description: 'search',
  inputSchema: z.object({ query: z.string() }),
  execute: async (): Promise<{ results: never[] }> => {
    throw new Error('search provider down')
  }
})

const stubSearch = tool({
  description: 'search',
  inputSchema: z.object({ query: z.string() }),
  execute: async () => ({ results: [] })
})

const stubFetch = tool({
  description: 'fetch',
  inputSchema: z.object({ url: z.string() }),
  execute: async () => ({ results: [] })
})

function makeTool(
  model: CreateArgs['model'],
  searchTool: unknown = stubSearch,
  {
    fetchTool = stubFetch,
    now
  }: { fetchTool?: unknown; now?: () => number } = {}
) {
  return createWebResearcherTool({
    searchTool: searchTool as CreateArgs['searchTool'],
    fetchTool: fetchTool as CreateArgs['fetchTool'],
    model,
    now
  })
}

type ExecuteOptions = Parameters<
  NonNullable<ReturnType<typeof makeTool>['execute']>
>[1]

const ctx: ExecuteOptions = {
  toolCallId: 'call-1',
  messages: [],
  context: {}
}

async function collectAll<T>(result: unknown): Promise<T[]> {
  const resolved = await result
  const outputs: T[] = []
  if (
    resolved &&
    typeof resolved === 'object' &&
    Symbol.asyncIterator in resolved
  ) {
    for await (const chunk of resolved as AsyncIterable<T>) {
      outputs.push(chunk)
    }
    return outputs
  }
  return [resolved as T]
}

const messageWithSearchAndText: UIMessage = {
  id: 'm1',
  role: 'assistant',
  parts: [
    { type: 'step-start' },
    { type: 'text', text: 'Let me look that up.' },
    {
      type: 'tool-search',
      toolCallId: 's1',
      state: 'output-available',
      input: { query: 'X' },
      output: { results: [] }
    },
    { type: 'step-start' },
    { type: 'text', text: 'Summary of X' }
  ]
}

const messageWithNoText: UIMessage = {
  id: 'm2',
  role: 'assistant',
  parts: [
    {
      type: 'tool-search',
      toolCallId: 's1',
      state: 'output-available',
      input: { query: 'X' },
      output: { results: [] }
    }
  ]
}

function toModelOutput(output: UIMessage) {
  const t = makeTool(streamingModel(textChunks('unused')))
  return t.toModelOutput!({
    toolCallId: 'call-1',
    input: { task: 'x' },
    output
  })
}

describe('subagent names', () => {
  it('lists webResearcher and recognises only subagent names', () => {
    expect(SUBAGENT_TOOL_NAMES).toEqual(['webResearcher'])
    expect(isSubagentToolName('webResearcher')).toBe(true)
    expect(isSubagentToolName('search')).toBe(false)
  })
})

describe('markSubagentStopped', () => {
  it('returns a marked copy and keeps existing metadata', () => {
    const message: UIMessage = {
      ...messageWithSearchAndText,
      metadata: { kept: true }
    }
    const before = JSON.stringify(message)

    const marked = markSubagentStopped(message)

    expect(JSON.stringify(message)).toBe(before)
    expect(wasSubagentStopped(message)).toBe(false)
    expect(wasSubagentStopped(marked)).toBe(true)
    expect(marked.metadata).toMatchObject({ kept: true })
    expect(marked.parts).toBe(message.parts)
  })

  it('treats messages without the mark as not stopped', () => {
    expect(wasSubagentStopped(messageWithNoText)).toBe(false)
    expect(wasSubagentStopped({ ...messageWithNoText, metadata: 'text' })).toBe(
      false
    )
  })
})

describe('webResearcher subagent tool', () => {
  it('validates the task input', () => {
    expect(webResearcherInputSchema.safeParse({ task: '' }).success).toBe(false)
    expect(
      webResearcherInputSchema.safeParse({ task: 'a'.repeat(2001) }).success
    ).toBe(false)
    expect(webResearcherInputSchema.safeParse({ task: 'Find X' }).success).toBe(
      true
    )
  })

  it('asks the subagent for a short summary with source URLs', () => {
    expect(WEB_RESEARCHER_SYSTEM_PROMPT).toMatch(/300 words/)
    expect(WEB_RESEARCHER_SYSTEM_PROMPT).toMatch(/URL/)
    expect(WEB_RESEARCHER_SYSTEM_PROMPT).toContain(
      'full source URL for each finding'
    )
  })

  it('yields growing UIMessages and ends with the final text', async () => {
    const t = makeTool(streamingModel(textChunks('Summary of X')))
    const outputs = await collectAll<UIMessage>(
      t.execute!({ task: 'Find X' }, ctx)
    )
    expect(outputs.length).toBeGreaterThan(1)
    const last = outputs.at(-1)!.parts.findLast(p => p.type === 'text')
    expect(last && 'text' in last ? last.text : undefined).toBe('Summary of X')
  })

  it('gives the lead only the last text part', async () => {
    expect(await toModelOutput(messageWithSearchAndText)).toEqual({
      type: 'text',
      value: 'Summary of X'
    })
  })

  it('says no findings were reported when the subagent wrote no text', async () => {
    const result = await toModelOutput(messageWithNoText)
    expect(result).toEqual({
      type: 'text',
      value: 'The subagent stopped before reporting any findings.'
    })
    expect(JSON.stringify(result)).not.toMatch(/completed/i)
  })

  it('marks the summary of a run that was stopped before finishing', async () => {
    expect(
      await toModelOutput(markSubagentStopped(messageWithSearchAndText))
    ).toEqual({
      type: 'text',
      value: `Summary of X\n\n${STOPPED_BEFORE_FINISHING_NOTE}`
    })
  })

  it('does not add the stopped note twice when a stopped run wrote no text', async () => {
    expect(await toModelOutput(markSubagentStopped(messageWithNoText))).toEqual(
      {
        type: 'text',
        value: 'The subagent stopped before reporting any findings.'
      }
    )
  })

  it('leaves a finished summary unmarked', async () => {
    const result = await toModelOutput(messageWithSearchAndText)
    expect(JSON.stringify(result)).not.toContain(STOPPED_BEFORE_FINISHING_NOTE)
  })

  it('stops when the parent aborts before it starts', async () => {
    const t = makeTool(streamingModel(textChunks('slow answer', 10), 50))
    const controller = new AbortController()
    const run = collectAll<UIMessage>(
      t.execute!({ task: 'slow' }, { ...ctx, abortSignal: controller.signal })
    )
    controller.abort()
    await expect(run).rejects.toThrow()
  })

  it('stops when the parent aborts mid-stream', async () => {
    const t = makeTool(streamingModel(textChunks('slow answer', 10), 50))
    const controller = new AbortController()
    const outputs: UIMessage[] = []
    const run = (async () => {
      const iterable = (await t.execute!(
        { task: 'slow' },
        { ...ctx, abortSignal: controller.signal }
      )) as AsyncIterable<UIMessage>
      for await (const message of iterable) {
        outputs.push(message)
        if (outputs.length === 1) controller.abort()
      }
    })()
    await expect(run).rejects.toThrow()
    expect(outputs.length).toBeGreaterThanOrEqual(1)
    const text = outputs.at(-1)!.parts.findLast(p => p.type === 'text')
    expect(text && 'text' in text ? text.text : '').not.toBe('slow answer')
  })

  describe('streamed updates', () => {
    const PAGE = 'FULL-PAGE-TEXT '.repeat(4000)
    const SNIPPET = 'long search result text '.repeat(100)
    const SUMMARY = 'Finding one https://example.com/a. '.repeat(40).trim()

    const bigFetch = tool({
      description: 'fetch',
      inputSchema: z.object({ url: z.string() }),
      execute: async function* ({ url }) {
        yield { state: 'fetching' as const, url }
        yield {
          state: 'complete' as const,
          query: url,
          images: [],
          results: [{ title: 'Page A', url, content: PAGE }]
        }
      }
    })

    const bigSearch = tool({
      description: 'search',
      inputSchema: z.object({ query: z.string() }),
      execute: async () => ({
        state: 'complete' as const,
        query: 'X',
        images: [],
        results: [
          { title: 'Result B', url: 'https://example.com/b', content: SNIPPET }
        ]
      })
    })

    it('sends a bounded number of slim updates and ends with the full summary', async () => {
      const model = sequenceModel([
        toolCallChunks('s1', 'search', { query: 'X' }),
        toolCallChunks('f1', 'fetch', { url: 'https://example.com/a' }),
        textChunks(SUMMARY, 200)
      ])
      const t = makeTool(model, bigSearch, {
        fetchTool: bigFetch,
        now: () => 0
      })

      const outputs = await collectAll<UIMessage>(
        t.execute!({ task: 'Find X' }, ctx)
      )

      // 200 text deltas plus the tool steps would be well over 200 updates
      // unthrottled; only the parts' own changes and the last one are sent.
      expect(outputs.length).toBeGreaterThan(1)
      expect(outputs.length).toBeLessThan(20)
      for (const output of outputs) {
        expect(JSON.stringify(output)).not.toContain('FULL-PAGE-TEXT')
      }

      const final = outputs.at(-1)!
      const fetchPart = final.parts.find(p => p.type === 'tool-fetch') as {
        output: { results: Array<{ title: string; contentLength: number }> }
      }
      expect(fetchPart.output.results[0]).toMatchObject({
        title: 'Page A',
        contentLength: PAGE.length
      })
      const searchPart = final.parts.find(p => p.type === 'tool-search') as {
        output: { results: Array<{ content: string }> }
      }
      expect(searchPart.output.results[0].content.length).toBeLessThan(
        SNIPPET.length
      )

      expect(
        await t.toModelOutput!({
          toolCallId: 'call-1',
          input: { task: 'Find X' },
          output: final
        })
      ).toEqual({ type: 'text', value: SUMMARY })
    })
  })

  describe('step cap', () => {
    /** Calls search whenever it has tools; writes a summary when it has none. */
    function toolHungryModel() {
      let call = 0
      return new MockLanguageModelV3({
        doStream: async options => {
          call++
          const chunks =
            options.tools && options.tools.length > 0
              ? toolCallChunks(`s${call}`, 'search', { query: `q${call}` })
              : textChunks('Final summary: see https://example.com/a')
          return { stream: simulateReadableStream({ chunks }) }
        }
      })
    }

    it('ends a run still calling tools with a tool-free summary step', async () => {
      const model = toolHungryModel()
      const t = makeTool(model)

      const outputs = await collectAll<UIMessage>(
        t.execute!({ task: 'Find X' }, ctx)
      )

      expect(model.doStreamCalls).toHaveLength(WEB_RESEARCHER_MAX_STEPS)
      const lastCall = model.doStreamCalls.at(-1)!
      expect(lastCall.tools ?? []).toHaveLength(0)
      for (const earlier of model.doStreamCalls.slice(0, -1)) {
        expect(earlier.tools?.length).toBeGreaterThan(0)
      }

      const final = outputs.at(-1)!
      expect(
        await t.toModelOutput!({
          toolCallId: 'call-1',
          input: { task: 'Find X' },
          output: final
        })
      ).toEqual({
        type: 'text',
        value: 'Final summary: see https://example.com/a'
      })
    })

    it('tells the subagent to summarise when its tools are withdrawn', () => {
      expect(WEB_RESEARCHER_SYSTEM_PROMPT).toMatch(
        /tools are no longer available/
      )
    })
  })

  describe('errors', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('surfaces a model error as a thrown error', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const failing = new MockLanguageModelV3({
        doStream: async () => {
          throw new Error('rate limited')
        }
      })
      const t = makeTool(failing)
      await expect(
        collectAll<UIMessage>(t.execute!({ task: 'x' }, ctx))
      ).rejects.toThrow('rate limited')
      // The subagent's own stream still logs the failure server-side once.
      expect(log).toHaveBeenCalledTimes(1)
    })

    it('finishes when one of its own tool calls fails', async () => {
      const t = makeTool(
        sequenceModel([
          toolCallChunks('s1', 'search', { query: 'X' }),
          textChunks('Summary of X')
        ]),
        failingSearch
      )
      const outputs = await collectAll<UIMessage>(
        t.execute!({ task: 'Find X' }, ctx)
      )
      const final = outputs.at(-1)!
      const searchPart = final.parts.find(p => p.type === 'tool-search')
      expect(searchPart).toMatchObject({ state: 'output-error' })
      const errorText =
        searchPart && 'errorText' in searchPart ? searchPart.errorText : ''
      // The row must not read as if the whole subagent failed.
      expect(errorText).not.toMatch(/web researcher/i)
      expect(errorText).toBe('This step failed.')
      const last = final.parts.findLast(p => p.type === 'text')
      expect(last && 'text' in last ? last.text : undefined).toBe(
        'Summary of X'
      )
    })

    it('throws the model error, not an earlier tool error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const t = makeTool(
        sequenceModel([
          toolCallChunks('s1', 'search', { query: 'X' }),
          new Error('rate limited')
        ]),
        failingSearch
      )
      await expect(
        collectAll<UIMessage>(t.execute!({ task: 'Find X' }, ctx))
      ).rejects.toThrow('rate limited')
    })
  })
})
