import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream, tool, type UIMessage } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { isSubagentToolName, SUBAGENT_TOOL_NAMES } from '../subagents/names'
import {
  createWebResearcherTool,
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

function makeTool(model: CreateArgs['model']) {
  return createWebResearcherTool({
    searchTool: stubSearch as unknown as CreateArgs['searchTool'],
    fetchTool: stubFetch as unknown as CreateArgs['fetchTool'],
    model
  })
}

const ctx = {
  toolCallId: 'call-1',
  messages: [],
  context: {}
} as any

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

  it('falls back when the subagent wrote no text', async () => {
    expect(await toModelOutput(messageWithNoText)).toEqual({
      type: 'text',
      value: 'Task completed.'
    })
  })

  it('stops when the parent aborts', async () => {
    const t = makeTool(streamingModel(textChunks('slow answer', 10), 50))
    const controller = new AbortController()
    const run = collectAll<UIMessage>(
      t.execute!({ task: 'slow' }, { ...ctx, abortSignal: controller.signal })
    )
    controller.abort()
    await expect(run).rejects.toThrow()
  })

  it('surfaces a model error as a thrown error', async () => {
    const failing = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error('rate limited')
      }
    })
    const t = makeTool(failing)
    await expect(
      collectAll<UIMessage>(t.execute!({ task: 'x' }, ctx))
    ).rejects.toThrow('rate limited')
  })
})
