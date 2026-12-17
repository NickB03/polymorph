'use client'

import { useCallback } from 'react'

import type { SubagentToolPart } from '@/lib/types/subagent'

import { useActivity } from './activity/activity-context'
import { useOptionalCanvas } from './canvas/canvas-context'
import { SubagentStatusLine } from './subagent-status-line'

/**
 * A subagent status line wired to the Under the hood run tree. Rendered only
 * while the switch is on, so with it off no message reads the activity state.
 *
 * A click opens the panel and selects the run. The tree holds only the latest
 * assistant message's runs; a line from an earlier message (or one clicked
 * before the tree caught up) still opens the panel but clears the selection,
 * so no unrelated run stays highlighted.
 *
 * While the canvas workspace is open it takes the right panel, so opening the
 * run tree would show nothing until the workspace closes. The line then
 * behaves as with the switch off (expands inline) and touches no activity
 * state. Outside a CanvasProvider the workspace counts as closed.
 */
export function RunTreeLinkedStatusLine({
  part,
  isMessageStreaming
}: {
  part: SubagentToolPart
  isMessageStreaming: boolean
}) {
  const { state, selectNode, open } = useActivity()
  const { runNodes } = state
  const isWorkspaceOpen = useOptionalCanvas()?.isWorkspaceOpen ?? false

  const handleSelect = useCallback(
    (toolCallId: string) => {
      const isInTree = runNodes.some(node => node.id === toolCallId)
      selectNode(isInTree ? toolCallId : null)
      open()
    },
    [runNodes, selectNode, open]
  )

  return (
    <SubagentStatusLine
      part={part}
      isMessageStreaming={isMessageStreaming}
      onSelect={isWorkspaceOpen ? undefined : handleSelect}
    />
  )
}
