import { tool } from 'ai'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createWebResearcherTool } from '@/lib/agents/chat/subagents/web-researcher'
import type { UIMessage } from '@/lib/types/ai'

import { convertChatMessages } from '../convert-chat-messages'

type CreateArgs = Parameters<typeof createWebResearcherTool>[0]

const stub = tool({
  description: 'stub',
  inputSchema: z.object({}),
  execute: async () => ({})
})

// The real subagent tool, so the test exercises its own toModelOutput.
// Its execute is never called during conversion.
const webResearcher = createWebResearcherTool({
  searchTool: stub as unknown as CreateArgs['searchTool'],
  fetchTool: stub as unknown as CreateArgs['fetchTool']
})

const userMsg = {
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text: 'Research X' }]
} as UIMessage

function subagentOutput(parts: unknown[]) {
  return { id: 'sub-1', role: 'assistant', parts }
}

const fetchPart = {
  type: 'tool-fetch',
  toolCallId: 'sub-fetch-1',
  state: 'output-available',
  input: { url: 'https://example.com' },
  output: { content: 'raw page text from fetch' }
}

function assistantWith(parts: unknown[]): UIMessage {
  return { id: 'a1', role: 'assistant', parts } as UIMessage
}

function webResearcherPart(extra: Record<string, unknown>) {
  return {
    type: 'tool-webResearcher',
    toolCallId: 'call-1',
    input: { task: 'Find X' },
    ...extra
  }
}

const finishedPart = webResearcherPart({
  state: 'output-available',
  output: subagentOutput([fetchPart, { type: 'text', text: 'Summary of X' }])
})

describe('convertChatMessages', () => {
  it('replaces a finished subagent output with its summary', async () => {
    const model = await convertChatMessages(
      [userMsg, assistantWith([finishedPart])],
      { webResearcher }
    )
    const json = JSON.stringify(model)

    expect(json).toContain('Summary of X')
    expect(json).not.toContain('raw page text from fetch')
  })

  it('keeps the tool call and pairs it with a text result', async () => {
    const model = await convertChatMessages(
      [userMsg, assistantWith([finishedPart])],
      { webResearcher }
    )
    const toolMessage = model.find(message => message.role === 'tool')

    expect(JSON.stringify(model)).toContain('"type":"tool-call"')
    expect(toolMessage?.content).toEqual([
      expect.objectContaining({
        type: 'tool-result',
        toolCallId: 'call-1',
        output: { type: 'text', value: 'Summary of X' }
      })
    ])
  })

  it('converts a stopped subagent saved as preliminary to its summary', async () => {
    const stoppedPart = webResearcherPart({
      state: 'output-available',
      preliminary: true,
      output: subagentOutput([
        fetchPart,
        { type: 'text', text: 'Partial summary of X' }
      ])
    })

    const model = await convertChatMessages(
      [userMsg, assistantWith([stoppedPart])],
      { webResearcher }
    )
    const json = JSON.stringify(model)

    expect(json).toContain('Partial summary of X')
    expect(json).not.toContain('raw page text from fetch')
  })

  it('does not change the messages it is given', async () => {
    const stoppedPart = webResearcherPart({
      state: 'output-available',
      preliminary: true,
      output: subagentOutput([{ type: 'text', text: 'Partial' }])
    })
    const messages = [userMsg, assistantWith([stoppedPart])]
    const before = JSON.stringify(messages)

    await convertChatMessages(messages, { webResearcher })

    expect(JSON.stringify(messages)).toBe(before)
  })

  it('drops tool calls that never finished', async () => {
    const inputOnlyPart = webResearcherPart({ state: 'input-available' })

    const model = await convertChatMessages(
      [userMsg, assistantWith([inputOnlyPart])],
      {}
    )

    expect(JSON.stringify(model)).not.toContain('tool-call')
  })

  it('leaves outputs of tools without toModelOutput as they are', async () => {
    const searchPart = {
      type: 'tool-search',
      toolCallId: 'call-2',
      state: 'output-available',
      input: { query: 'X' },
      output: { results: [{ title: 'Result title' }] }
    }

    const model = await convertChatMessages([
      userMsg,
      assistantWith([searchPart])
    ])

    expect(JSON.stringify(model)).toContain('Result title')
  })
})
