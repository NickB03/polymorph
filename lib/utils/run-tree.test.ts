import { describe, expect, it } from 'vitest'

import type { UIMessage } from '@/lib/types/ai'

import { buildRunNodes } from './run-tree'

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
    output: { state: 'complete', query: url, results: [], images: [] }
  }
}

function subagentPart(
  id: string,
  task: string,
  nested: unknown[],
  overrides: Record<string, unknown> = {}
) {
  return {
    type: 'tool-webResearcher',
    toolCallId: id,
    state: 'output-available',
    input: { task },
    output: { id: `${id}-msg`, role: 'assistant', parts: nested },
    ...overrides
  }
}

function leadMessage(parts: unknown[]): UIMessage {
  return { id: 'msg-1', role: 'assistant', parts } as UIMessage
}

describe('buildRunNodes', () => {
  it('builds lead, subagents and their nested search and fetch steps', () => {
    const message = leadMessage([
      { type: 'text', text: 'Looking into it.' },
      subagentPart('sub-1', 'Find X pricing', [
        searchPart('s1', 'x pricing'),
        fetchPart('f1', 'https://www.example.com/a')
      ]),
      subagentPart('sub-2', 'Find Y pricing', [searchPart('s2', 'y pricing')])
    ])

    expect(buildRunNodes(message, false)).toEqual([
      {
        id: 'msg-1',
        parentId: null,
        kind: 'lead',
        label: 'Lead agent',
        status: 'done'
      },
      {
        id: 'sub-1',
        parentId: 'msg-1',
        kind: 'subagent',
        label: 'Find X pricing',
        status: 'done'
      },
      {
        id: 's1',
        parentId: 'sub-1',
        kind: 'tool',
        label: 'Search: x pricing',
        status: 'done'
      },
      {
        id: 'f1',
        parentId: 'sub-1',
        kind: 'tool',
        label: 'Fetch: example.com',
        status: 'done'
      },
      {
        id: 'sub-2',
        parentId: 'msg-1',
        kind: 'subagent',
        label: 'Find Y pricing',
        status: 'done'
      },
      {
        id: 's2',
        parentId: 'sub-2',
        kind: 'tool',
        label: 'Search: y pricing',
        status: 'done'
      }
    ])
  })

  it("includes the lead's own search and fetch steps under the lead", () => {
    const message = leadMessage([
      searchPart('s1', 'quick look'),
      fetchPart('f1', 'https://docs.example.org/page'),
      { type: 'tool-todoWrite', toolCallId: 't1', state: 'output-available' }
    ])

    const nodes = buildRunNodes(message, false)

    expect(nodes.map(n => [n.id, n.parentId, n.kind, n.label])).toEqual([
      ['msg-1', null, 'lead', 'Lead agent'],
      ['s1', 'msg-1', 'tool', 'Search: quick look'],
      ['f1', 'msg-1', 'tool', 'Fetch: docs.example.org']
    ])
  })

  it('maps a failed subagent to error', () => {
    const message = leadMessage([
      {
        type: 'tool-webResearcher',
        toolCallId: 'sub-1',
        state: 'output-error',
        input: { task: 'Find X' },
        errorText: 'Rate limited'
      },
      {
        type: 'tool-fetch',
        toolCallId: 'f1',
        state: 'output-error',
        input: { url: 'https://example.com' },
        errorText: 'Failed'
      }
    ])

    const nodes = buildRunNodes(message, false)

    expect(nodes.find(n => n.id === 'sub-1')?.status).toBe('error')
    expect(nodes.find(n => n.id === 'f1')?.status).toBe('error')
  })

  it('maps a preliminary subagent to running while streaming', () => {
    const message = leadMessage([
      subagentPart('sub-1', 'Find X', [searchPart('s1', 'x', false)], {
        preliminary: true
      })
    ])

    const nodes = buildRunNodes(message, true)

    expect(nodes.map(n => [n.id, n.status])).toEqual([
      ['msg-1', 'running'],
      ['sub-1', 'running'],
      ['s1', 'running']
    ])
  })

  it('maps a preliminary subagent to stopped once streaming has ended', () => {
    const message = leadMessage([
      subagentPart(
        'sub-1',
        'Find X',
        [searchPart('s1', 'x', false), fetchPart('f1', 'https://a.com')],
        { preliminary: true }
      )
    ])

    const nodes = buildRunNodes(message, false)

    expect(nodes.map(n => [n.id, n.status])).toEqual([
      ['msg-1', 'stopped'],
      ['sub-1', 'stopped'],
      ['s1', 'stopped'],
      ['f1', 'done']
    ])
  })

  it('uses plain fallback labels and never times', () => {
    const message = leadMessage([
      subagentPart('sub-1', '   ', [
        { type: 'tool-search', toolCallId: 's1', state: 'input-streaming' },
        {
          type: 'tool-fetch',
          toolCallId: 'f1',
          state: 'input-available',
          input: { url: 'not a url' }
        }
      ])
    ])

    const nodes = buildRunNodes(message, true)

    expect(nodes.map(n => n.label)).toEqual([
      'Lead agent',
      'Research task',
      'Search',
      'Fetch: not a url'
    ])
    for (const node of nodes) {
      expect(node).not.toHaveProperty('startedAt')
      expect(node).not.toHaveProperty('endedAt')
    }
  })

  it('keeps fallback labels while tool input is still streaming', () => {
    const streamingParts = (query: string, url: string, task: string) =>
      leadMessage([
        {
          type: 'tool-search',
          toolCallId: 's1',
          state: 'input-streaming',
          input: { query }
        },
        {
          type: 'tool-fetch',
          toolCallId: 'f1',
          state: 'input-streaming',
          input: { url }
        },
        {
          type: 'tool-webResearcher',
          toolCallId: 'sub-1',
          state: 'input-streaming',
          input: { task }
        }
      ])

    const first = buildRunNodes(streamingParts('cl', 'https://ex', 'Fi'), true)
    const second = buildRunNodes(
      streamingParts('climate', 'https://example.com/a', 'Find X pricing'),
      true
    )

    const fallback = ['Lead agent', 'Search', 'Fetch', 'Research task']
    expect(first.map(n => n.label)).toEqual(fallback)
    expect(second.map(n => n.label)).toEqual(fallback)
  })

  it('uses the real label once tool input is available', () => {
    const message = leadMessage([
      {
        type: 'tool-search',
        toolCallId: 's1',
        state: 'input-available',
        input: { query: 'climate' }
      },
      {
        type: 'tool-webResearcher',
        toolCallId: 'sub-1',
        state: 'input-available',
        input: { task: 'Find X pricing' }
      }
    ])

    expect(buildRunNodes(message, true).map(n => n.label)).toEqual([
      'Lead agent',
      'Search: climate',
      'Find X pricing'
    ])
  })

  describe('lead status', () => {
    it('is done when only a nested step under a finished subagent is incomplete', () => {
      const message = leadMessage([
        subagentPart('sub-1', 'Find X', [searchPart('s1', 'x', false)])
      ])

      const nodes = buildRunNodes(message, false)

      expect(nodes.map(n => [n.id, n.status])).toEqual([
        ['msg-1', 'done'],
        ['sub-1', 'done'],
        ['s1', 'stopped']
      ])
    })

    it('is stopped when a direct child stopped', () => {
      const message = leadMessage([
        subagentPart('sub-1', 'Find X', []),
        searchPart('s1', 'x', false)
      ])

      const nodes = buildRunNodes(message, false)

      expect(nodes.find(n => n.kind === 'lead')?.status).toBe('stopped')
    })

    it('is stopped when another top-level tool part never finished', () => {
      const message = leadMessage([
        subagentPart('sub-1', 'Find X', []),
        {
          type: 'tool-todoWrite',
          toolCallId: 't1',
          state: 'input-available',
          input: {}
        }
      ])

      expect(buildRunNodes(message, false)[0].status).toBe('stopped')
      expect(buildRunNodes(message, true)[0].status).toBe('running')
    })

    it('is done when a direct child failed', () => {
      const message = leadMessage([
        {
          type: 'tool-webResearcher',
          toolCallId: 'sub-1',
          state: 'output-error',
          input: { task: 'Find X' },
          errorText: 'Rate limited'
        }
      ])

      expect(buildRunNodes(message, false)[0].status).toBe('done')
    })

    it.each(['displayOptionList', 'displayQuestionWizard'])(
      'is done when a %s part waits for the user at input-available',
      toolName => {
        const message = leadMessage([
          {
            type: `tool-${toolName}`,
            toolCallId: 'ask-1',
            state: 'input-available',
            input: {}
          }
        ])

        expect(buildRunNodes(message, false)[0].status).toBe('done')
      }
    )

    it('is still stopped when an interactive part never got its input', () => {
      const message = leadMessage([
        {
          type: 'tool-displayOptionList',
          toolCallId: 'ask-1',
          state: 'input-streaming',
          input: {}
        }
      ])

      expect(buildRunNodes(message, false)[0].status).toBe('stopped')
    })

    it.each(['approval-requested', 'approval-responded'])(
      'is done when a tool part waits on the user in %s',
      state => {
        const message = leadMessage([
          {
            type: 'tool-todoWrite',
            toolCallId: 't1',
            state,
            input: {},
            approval: { id: 'ap-1' }
          }
        ])

        expect(buildRunNodes(message, false)[0].status).toBe('done')
      }
    )
  })

  it('tolerates malformed saved data', () => {
    const message = leadMessage([
      null,
      'text',
      { type: 'tool-search' },
      subagentPart('sub-1', 'Find X', [null, 42, searchPart('s1', 'x')]),
      {
        type: 'tool-webResearcher',
        toolCallId: 'sub-2',
        state: 'output-available',
        input: { task: 'Find Y' },
        output: { parts: 'nope' }
      },
      {
        type: 'tool-webResearcher',
        toolCallId: 'sub-3',
        state: 'output-available',
        input: { task: 'Find Z' },
        output: null
      }
    ])

    const nodes = buildRunNodes(message, false)

    expect(nodes.map(n => n.id)).toEqual([
      'msg-1',
      'sub-1',
      's1',
      'sub-2',
      'sub-3'
    ])
  })

  it('returns only the lead when the message has no parts array', () => {
    const message = {
      id: 'msg-1',
      role: 'assistant',
      parts: undefined
    } as unknown as UIMessage

    expect(buildRunNodes(message, false)).toEqual([
      {
        id: 'msg-1',
        parentId: null,
        kind: 'lead',
        label: 'Lead agent',
        status: 'done'
      }
    ])
  })

  it('keeps the first node when two parts share a tool call id', () => {
    const message = leadMessage([
      searchPart('dup', 'first'),
      subagentPart('sub-1', 'Find X', [searchPart('dup', 'second')])
    ])

    const nodes = buildRunNodes(message, false)

    expect(nodes.filter(n => n.id === 'dup')).toHaveLength(1)
    expect(nodes.find(n => n.id === 'dup')?.label).toBe('Search: first')
  })
})
