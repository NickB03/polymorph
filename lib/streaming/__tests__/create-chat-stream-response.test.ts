import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockWriter = {
  write: vi.fn(),
  merge: vi.fn()
}
const mockAgentStream = vi.fn()
const mockLoadCanvasArtifactByChatId = vi.fn()
const mockLoadChatWithMessages = vi.fn()
const mockGetChatOwnerId = vi.fn()
const mockPersistStreamResults = vi.fn()
const mockWithOtelRootSpan = vi.hoisted(() =>
  vi.fn(async (...args: unknown[]) => {
    const callback = args[1] as (context: unknown) => unknown
    return callback({ otelTraceId: 'otel-trace-1' })
  })
)
const defaultOnFinishPayload = vi.hoisted(() => ({
  responseMessage: {
    id: 'assistant-1',
    role: 'assistant',
    parts: []
  }
}))
const mockOnFinishPayload = vi.hoisted(() => ({
  current: defaultOnFinishPayload as {
    responseMessage?: unknown
    isAborted?: boolean
  }
}))

vi.mock('ai', async importOriginal => {
  const actual = await importOriginal<typeof import('ai')>()

  return {
    ...actual,
    consumeStream: vi.fn(),
    convertToModelMessages: vi.fn(async (messages: unknown[]) => messages),
    createUIMessageStream: vi.fn(
      ({
        execute,
        onFinish
      }: {
        execute: (args: { writer: typeof mockWriter }) => Promise<void>
        onFinish?: (args: {
          responseMessage?: unknown
          isAborted?: boolean
        }) => Promise<void>
      }) => {
        void execute({ writer: mockWriter }).then(() =>
          onFinish?.(mockOnFinishPayload.current)
        )
        return { mocked: true }
      }
    ),
    createUIMessageStreamResponse: vi.fn(() => new Response('ok')),
    pruneMessages: vi.fn(({ messages }: { messages: unknown[] }) => messages),
    smoothStream: vi.fn(() => undefined)
  }
})

vi.mock('@/lib/actions/chat', () => ({
  loadChat: vi.fn()
}))

vi.mock('@/lib/agents/chat/message-contract', () => ({
  createChatValidationContract: vi.fn(() => ({
    validate: vi.fn(async (messages: unknown[]) => messages)
  }))
}))

vi.mock('@/lib/db/actions', () => ({
  getChatOwnerId: (...args: unknown[]) => mockGetChatOwnerId(...args),
  loadCanvasArtifactByChatId: (...args: unknown[]) =>
    mockLoadCanvasArtifactByChatId(...args),
  loadChatWithMessages: (...args: unknown[]) =>
    mockLoadChatWithMessages(...args)
}))

vi.mock('@/lib/agents/title-generator', () => ({
  generateChatTitle: vi.fn().mockResolvedValue('Generated title')
}))

vi.mock('@/lib/streaming/helpers/persist-stream-results', () => ({
  persistStreamResults: (...args: unknown[]) =>
    mockPersistStreamResults(...args)
}))

vi.mock('@/lib/streaming/helpers/prepare-messages', () => ({
  prepareMessages: vi.fn(async (context: any, requestMessages?: unknown[]) => {
    if (context?.isNewChat && requestMessages?.[0]) {
      context.pendingInitialSave = Promise.resolve({})
      context.pendingInitialUserMessage = requestMessages[0]
    }

    return requestMessages ?? []
  })
}))

vi.mock('@/lib/streaming/helpers/inline-file-urls', () => ({
  inlineFileUrls: vi.fn(async (messages: unknown[]) => messages)
}))

vi.mock('@/lib/utils/context-window', () => ({
  maybeTruncateMessages: vi.fn((messages: unknown[]) => messages)
}))

vi.mock('@/lib/utils/telemetry', () => ({
  flushTraces: vi.fn(),
  isTracingEnabled: vi.fn(() => false),
  withOtelRootSpan: mockWithOtelRootSpan
}))

vi.mock('@/lib/streaming/helpers/stream-related-questions', () => ({
  streamRelatedQuestions: vi.fn()
}))

import { convertToModelMessages } from 'ai'

import { createChatStreamResponse } from '@/lib/streaming/create-chat-stream-response'
import { prepareMessages } from '@/lib/streaming/helpers/prepare-messages'
import { flushTraces } from '@/lib/utils/telemetry'

function makeModel() {
  return { providerId: 'openai', id: 'gpt-4o-mini' } as any
}

function baseRequestConfig(agentFactory: any) {
  return {
    messages: [
      {
        id: 'user-1',
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: 'hello' }]
      }
    ],
    model: makeModel(),
    chatId: 'chat-1',
    userId: 'user-1',
    trigger: 'submit-message' as const,
    abortSignal: new AbortController().signal,
    isNewChat: true,
    searchMode: 'chat' as const,
    userMode: 'search' as const,
    modelType: 'speed' as const,
    agentFactory
  }
}

describe('createChatStreamResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOnFinishPayload.current = defaultOnFinishPayload
    mockLoadCanvasArtifactByChatId.mockResolvedValue({
      id: 'artifact-1',
      draftRevision: 3
    })
    mockLoadChatWithMessages.mockResolvedValue(null)
    mockGetChatOwnerId.mockResolvedValue(null)
    mockWithOtelRootSpan.mockClear()
    mockAgentStream.mockResolvedValue({
      toUIMessageStream: vi.fn(() => ({})),
      response: Promise.resolve({ messages: [] })
    })
  })

  it('uses the injected agent factory with authenticated canvas and image context', async () => {
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', text: 'hello' }]
        }
      ],
      model: makeModel(),
      chatId: 'chat-1',
      userId: 'user-1',
      trigger: 'submit-message',
      abortSignal: new AbortController().signal,
      isNewChat: true,
      searchMode: 'chat',
      userMode: 'search',
      modelType: 'speed',
      agentFactory
    })

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => {
      expect(agentFactory).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'openai:gpt-4o-mini',
          writer: mockWriter,
          correlationId: expect.any(String),
          otelTraceId: 'otel-trace-1',
          canvasToolContext: expect.objectContaining({
            chatId: 'chat-1',
            userId: 'user-1',
            isGuest: false,
            currentArtifact: {
              artifactId: 'artifact-1',
              draftRevision: 3
            }
          }),
          imageToolContext: {
            userId: 'user-1',
            chatId: 'chat-1'
          }
        })
      )
    })
    expect(mockAgentStream).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => {
      expect(mockPersistStreamResults).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'assistant-1' }),
        'chat-1',
        'user-1',
        expect.any(Promise),
        expect.any(String),
        'search',
        'openai:gpt-4o-mini',
        expect.any(Promise),
        expect.objectContaining({ id: 'user-1' }),
        'speed',
        'otel-trace-1',
        undefined // no stale guard on a completed response
      )
    })
  })

  it("converts history with the agent's tools and drops unfinished tool calls", async () => {
    const tools = { webResearcher: {} }
    const agentFactory = vi.fn(
      () => ({ stream: mockAgentStream, tools }) as any
    )

    await createChatStreamResponse(baseRequestConfig(agentFactory))

    await vi.waitFor(() => {
      expect(convertToModelMessages).toHaveBeenCalledWith(expect.any(Array), {
        tools,
        ignoreIncompleteToolCalls: true
      })
    })
  })

  it('rejects isNewChat for an existing chat that belongs to another user', async () => {
    // isNewChat is client-supplied, so it must not skip the ownership check.
    mockGetChatOwnerId.mockResolvedValue('victim-user')
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse(
      baseRequestConfig(agentFactory)
    )

    expect(response.status).toBe(403)
    expect(mockGetChatOwnerId).toHaveBeenCalledWith('chat-1')
    expect(prepareMessages).not.toHaveBeenCalled()
    expect(mockLoadCanvasArtifactByChatId).not.toHaveBeenCalled()
    expect(agentFactory).not.toHaveBeenCalled()
    expect(mockPersistStreamResults).not.toHaveBeenCalled()
  })

  it('allows isNewChat when the chat row already belongs to the caller', async () => {
    // Duplicate-key recovery: the owner retrying their own new chat.
    mockGetChatOwnerId.mockResolvedValue('user-1')
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse(
      baseRequestConfig(agentFactory)
    )

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => expect(agentFactory).toHaveBeenCalled())
  })

  it('uses the injected agent factory for native authenticated tool-output continuations', async () => {
    const updatedAssistant = {
      id: 'assistant-1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-displayOptionList',
          toolCallId: 'tool-1',
          state: 'output-available',
          input: { id: 'choice', options: [{ id: 'a', label: 'A' }] },
          output: 'a'
        }
      ]
    }
    mockLoadChatWithMessages.mockResolvedValue({
      id: 'chat-1',
      userId: 'user-1',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', text: 'pick one' }]
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-displayOptionList',
              toolCallId: 'tool-1',
              state: 'input-available',
              input: { id: 'choice', options: [{ id: 'a', label: 'A' }] }
            }
          ]
        }
      ]
    })
    const requestMessages = [
      {
        id: 'user-1',
        role: 'user',
        parts: [{ type: 'text', text: 'pick one' }]
      },
      updatedAssistant
    ]
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse({
      messages: requestMessages as any,
      model: makeModel(),
      chatId: 'chat-1',
      userId: 'user-1',
      trigger: 'submit-message',
      messageId: 'assistant-1',
      agentFactory
    })

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => {
      expect(mockLoadChatWithMessages).toHaveBeenCalledWith('chat-1', 'user-1')
      expect(agentFactory).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'openai:gpt-4o-mini',
          writer: mockWriter,
          imageToolContext: { userId: 'user-1', chatId: 'chat-1' }
        })
      )
    })
    expect(mockAgentStream).toHaveBeenCalledTimes(1)
  })

  it('retries native tool-output preparation after a fresh DB reload', async () => {
    const updatedAssistant = {
      id: 'assistant-1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-displayOptionList',
          toolCallId: 'tool-1',
          state: 'output-available',
          input: { id: 'choice', options: [{ id: 'a', label: 'A' }] },
          output: 'a'
        }
      ]
    }
    const requestMessages = [
      {
        id: 'user-1',
        role: 'user',
        parts: [{ type: 'text', text: 'pick one' }]
      },
      updatedAssistant
    ]
    mockLoadChatWithMessages
      .mockResolvedValueOnce({
        id: 'chat-1',
        userId: 'user-1',
        messages: [
          {
            id: 'user-1',
            role: 'user',
            parts: [{ type: 'text', text: 'pick one' }]
          }
        ]
      })
      .mockResolvedValueOnce({
        id: 'chat-1',
        userId: 'user-1',
        messages: [
          requestMessages[0],
          {
            id: 'assistant-1',
            role: 'assistant',
            parts: [
              {
                type: 'tool-displayOptionList',
                toolCallId: 'tool-1',
                state: 'input-available',
                input: { id: 'choice', options: [{ id: 'a', label: 'A' }] }
              }
            ]
          }
        ]
      })

    vi.mocked(prepareMessages)
      .mockRejectedValueOnce(
        new Error(
          'Tool output continuations must update the latest assistant message'
        )
      )
      .mockResolvedValueOnce(requestMessages as any)

    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse({
      messages: requestMessages as any,
      model: makeModel(),
      chatId: 'chat-1',
      userId: 'user-1',
      trigger: 'submit-message',
      messageId: 'assistant-1',
      agentFactory
    })

    await expect(response.text()).resolves.toBe('ok')
    expect(mockLoadChatWithMessages).toHaveBeenCalledTimes(2)
    expect(prepareMessages).toHaveBeenCalledTimes(2)
    expect(mockAgentStream).toHaveBeenCalledTimes(1)
  })

  it('flushes traces without persisting when the stream was aborted', async () => {
    mockOnFinishPayload.current = { isAborted: true }
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse(
      baseRequestConfig(agentFactory)
    )

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => {
      expect(flushTraces).toHaveBeenCalledTimes(1)
    })
    expect(mockPersistStreamResults).not.toHaveBeenCalled()
  })

  it('guards an aborted partial against a chat that has moved on', async () => {
    mockOnFinishPayload.current = {
      isAborted: true,
      responseMessage: {
        id: 'assistant-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'partial' }]
      }
    }
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)
    const config = baseRequestConfig(agentFactory)

    await createChatStreamResponse(config)

    await vi.waitFor(() => {
      expect(mockPersistStreamResults).toHaveBeenCalledTimes(1)
    })
    expect(mockPersistStreamResults.mock.calls[0][11]).toEqual({
      latestId: config.messages.at(-1)?.id,
      since: expect.any(Date)
    })
  })

  it('does not guard a completed response', async () => {
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    await createChatStreamResponse(baseRequestConfig(agentFactory))

    await vi.waitFor(() => {
      expect(mockPersistStreamResults).toHaveBeenCalledTimes(1)
    })
    expect(mockPersistStreamResults.mock.calls[0][11]).toBeUndefined()
  })

  it('flushes traces without persisting when responseMessage is missing', async () => {
    mockOnFinishPayload.current = { isAborted: false }
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse(
      baseRequestConfig(agentFactory)
    )

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => {
      expect(flushTraces).toHaveBeenCalledTimes(1)
    })
    expect(mockPersistStreamResults).not.toHaveBeenCalled()
  })

  it('still flushes traces when persisting the stream results throws', async () => {
    const persistError = new Error('db unavailable')
    mockPersistStreamResults.mockRejectedValueOnce(persistError)
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {})
    const agentFactory = vi.fn(() => ({ stream: mockAgentStream }) as any)

    const response = await createChatStreamResponse(
      baseRequestConfig(agentFactory)
    )

    await expect(response.text()).resolves.toBe('ok')
    await vi.waitFor(() => {
      expect(flushTraces).toHaveBeenCalledTimes(1)
    })
    expect(mockPersistStreamResults).toHaveBeenCalledTimes(1)
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[onFinish] Failed to persist stream results'),
      persistError
    )
    consoleErrorSpy.mockRestore()
  })
})
