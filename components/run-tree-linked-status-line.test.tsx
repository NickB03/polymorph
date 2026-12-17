import { useEffect } from 'react'

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { SubagentToolPart } from '@/lib/types/subagent'

import {
  ActivityProvider,
  type RunNode,
  useActivity
} from './activity/activity-context'
import { CanvasProvider, useCanvas } from './canvas/canvas-context'
import { RunTreeLinkedStatusLine } from './run-tree-linked-status-line'

function subagentPart(toolCallId: string, task: string): SubagentToolPart {
  return {
    type: 'tool-webResearcher',
    toolCallId,
    state: 'output-available',
    input: { task },
    output: {
      id: `sub-${toolCallId}`,
      role: 'assistant',
      parts: [{ type: 'text', text: `Summary for ${task}` }]
    }
  } as unknown as SubagentToolPart
}

const latestTree: RunNode[] = [
  { id: 'msg', parentId: null, kind: 'lead', label: 'msg', status: 'done' },
  {
    id: 'call-1',
    parentId: 'msg',
    kind: 'subagent',
    label: 'call-1',
    status: 'done'
  }
]

/** Seeds the run tree as the feed would and shows the activity state. */
function ActivityProbe() {
  const { state, setRunNodes } = useActivity()
  useEffect(() => {
    setRunNodes(latestTree)
  }, [setRunNodes])
  return (
    <div
      data-testid="activity-probe"
      data-open={String(state.isOpen)}
      data-selected={state.selectedNodeId ?? ''}
    />
  )
}

/** Opens and closes the canvas workspace without fetching an artifact. */
function CanvasProbe() {
  const { isWorkspaceOpen, setPendingWorkspace, clearPendingWorkspace } =
    useCanvas()
  return (
    <div data-testid="canvas-probe" data-open={String(isWorkspaceOpen)}>
      <button
        type="button"
        onClick={() => setPendingWorkspace({ artifactId: 'a1', title: 'App' })}
      >
        open-workspace
      </button>
      <button type="button" onClick={clearPendingWorkspace}>
        close-workspace
      </button>
    </div>
  )
}

function renderLine({ withCanvas = true } = {}) {
  const tree = (
    <ActivityProvider>
      <RunTreeLinkedStatusLine
        part={subagentPart('call-1', 'Find pricing')}
        isMessageStreaming={false}
      />
      <ActivityProbe />
      {withCanvas && <CanvasProbe />}
    </ActivityProvider>
  )
  return render(withCanvas ? <CanvasProvider>{tree}</CanvasProvider> : tree)
}

const probe = () => screen.getByTestId('activity-probe')

describe('RunTreeLinkedStatusLine', () => {
  it('with the canvas workspace closed, a click selects the run and opens the panel', () => {
    renderLine()

    const button = screen.getByRole('button', { name: /Find pricing/ })
    expect(button).not.toHaveAttribute('aria-expanded')
    fireEvent.click(button)

    expect(probe()).toHaveAttribute('data-open', 'true')
    expect(probe()).toHaveAttribute('data-selected', 'call-1')
    expect(screen.queryByText('Summary for Find pricing')).toBeNull()
  })

  it('with the canvas workspace open, a click expands the line inline and leaves the panel alone', () => {
    const { container } = renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'open-workspace' }))
    expect(screen.getByTestId('canvas-probe')).toHaveAttribute(
      'data-open',
      'true'
    )

    const button = screen.getByRole('button', {
      name: /Find pricing/,
      expanded: false
    })
    expect(container.querySelector('[data-icon="expand"]')).toBeTruthy()
    expect(container.querySelector('[data-icon="opens-panel"]')).toBeNull()

    fireEvent.click(button)

    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Summary for Find pricing')).toBeInTheDocument()
    expect(probe()).toHaveAttribute('data-open', 'false')
    expect(probe()).toHaveAttribute('data-selected', '')

    // Closing the workspace later doesn't pop the panel open.
    fireEvent.click(screen.getByRole('button', { name: 'close-workspace' }))
    expect(probe()).toHaveAttribute('data-open', 'false')
    expect(probe()).toHaveAttribute('data-selected', '')
  })

  it('once the canvas workspace closes, the line opens the run tree again', () => {
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'open-workspace' }))
    fireEvent.click(screen.getByRole('button', { name: 'close-workspace' }))

    const button = screen.getByRole('button', { name: /Find pricing/ })
    expect(button).not.toHaveAttribute('aria-expanded')
    fireEvent.click(button)

    expect(probe()).toHaveAttribute('data-open', 'true')
    expect(probe()).toHaveAttribute('data-selected', 'call-1')
  })

  it('without a canvas provider, treats the workspace as closed', () => {
    renderLine({ withCanvas: false })

    fireEvent.click(screen.getByRole('button', { name: /Find pricing/ }))

    expect(probe()).toHaveAttribute('data-open', 'true')
    expect(probe()).toHaveAttribute('data-selected', 'call-1')
  })
})
