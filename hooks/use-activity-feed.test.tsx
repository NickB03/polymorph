import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UIMessage } from '@/lib/types/ai'

import type {
  ActivityItem,
  RunNode
} from '@/components/activity/activity-context'
import type { SerializableLinkPreview } from '@/components/tool-ui/link-preview/schema'

const mockCanvas = {
  isWorkspaceOpen: false
}

let mockLinkPreviewResult: SerializableLinkPreview | null = null

const mockUnderTheHood = {
  enabled: true,
  setEnabled: vi.fn()
}

const mockActivityState: {
  isOpen: boolean
  isResearchMode: boolean
  items: ActivityItem[]
  searchModeLabel: string | null
  runNodes: RunNode[]
  selectedNodeId: string | null
} = {
  isOpen: false,
  isResearchMode: false,
  items: [],
  searchModeLabel: null as string | null,
  runNodes: [],
  selectedNodeId: null
}

const mockActivity = {
  state: mockActivityState,
  open: vi.fn(() => {
    mockActivityState.isOpen = true
  }),
  close: vi.fn(() => {
    mockActivityState.isOpen = false
  }),
  toggle: vi.fn(),
  setResearchMode: vi.fn((mode: boolean, label?: string) => {
    mockActivityState.isResearchMode = mode
    mockActivityState.searchModeLabel = label ?? null
  }),
  addItem: vi.fn(item => {
    mockActivityState.items = [
      ...mockActivityState.items,
      { ...item, timestamp: Date.now() }
    ]
  }),
  updateItem: vi.fn((id: string, updates: Record<string, unknown>) => {
    mockActivityState.items = mockActivityState.items.map(item =>
      item.id === id ? { ...item, ...updates } : item
    )
  }),
  setRunNodes: vi.fn((nodes: RunNode[]) => {
    mockActivityState.runNodes = nodes
  }),
  selectNode: vi.fn((id: string | null) => {
    mockActivityState.selectedNodeId = id
  }),
  reset: vi.fn(() => {
    mockActivityState.isOpen = false
    mockActivityState.isResearchMode = false
    mockActivityState.items = []
    mockActivityState.searchModeLabel = null
    mockActivityState.runNodes = []
    mockActivityState.selectedNodeId = null
  })
}

let useActivityFeed: typeof import('./use-activity-feed').useActivityFeed

vi.mock('@/components/activity/activity-context', () => ({
  useActivity: () => mockActivity
}))

vi.mock('@/components/canvas/canvas-context', () => ({
  useCanvas: () => mockCanvas
}))

vi.mock('@/hooks/use-under-the-hood', () => ({
  useUnderTheHood: () => mockUnderTheHood
}))

vi.mock('@/components/tool-ui/citation/schema', () => ({
  safeParseSerializableCitation: () => null
}))

vi.mock('@/components/tool-ui/link-preview/schema', () => ({
  safeParseSerializableLinkPreview: () => mockLinkPreviewResult
}))

function makeAssistantMessage({
  chatId = 'chat-1',
  toolCallId = 'search-1'
}: {
  chatId?: string
  toolCallId?: string
} = {}): UIMessage {
  return {
    id: `${chatId}-assistant`,
    role: 'assistant',
    metadata: {
      userMode: 'research'
    },
    parts: [
      {
        type: 'tool-search',
        toolCallId,
        input: { query: 'climate data' },
        state: 'output-available',
        output: {
          state: 'complete',
          results: []
        }
      }
    ]
  } as UIMessage
}

describe('useActivityFeed', () => {
  beforeEach(async () => {
    mockCanvas.isWorkspaceOpen = false
    mockActivityState.isOpen = false
    mockActivityState.isResearchMode = false
    mockActivityState.items = []
    mockActivityState.searchModeLabel = null
    mockActivityState.runNodes = []
    mockActivityState.selectedNodeId = null
    mockLinkPreviewResult = null
    mockUnderTheHood.enabled = true

    vi.clearAllMocks()
    ;({ useActivityFeed } = await import('./use-activity-feed'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens activity immediately when the workspace is closed', async () => {
    const messages = [makeAssistantMessage()]

    renderHook(() => useActivityFeed(messages, undefined, 'chat-1'))

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivity.open).toHaveBeenCalledTimes(1)
    })
  })

  it('defers opening until the workspace closes', async () => {
    mockCanvas.isWorkspaceOpen = true
    const messages = [makeAssistantMessage()]

    const { rerender } = renderHook(
      ({ chatId }) => useActivityFeed(messages, undefined, chatId),
      {
        initialProps: { chatId: 'chat-1' }
      }
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivity.open).not.toHaveBeenCalled()
    })

    mockCanvas.isWorkspaceOpen = false
    rerender({ chatId: 'chat-1' })

    await waitFor(() => {
      expect(mockActivity.open).toHaveBeenCalledTimes(1)
    })
  })

  it('resets seen activity when the chat changes', async () => {
    const firstMessages = [makeAssistantMessage({ chatId: 'chat-1' })]
    const secondMessages = [makeAssistantMessage({ chatId: 'chat-2' })]

    const { rerender } = renderHook(
      ({ chatId, messages }) => useActivityFeed(messages, undefined, chatId),
      {
        initialProps: { chatId: 'chat-1', messages: firstMessages }
      }
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivity.open).toHaveBeenCalledTimes(1)
    })

    rerender({ chatId: 'chat-1', messages: firstMessages })
    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
    })

    rerender({ chatId: 'chat-2', messages: secondMessages })

    await waitFor(() => {
      // 2 resets: once on mount (prevChatId starts undefined), once on chatId change
      expect(mockActivity.reset).toHaveBeenCalledTimes(2)
      expect(mockActivity.addItem).toHaveBeenCalledTimes(2)
      expect(mockActivity.open).toHaveBeenCalledTimes(2)
    })
  })

  it('does not reopen deferred activity from a previous chat', async () => {
    mockCanvas.isWorkspaceOpen = true
    const firstMessages = [makeAssistantMessage({ chatId: 'chat-1' })]
    const secondMessages = [makeAssistantMessage({ chatId: 'chat-2' })]

    const { rerender } = renderHook(
      ({ chatId, messages }) => useActivityFeed(messages, undefined, chatId),
      {
        initialProps: { chatId: 'chat-1', messages: firstMessages }
      }
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivity.open).not.toHaveBeenCalled()
    })

    rerender({ chatId: 'chat-2', messages: secondMessages })

    await waitFor(() => {
      // 2 resets: once on mount (prevChatId starts undefined), once on chatId change
      expect(mockActivity.reset).toHaveBeenCalledTimes(2)
      expect(mockActivity.addItem).toHaveBeenCalledTimes(2)
      expect(mockActivity.open).not.toHaveBeenCalled()
    })

    mockCanvas.isWorkspaceOpen = false
    rerender({ chatId: 'chat-2', messages: secondMessages })

    await waitFor(() => {
      expect(mockActivity.open).toHaveBeenCalledTimes(1)
    })
  })

  it('does not append duplicate activity when the hook remounts for the same chat', async () => {
    const messages = [makeAssistantMessage()]

    const firstRender = renderHook(() =>
      useActivityFeed(messages, undefined, 'chat-1')
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivityState.items).toHaveLength(1)
    })

    firstRender.unmount()

    renderHook(() => useActivityFeed(messages, undefined, 'chat-1'))

    await waitFor(() => {
      expect(mockActivityState.items).toHaveLength(1)
    })
  })

  it('does not update unchanged activity items on rerender', async () => {
    const messages = [makeAssistantMessage()]

    const { rerender } = renderHook(
      ({ nextMessages }) => useActivityFeed(nextMessages, undefined, 'chat-1'),
      {
        initialProps: { nextMessages: messages }
      }
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivityState.items).toHaveLength(1)
    })

    rerender({ nextMessages: messages })

    await new Promise(resolve => setTimeout(resolve, 0))

    expect(mockActivity.updateItem).not.toHaveBeenCalled()
  })

  it('updates an activity item when its state changes', async () => {
    const activeMessage = [
      {
        id: 'chat-1-assistant',
        role: 'assistant',
        metadata: { userMode: 'research' },
        parts: [
          {
            type: 'tool-search',
            toolCallId: 'search-1',
            input: { query: 'test' },
            state: 'input-available',
            output: undefined
          }
        ]
      } as UIMessage
    ]

    const { rerender } = renderHook(
      ({ msgs }) => useActivityFeed(msgs, undefined, 'chat-1'),
      { initialProps: { msgs: activeMessage } }
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
      expect(mockActivityState.items[0].state).toBe('active')
    })

    const completedMessage = [
      {
        id: 'chat-1-assistant',
        role: 'assistant',
        metadata: { userMode: 'research' },
        parts: [
          {
            type: 'tool-search',
            toolCallId: 'search-1',
            input: { query: 'test' },
            state: 'output-available',
            output: { state: 'complete', results: [] }
          }
        ]
      } as UIMessage
    ]

    rerender({ msgs: completedMessage })

    await waitFor(() => {
      expect(mockActivity.updateItem).toHaveBeenCalledWith('search:search-1', {
        state: 'complete',
        data: expect.objectContaining({ state: 'output-available' })
      })
    })
  })

  it('keeps different activity item types distinct when they share the same raw id', async () => {
    mockLinkPreviewResult = {
      id: 'call_shared',
      href: 'https://example.com/article',
      title: 'Example article'
    }

    const messages = [
      {
        id: 'chat-1-assistant',
        role: 'assistant',
        metadata: {
          userMode: 'research'
        },
        parts: [
          {
            type: 'tool-search',
            toolCallId: 'call_shared',
            input: { query: 'shared id search' },
            state: 'output-available',
            output: {
              state: 'complete',
              results: []
            }
          },
          {
            type: 'tool-displayLinkPreview',
            toolCallId: 'display-call-1',
            state: 'output-available',
            output: {
              id: 'call_shared'
            }
          }
        ]
      } as UIMessage
    ]

    renderHook(() => useActivityFeed(messages, undefined, 'chat-1'))

    await waitFor(() => {
      expect(mockActivityState.items).toHaveLength(2)
      expect(mockActivityState.items.map(item => item.id)).toEqual([
        'search:call_shared',
        'link-preview:call_shared'
      ])
    })
  })
  it('does not auto-open in research mode when Under the hood is off', async () => {
    mockUnderTheHood.enabled = false
    const messages = [makeAssistantMessage()]

    renderHook(() => useActivityFeed(messages, undefined, 'chat-1'))

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
    })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(mockActivity.open).not.toHaveBeenCalled()
  })

  it('does not defer an auto-open when Under the hood is off', async () => {
    mockUnderTheHood.enabled = false
    mockCanvas.isWorkspaceOpen = true
    const messages = [makeAssistantMessage()]

    const { rerender } = renderHook(() =>
      useActivityFeed(messages, undefined, 'chat-1')
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
    })

    mockCanvas.isWorkspaceOpen = false
    rerender()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(mockActivity.open).not.toHaveBeenCalled()
  })

  it('drops a deferred auto-open when Under the hood is turned off', async () => {
    mockCanvas.isWorkspaceOpen = true
    const messages = [makeAssistantMessage()]

    const { rerender } = renderHook(() =>
      useActivityFeed(messages, undefined, 'chat-1')
    )

    await waitFor(() => {
      expect(mockActivity.addItem).toHaveBeenCalledTimes(1)
    })
    expect(mockActivity.open).not.toHaveBeenCalled()

    mockUnderTheHood.enabled = false
    rerender()
    mockCanvas.isWorkspaceOpen = false
    rerender()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(mockActivity.open).not.toHaveBeenCalled()

    // Turning the switch back on does not revive the dropped auto-open.
    mockUnderTheHood.enabled = true
    rerender()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(mockActivity.open).not.toHaveBeenCalled()
  })

  describe('run nodes', () => {
    function subagentMessage(finished: boolean): UIMessage {
      return {
        id: 'chat-1-assistant',
        role: 'assistant',
        metadata: { userMode: 'research' },
        parts: [
          {
            type: 'tool-webResearcher',
            toolCallId: 'sub-1',
            state: 'output-available',
            input: { task: 'Find X' },
            output: { id: 'sub-msg', role: 'assistant', parts: [] },
            ...(finished ? {} : { preliminary: true })
          }
        ]
      } as unknown as UIMessage
    }

    const userMessage = {
      id: 'chat-1-user',
      role: 'user',
      parts: [{ type: 'text', text: 'Research X' }]
    } as UIMessage

    function lastRunNodes(): RunNode[] {
      const calls = mockActivity.setRunNodes.mock.calls
      return calls[calls.length - 1]?.[0] ?? []
    }

    it('publishes the run tree of the latest assistant message', async () => {
      renderHook(() =>
        useActivityFeed([userMessage, subagentMessage(true)], 'ready', 'chat-1')
      )

      await waitFor(() => {
        expect(lastRunNodes().map(n => [n.id, n.kind, n.status])).toEqual([
          ['chat-1-assistant', 'lead', 'done'],
          ['sub-1', 'subagent', 'done']
        ])
      })
    })

    it('stamps startedAt when a node first runs and endedAt when it finishes', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1000)

      const { rerender } = renderHook(
        ({ msgs, status }) => useActivityFeed(msgs, status, 'chat-1'),
        {
          initialProps: {
            msgs: [userMessage, subagentMessage(false)],
            status: 'streaming' as const
          } as {
            msgs: UIMessage[]
            status: 'streaming' | 'ready'
          }
        }
      )

      await waitFor(() => {
        const sub = lastRunNodes().find(n => n.id === 'sub-1')
        expect(sub).toMatchObject({ status: 'running', startedAt: 1000 })
        expect(sub).not.toHaveProperty('endedAt')
      })

      now.mockReturnValue(4500)
      rerender({ msgs: [userMessage, subagentMessage(true)], status: 'ready' })

      await waitFor(() => {
        const sub = lastRunNodes().find(n => n.id === 'sub-1')
        expect(sub).toMatchObject({
          status: 'done',
          startedAt: 1000,
          endedAt: 4500
        })
        expect(lastRunNodes().find(n => n.kind === 'lead')).toMatchObject({
          status: 'done',
          startedAt: 1000,
          endedAt: 4500
        })
      })
    })

    it('gives no times to nodes first seen already finished', async () => {
      renderHook(() =>
        useActivityFeed([userMessage, subagentMessage(true)], 'ready', 'chat-1')
      )

      await waitFor(() => {
        expect(lastRunNodes()).toHaveLength(2)
      })
      for (const node of lastRunNodes()) {
        expect(node).not.toHaveProperty('startedAt')
        expect(node).not.toHaveProperty('endedAt')
      }
    })

    it('does not treat an earlier assistant message as streaming', async () => {
      // A new turn was submitted: the last message is the user's, so the
      // previous assistant message is finished, not live.
      renderHook(() =>
        useActivityFeed(
          [subagentMessage(false), userMessage],
          'submitted',
          'chat-1'
        )
      )

      await waitFor(() => {
        expect(lastRunNodes().find(n => n.id === 'sub-1')).toMatchObject({
          status: 'stopped'
        })
      })
      expect(lastRunNodes().find(n => n.id === 'sub-1')).not.toHaveProperty(
        'startedAt'
      )
    })

    it('does not republish run nodes for each streamed input delta', async () => {
      const streamingMessage = (query: string) =>
        ({
          id: 'chat-1-assistant',
          role: 'assistant',
          metadata: { userMode: 'research' },
          parts: [
            {
              type: 'tool-search',
              toolCallId: 'search-1',
              state: 'input-streaming',
              input: { query }
            }
          ]
        }) as unknown as UIMessage

      const { rerender } = renderHook(
        ({ msgs }) => useActivityFeed(msgs, 'streaming', 'chat-1'),
        { initialProps: { msgs: [userMessage, streamingMessage('cl')] } }
      )

      await waitFor(() => {
        expect(mockActivity.setRunNodes).toHaveBeenCalledTimes(1)
      })

      rerender({ msgs: [userMessage, streamingMessage('clim')] })
      rerender({ msgs: [userMessage, streamingMessage('climate data')] })
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(mockActivity.setRunNodes).toHaveBeenCalledTimes(1)
      expect(lastRunNodes().find(n => n.id === 'search-1')?.label).toBe(
        'Search'
      )
    })

    it('does not republish unchanged run nodes on rerender', async () => {
      const messages = [userMessage, subagentMessage(true)]
      const { rerender } = renderHook(() =>
        useActivityFeed(messages, 'ready', 'chat-1')
      )

      await waitFor(() => {
        expect(mockActivity.setRunNodes).toHaveBeenCalledTimes(1)
      })

      rerender()
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(mockActivity.setRunNodes).toHaveBeenCalledTimes(1)
    })
  })
})
