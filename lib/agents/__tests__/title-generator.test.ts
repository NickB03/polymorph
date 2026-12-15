import { describe, expect, it, vi } from 'vitest'

// Mock dependencies before importing
vi.mock('ai', () => ({
  generateText: vi.fn()
}))

vi.mock('@/lib/utils/registry', () => ({
  getModel: vi.fn().mockReturnValue('mock-model')
}))

vi.mock('@/lib/config/model-types', () => ({
  getRelatedQuestionsModel: vi.fn().mockReturnValue({
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    provider: 'Anthropic',
    providerId: 'anthropic',
    providerOptions: {
      anthropic: { thinking: { type: 'disabled' }, effort: 'low' }
    }
  })
}))

vi.mock('@/lib/utils/telemetry', async importOriginal => ({
  ...((await importOriginal()) as object),
  isTracingEnabled: vi.fn().mockReturnValue(false),
  telemetryRecordingOptions: vi
    .fn()
    .mockReturnValue({ recordInputs: true, recordOutputs: true })
}))

import { generateText } from 'ai'

import { getModel } from '@/lib/utils/registry'

import { generateChatTitle } from '../title-generator'

const mockGenerateText = vi.mocked(generateText)

describe('generateChatTitle', () => {
  it('returns the generated title on success', async () => {
    mockGenerateText.mockResolvedValue({
      text: 'AI Research Tools'
    } as any)

    const title = await generateChatTitle({
      userMessageContent: 'What are the best AI research tools?'
    })
    expect(title).toBe('AI Research Tools')
  })

  it('uses the small-task model and its providerOptions', async () => {
    mockGenerateText.mockResolvedValue({
      text: 'AI Research Tools'
    } as any)

    await generateChatTitle({
      userMessageContent: 'What are the best AI research tools?'
    })

    expect(mockGenerateText).toHaveBeenCalledWith(
      expect.objectContaining({
        providerOptions: {
          anthropic: { thinking: { type: 'disabled' }, effort: 'low' }
        }
      })
    )
    expect(getModel).toHaveBeenCalledWith('anthropic:claude-haiku-5-5')
  })

  it('strips surrounding quotes from generated title', async () => {
    mockGenerateText.mockResolvedValue({
      text: '"Quoted Title"'
    } as any)

    const title = await generateChatTitle({
      userMessageContent: 'test'
    })
    expect(title).toBe('Quoted Title')
  })

  it('strips single quotes too', async () => {
    mockGenerateText.mockResolvedValue({
      text: "'Single Quoted'"
    } as any)

    const title = await generateChatTitle({
      userMessageContent: 'test'
    })
    expect(title).toBe('Single Quoted')
  })

  it('trims whitespace from generated title', async () => {
    mockGenerateText.mockResolvedValue({
      text: '  Spaced Title  '
    } as any)

    const title = await generateChatTitle({
      userMessageContent: 'test'
    })
    expect(title).toBe('Spaced Title')
  })

  it('returns fallback when LLM returns empty string', async () => {
    mockGenerateText.mockResolvedValue({
      text: ''
    } as any)

    const title = await generateChatTitle({
      userMessageContent: 'Hello world'
    })
    expect(title).toBe('Hello world')
  })

  it('returns fallback truncated to 75 chars on empty generation', async () => {
    mockGenerateText.mockResolvedValue({
      text: '   '
    } as any)

    const longMessage = 'A'.repeat(100)
    const title = await generateChatTitle({
      userMessageContent: longMessage
    })
    expect(title).toBe('A'.repeat(75))
  })

  it('returns "New Chat" when message is empty and LLM fails', async () => {
    mockGenerateText.mockRejectedValue(new Error('API error'))

    const title = await generateChatTitle({
      userMessageContent: ''
    })
    expect(title).toBe('New Chat')
  })

  it('returns fallback on AbortError', async () => {
    const abortError = new Error('Aborted')
    abortError.name = 'AbortError'
    mockGenerateText.mockRejectedValue(abortError)

    const title = await generateChatTitle({
      userMessageContent: 'Some question'
    })
    expect(title).toBe('Some question')
  })

  it('returns fallback on ResponseAborted error', async () => {
    const abortError = new Error('Response aborted')
    abortError.name = 'ResponseAborted'
    mockGenerateText.mockRejectedValue(abortError)

    const title = await generateChatTitle({
      userMessageContent: 'My query'
    })
    expect(title).toBe('My query')
  })

  it('returns fallback on generic error', async () => {
    mockGenerateText.mockRejectedValue(new Error('Network failure'))

    const title = await generateChatTitle({
      userMessageContent: 'What is TypeScript?'
    })
    expect(title).toBe('What is TypeScript?')
  })
})
