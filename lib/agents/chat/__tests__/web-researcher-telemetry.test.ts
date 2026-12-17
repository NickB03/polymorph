import { tool } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

const agentSettings: Array<{ telemetry?: { isEnabled?: boolean } }> = []

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>()
  class RecordingAgent {
    constructor(settings: { telemetry?: { isEnabled?: boolean } }) {
      agentSettings.push(settings)
      throw new Error('stop after recording settings')
    }
  }
  return { ...actual, ToolLoopAgent: RecordingAgent }
})

vi.mock('@/lib/utils/telemetry', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/utils/telemetry')>()
  return { ...actual, isTracingEnabled: () => true }
})

const { createWebResearcherTool } = await import('../subagents/web-researcher')

const stubTool = tool({
  description: 'stub',
  inputSchema: z.object({ q: z.string() }),
  execute: async () => ({ results: [] })
})

type Args = Parameters<typeof createWebResearcherTool>[0]

async function runOnce(telemetryEnabled?: boolean) {
  const webResearcher = createWebResearcherTool({
    searchTool: stubTool as unknown as Args['searchTool'],
    fetchTool: stubTool as unknown as Args['fetchTool'],
    model: new MockLanguageModelV3(),
    telemetryEnabled
  })
  const run = webResearcher.execute!(
    { task: 'find something' },
    { toolCallId: 'call-1', messages: [], context: {} }
  ) as AsyncIterable<unknown>
  await expect(
    (async () => {
      for await (const _ of run) {
        // drain
      }
    })()
  ).rejects.toThrow('stop after recording settings')
}

describe('webResearcher telemetry', () => {
  beforeEach(() => {
    agentSettings.length = 0
  })

  it("follows the lead's opt-out even when tracing is on", async () => {
    await runOnce(false)
    expect(agentSettings[0]?.telemetry?.isEnabled).toBe(false)
  })

  it('falls back to the global tracing flag when not given', async () => {
    await runOnce()
    expect(agentSettings[0]?.telemetry?.isEnabled).toBe(true)
  })
})
