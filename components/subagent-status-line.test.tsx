import { fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'

import type { SubagentToolPart } from '@/lib/types/subagent'

import { countSourcesRead, SubagentStatusLine } from './subagent-status-line'

function searchPart(id: string, query: string, finished = true) {
  return {
    type: 'tool-search',
    toolCallId: id,
    state: 'output-available',
    input: { query },
    output: finished
      ? { state: 'complete', query, results: [], images: [] }
      : { state: 'searching', query },
    ...(finished ? {} : { preliminary: true })
  }
}

function fetchPart(id: string, url: string) {
  return {
    type: 'tool-fetch',
    toolCallId: id,
    state: 'output-available',
    input: { url },
    output: {
      state: 'complete',
      query: url,
      results: [{ title: 'Page', url, content: 'Body' }],
      images: []
    }
  }
}

function failedFetchPart(id: string, url: string) {
  return {
    type: 'tool-fetch',
    toolCallId: id,
    state: 'output-error',
    input: { url },
    errorText: 'This step failed.'
  }
}

function subagentMessage(parts: unknown[]): UIMessage {
  return { id: 'sub-1', role: 'assistant', parts } as UIMessage
}

function makePart(overrides: Record<string, unknown> = {}): SubagentToolPart {
  return {
    type: 'tool-webResearcher',
    toolCallId: 'call-1',
    state: 'output-available',
    input: { task: 'Find X' },
    output: subagentMessage([]),
    ...overrides
  } as unknown as SubagentToolPart
}

const finishedOutput = subagentMessage([
  searchPart('s1', 'x pricing'),
  fetchPart('f1', 'https://example.com/a'),
  fetchPart('f2', 'https://example.com/b'),
  { type: 'text', text: 'X costs $10 (https://example.com/a).' }
])

describe('SubagentStatusLine', () => {
  it('shows a spinner and the task while running', () => {
    render(
      <SubagentStatusLine
        part={makePart({ preliminary: true })}
        isMessageStreaming
      />
    )

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Find X')
    expect(status.querySelector('.animate-spin')).toBeTruthy()
  })

  it('shows a spinner while the input is still streaming', () => {
    render(
      <SubagentStatusLine
        part={makePart({ state: 'input-available', output: undefined })}
        isMessageStreaming
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent('Find X')
  })

  it('shows a check and "Read 3 sources" when done', () => {
    render(
      <SubagentStatusLine
        part={makePart({ output: finishedOutput })}
        isMessageStreaming={false}
      />
    )

    expect(screen.queryByRole('status')).toBeNull()
    const button = screen.getByRole('button')
    expect(button).toHaveTextContent('Find X')
    expect(button).toHaveTextContent('Read 3 sources')
    expect(button.querySelector('[data-icon="done"]')).toBeTruthy()
  })

  it('uses the singular for one source', () => {
    render(
      <SubagentStatusLine
        part={makePart({
          output: subagentMessage([fetchPart('f1', 'https://example.com/a')])
        })}
        isMessageStreaming={false}
      />
    )

    expect(screen.getByRole('button')).toHaveTextContent('Read 1 source')
  })

  it('shows "Stopped" when not streaming but still preliminary', () => {
    render(
      <SubagentStatusLine
        part={makePart({ preliminary: true })}
        isMessageStreaming={false}
      />
    )

    expect(screen.queryByRole('status')).toBeNull()
    const button = screen.getByRole('button')
    expect(button).toHaveTextContent('Stopped')
    expect(button).toHaveTextContent('Find X')
    expect(button.querySelector('.animate-spin')).toBeNull()
  })

  it('shows "Stopped" when the input never finished and streaming ended', () => {
    render(
      <SubagentStatusLine
        part={makePart({ state: 'input-streaming', output: undefined })}
        isMessageStreaming={false}
      />
    )

    expect(screen.getByRole('button')).toHaveTextContent('Stopped')
  })

  it('shows a failure line naming the task and does not show the raw error text', () => {
    render(
      <SubagentStatusLine
        part={makePart({
          state: 'output-error',
          output: undefined,
          errorText: 'AnthropicError: 529 overloaded_error req_abc123'
        })}
        isMessageStreaming={false}
      />
    )

    const button = screen.getByRole('button')
    expect(button).toHaveTextContent("Couldn't finish: Find X")
    expect(document.body).not.toHaveTextContent('overloaded_error')
    expect(document.body).not.toHaveTextContent('req_abc123')
  })

  it('is collapsed by default and expands to the nested steps on click', () => {
    render(
      <SubagentStatusLine
        part={makePart({ output: finishedOutput })}
        isMessageStreaming={false}
      />
    )

    const button = screen.getByRole('button', { expanded: false })
    expect(screen.queryByText('x pricing')).toBeNull()

    fireEvent.click(button)

    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('x pricing')).toBeInTheDocument()
    expect(
      screen.getByText('X costs $10 (https://example.com/a).')
    ).toBeInTheDocument()

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('x pricing')).toBeNull()
  })

  it('shows failed nested steps when expanded', () => {
    render(
      <SubagentStatusLine
        part={makePart({
          output: subagentMessage([
            failedFetchPart('f1', 'https://example.com/a')
          ])
        })}
        isMessageStreaming={false}
      />
    )

    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getAllByText(/This step failed\./).length).toBeGreaterThan(0)
  })

  it('calls onSelect with the toolCallId on click', () => {
    const onSelect = vi.fn()
    render(
      <SubagentStatusLine
        part={makePart({ output: finishedOutput })}
        isMessageStreaming={false}
        onSelect={onSelect}
      />
    )

    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(onSelect).toHaveBeenCalledWith('call-1')
  })
})

describe('countSourcesRead', () => {
  it('counts finished nested search and fetch parts', () => {
    expect(countSourcesRead(finishedOutput)).toBe(3)
  })

  it('skips unfinished and failed steps', () => {
    const output = subagentMessage([
      searchPart('s1', 'q', false),
      failedFetchPart('f1', 'https://example.com/a'),
      fetchPart('f2', 'https://example.com/b'),
      { type: 'text', text: 'Summary' }
    ])
    expect(countSourcesRead(output)).toBe(1)
  })

  it('returns 0 without output', () => {
    expect(countSourcesRead(undefined)).toBe(0)
  })
})
