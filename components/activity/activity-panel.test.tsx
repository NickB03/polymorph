import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { RunNode } from '@/lib/utils/run-tree'

import { ActivityPanel } from './activity-panel'

const selectNode = vi.fn()
let runNodes: RunNode[] = []
let selectedNodeId: string | null = null

vi.mock('./activity-context', () => ({
  useActivity: () => ({
    state: {
      isOpen: true,
      isResearchMode: true,
      items: [],
      searchModeLabel: null,
      runNodes,
      selectedNodeId
    },
    close: vi.fn(),
    selectNode
  })
}))

describe('ActivityPanel', () => {
  beforeEach(() => {
    runNodes = []
    selectedNodeId = null
    selectNode.mockReset()
  })

  it('is titled Under the hood', () => {
    render(<ActivityPanel />)
    expect(screen.getByRole('heading')).toHaveTextContent('Under the hood')
    expect(screen.queryByText('Research Activity')).toBeNull()
  })

  it('shows no run tree when there are no run nodes', () => {
    render(<ActivityPanel />)
    expect(screen.queryByRole('list', { name: 'Run tree' })).toBeNull()
    expect(
      screen.getByText('Activity will appear here during research')
    ).toBeInTheDocument()
  })

  it('shows the run tree above the feed, wired to the selection', () => {
    runNodes = [
      {
        id: 'msg-1',
        parentId: null,
        kind: 'lead',
        label: 'Lead agent',
        status: 'done'
      },
      {
        id: 'call-a',
        parentId: 'msg-1',
        kind: 'subagent',
        label: 'Compare pricing',
        status: 'done'
      }
    ]
    selectedNodeId = 'call-a'
    render(<ActivityPanel />)

    const tree = screen.getByRole('list', { name: 'Run tree' })
    const feed = screen.getByText('Activity will appear here during research')
    expect(
      tree.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    const selected = screen.getByRole('button', { name: /Compare pricing/ })
    expect(selected).toHaveAttribute('aria-current', 'true')

    fireEvent.click(screen.getByRole('button', { name: /Lead agent/ }))
    expect(selectNode).toHaveBeenCalledWith('msg-1')
  })
})
