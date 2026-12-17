import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RunNode } from '@/lib/utils/run-tree'

import { formatDuration, RunTree } from './run-tree'

const nodes: RunNode[] = [
  {
    id: 'msg-1',
    parentId: null,
    kind: 'lead',
    label: 'Lead agent',
    status: 'running'
  },
  {
    id: 'call-a',
    parentId: 'msg-1',
    kind: 'subagent',
    label: 'Compare pricing',
    status: 'done',
    startedAt: 1_000,
    endedAt: 2_200
  },
  {
    id: 'call-a-1',
    parentId: 'call-a',
    kind: 'tool',
    label: 'Search: pricing',
    status: 'done'
  },
  {
    id: 'call-b',
    parentId: 'msg-1',
    kind: 'subagent',
    label: 'Check limits',
    status: 'error',
    startedAt: 1_000
  },
  {
    id: 'call-c',
    parentId: 'msg-1',
    kind: 'tool',
    label: 'Fetch: example.com',
    status: 'stopped'
  }
]

function rowFor(label: string) {
  return screen.getByRole('button', { name: new RegExp(label) })
}

describe('RunTree', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the nodes as nested lists', () => {
    render(<RunTree nodes={nodes} selectedId={null} onSelect={() => {}} />)

    const rootList = screen.getByRole('list', { name: 'Run tree' })
    const rootItems = within(rootList).getAllByRole('listitem')
    // Lead plus everything nested under it.
    expect(rootItems).toHaveLength(5)

    const leadItem = rowFor('Lead agent').closest('li') as HTMLElement
    expect(leadItem.parentElement).toBe(rootList)

    const subagentItem = rowFor('Compare pricing').closest('li') as HTMLElement
    expect(subagentItem.parentElement?.closest('li')).toBe(leadItem)

    const toolItem = rowFor('Search: pricing').closest('li') as HTMLElement
    expect(toolItem.parentElement?.closest('li')).toBe(subagentItem)

    const leadToolItem = rowFor('Fetch: example.com').closest(
      'li'
    ) as HTMLElement
    expect(leadToolItem.parentElement?.closest('li')).toBe(leadItem)
  })

  it('shows a status icon and names the status for screen readers', () => {
    render(<RunTree nodes={nodes} selectedId={null} onSelect={() => {}} />)

    const lead = rowFor('Lead agent')
    expect(lead.querySelector('[data-icon="running"]')).not.toBeNull()
    expect(lead.querySelector('.animate-spin')).not.toBeNull()
    expect(lead).toHaveAccessibleName(/running/)

    const done = rowFor('Compare pricing')
    expect(done.querySelector('[data-icon="done"]')).not.toBeNull()
    expect(done).toHaveAccessibleName(/done/)

    const failed = rowFor('Check limits')
    expect(failed.querySelector('[data-icon="failed"]')).not.toBeNull()
    expect(failed).toHaveAccessibleName(/failed/)

    const stopped = rowFor('Fetch: example.com')
    expect(stopped.querySelector('[data-icon="stopped"]')).not.toBeNull()
    expect(stopped).toHaveAccessibleName(/stopped/)
  })

  it('shows a duration only when both times exist', () => {
    render(<RunTree nodes={nodes} selectedId={null} onSelect={() => {}} />)

    expect(rowFor('Compare pricing')).toHaveTextContent('1.2s')
    expect(rowFor('Check limits').querySelector('[data-duration]')).toBeNull()
    expect(rowFor('Lead agent').querySelector('[data-duration]')).toBeNull()
    expect(screen.getAllByText(/\d+(\.\d)?s$/)).toHaveLength(1)
  })

  it('marks only the selected row with aria-current', () => {
    render(<RunTree nodes={nodes} selectedId="call-a" onSelect={() => {}} />)

    expect(rowFor('Compare pricing')).toHaveAttribute('aria-current', 'true')
    expect(rowFor('Lead agent')).not.toHaveAttribute('aria-current')
    expect(rowFor('Check limits')).not.toHaveAttribute('aria-current')
  })

  it('calls onSelect with the node id when a row is clicked', () => {
    const onSelect = vi.fn()
    render(<RunTree nodes={nodes} selectedId={null} onSelect={onSelect} />)

    fireEvent.click(rowFor('Search: pricing'))
    expect(onSelect).toHaveBeenCalledWith('call-a-1')
  })

  it('scrolls the selected row into view when the selection changes', () => {
    const original = Element.prototype.scrollIntoView
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    try {
      const { rerender } = render(
        <RunTree nodes={nodes} selectedId={null} onSelect={() => {}} />
      )
      expect(scrollIntoView).not.toHaveBeenCalled()

      rerender(
        <RunTree nodes={nodes} selectedId="call-b" onSelect={() => {}} />
      )
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(rowFor('Check limits'))
    } finally {
      // jsdom has no scrollIntoView; put back whatever was there.
      Element.prototype.scrollIntoView = original
    }
  })

  it('does not throw when scrollIntoView is missing', () => {
    expect(() =>
      render(<RunTree nodes={nodes} selectedId="call-a" onSelect={() => {}} />)
    ).not.toThrow()
  })

  it('renders a node whose parent is missing at the top level', () => {
    render(
      <RunTree
        nodes={[
          {
            id: 'orphan',
            parentId: 'gone',
            kind: 'tool',
            label: 'Search: lost',
            status: 'done'
          }
        ]}
        selectedId={null}
        onSelect={() => {}}
      />
    )

    const rootList = screen.getByRole('list', { name: 'Run tree' })
    expect(rowFor('Search: lost').closest('li')?.parentElement).toBe(rootList)
  })
})

describe('formatDuration', () => {
  it('uses tenths of a second under a minute', () => {
    expect(formatDuration(0)).toBe('0.0s')
    expect(formatDuration(1_234)).toBe('1.2s')
    expect(formatDuration(59_940)).toBe('59.9s')
  })

  it('uses minutes and padded seconds from a minute up', () => {
    expect(formatDuration(59_960)).toBe('1m 00s')
    expect(formatDuration(65_000)).toBe('1m 05s')
    expect(formatDuration(754_000)).toBe('12m 34s')
  })
})
