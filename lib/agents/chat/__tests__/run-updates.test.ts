import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'

import {
  RUN_UPDATE_INTERVAL_MS,
  SEARCH_RESULT_TEXT_LIMIT,
  slimSubagentMessage,
  throttleSubagentUpdates
} from '../subagents/run-updates'

const PAGE = 'PAGE-TEXT '.repeat(5000)
const LONG_SNIPPET = 'snippet '.repeat(200)

function fetchPart(state: 'fetching' | 'complete' = 'complete') {
  return {
    type: 'tool-fetch',
    toolCallId: 'f1',
    state: 'output-available',
    input: { url: 'https://example.com/a' },
    output:
      state === 'fetching'
        ? { state: 'fetching', url: 'https://example.com/a' }
        : {
            state: 'complete',
            query: 'https://example.com/a',
            images: [],
            results: [
              { title: 'Page A', url: 'https://example.com/a', content: PAGE }
            ]
          }
  } as UIMessage['parts'][number]
}

function searchPart() {
  const result = {
    title: 'Result B',
    url: 'https://example.com/b',
    content: LONG_SNIPPET
  }
  return {
    type: 'tool-search',
    toolCallId: 's1',
    state: 'output-available',
    input: { query: 'B' },
    output: {
      state: 'complete',
      query: 'B',
      images: ['https://example.com/b.png'],
      results: [result],
      citationMap: { 1: result }
    }
  } as UIMessage['parts'][number]
}

function message(...parts: UIMessage['parts']): UIMessage {
  return { id: 'm1', role: 'assistant', parts }
}

function text(value: string, state: 'streaming' | 'done' = 'streaming') {
  return { type: 'text', text: value, state } as UIMessage['parts'][number]
}

async function collect(
  snapshots: UIMessage[],
  now: () => number
): Promise<UIMessage[]> {
  async function* source() {
    yield* snapshots
  }
  const out: UIMessage[] = []
  for await (const m of throttleSubagentUpdates(source(), { now })) out.push(m)
  return out
}

describe('slimSubagentMessage', () => {
  it('drops fetched page text and keeps its length, title and url', () => {
    const original = message(fetchPart())
    const before = JSON.stringify(original)

    const slim = slimSubagentMessage(original)

    expect(JSON.stringify(original)).toBe(before)
    expect(JSON.stringify(slim)).not.toContain('PAGE-TEXT')
    const output = (slim.parts[0] as { output: any }).output
    expect(output.state).toBe('complete')
    expect(output.results[0]).toEqual({
      title: 'Page A',
      url: 'https://example.com/a',
      content: '',
      contentLength: PAGE.length
    })
  })

  it('caps search result text and keeps titles, urls and images', () => {
    const slim = slimSubagentMessage(message(searchPart()))
    const output = (slim.parts[0] as { output: any }).output
    expect(output.results[0].content).toHaveLength(SEARCH_RESULT_TEXT_LIMIT)
    expect(output.results[0].title).toBe('Result B')
    expect(output.results[0].url).toBe('https://example.com/b')
    expect(output.citationMap[1].content).toHaveLength(SEARCH_RESULT_TEXT_LIMIT)
    expect(output.images).toEqual(['https://example.com/b.png'])
  })

  it('leaves text, unfinished fetches and other parts as they are', () => {
    const parts = [text('Summary'), fetchPart('fetching')]
    const slim = slimSubagentMessage(message(...parts))
    expect(slim.parts).toEqual(parts)
  })
})

describe('throttleSubagentUpdates', () => {
  it('holds text-only changes inside the interval and always sends the last', async () => {
    const snapshots = [
      message(text('a')),
      message(text('ab')),
      message(text('abc')),
      message(text('abcd'))
    ]
    const out = await collect(snapshots, () => 0)
    expect(out.map(m => (m.parts[0] as { text: string }).text)).toEqual([
      'a',
      'abcd'
    ])
  })

  it('sends a text change once the interval has passed', async () => {
    let clock = 0
    const snapshots = [
      message(text('a')),
      message(text('ab')),
      message(text('abc'))
    ]
    async function* source() {
      for (const snapshot of snapshots) {
        yield snapshot
        clock += RUN_UPDATE_INTERVAL_MS / 2 + 1
      }
    }
    const out: UIMessage[] = []
    for await (const m of throttleSubagentUpdates(source(), {
      now: () => clock
    })) {
      out.push(m)
    }
    expect(out.map(m => (m.parts[0] as { text: string }).text)).toEqual([
      'a',
      'abc'
    ])
  })

  it('sends a new part or a state change at once', async () => {
    const snapshots = [
      message(text('a')),
      message(text('a', 'done')),
      message(text('a', 'done'), fetchPart('fetching')),
      message(text('a', 'done'), fetchPart('complete'))
    ]
    const out = await collect(snapshots, () => 0)
    expect(out).toHaveLength(4)
  })

  it('does not resend a snapshot the UI would draw the same', async () => {
    const out = await collect(
      [message(text('a')), message(text('a')), message(text('a'))],
      () => 0
    )
    expect(out).toHaveLength(1)
  })

  it('never sends page text', async () => {
    const out = await collect(
      [message(fetchPart('fetching')), message(fetchPart())],
      () => 0
    )
    expect(out).toHaveLength(2)
    for (const m of out) expect(JSON.stringify(m)).not.toContain('PAGE-TEXT')
  })
})
