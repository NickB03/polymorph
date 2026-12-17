'use client'

import { useEffect, useRef } from 'react'

import type { ToolPart, UIMessage, UIMessageMetadata } from '@/lib/types/ai'
import type { ChatStatus } from '@/lib/utils'
import { isChatLoading } from '@/lib/utils'
import { buildRunNodes, type RunNode } from '@/lib/utils/run-tree'

import { useUnderTheHood } from '@/hooks/use-under-the-hood'

import type { ActivityItem } from '@/components/activity/activity-context'
import { useActivity } from '@/components/activity/activity-context'
import { useCanvas } from '@/components/canvas/canvas-context'
import { safeParseSerializableCitation } from '@/components/tool-ui/citation/schema'
import { safeParseSerializableLinkPreview } from '@/components/tool-ui/link-preview/schema'

function getToolPartState(part: ToolPart): 'active' | 'complete' | 'error' {
  switch (part.state) {
    case 'output-available':
      return 'complete'
    case 'output-error':
      return 'error'
    default:
      return 'active'
  }
}

function getActivityItemId(
  type: 'search' | 'fetch' | 'link-preview' | 'citation',
  rawId: string
) {
  return `${type}:${rawId}`
}

type NodeTimes = { startedAt?: number; endedAt?: number }

/**
 * Adds client-observed times to run nodes. A node gets startedAt when it is
 * first seen running (only possible while its message streams live) and
 * endedAt when a timed node reaches a final status. Nodes first seen already
 * finished, as in saved chats, get no times. Mutates the times map.
 */
function stampRunNodeTimes(
  nodes: RunNode[],
  times: Map<string, NodeTimes>,
  now: number
): RunNode[] {
  return nodes.map(node => {
    let entry = times.get(node.id)
    if (!entry) {
      entry = node.status === 'running' ? { startedAt: now } : {}
      times.set(node.id, entry)
    } else if (
      entry.startedAt !== undefined &&
      entry.endedAt === undefined &&
      node.status !== 'running'
    ) {
      entry.endedAt = now
    }
    return {
      ...node,
      ...(entry.startedAt !== undefined && { startedAt: entry.startedAt }),
      ...(entry.endedAt !== undefined && { endedAt: entry.endedAt })
    }
  })
}

function areRunNodesEqual(a: RunNode[], b: RunNode[]): boolean {
  return (
    a.length === b.length &&
    a.every((node, index) => {
      const other = b[index]
      return (
        node.id === other.id &&
        node.parentId === other.parentId &&
        node.kind === other.kind &&
        node.label === other.label &&
        node.status === other.status &&
        node.startedAt === other.startedAt &&
        node.endedAt === other.endedAt
      )
    })
  )
}

function shouldUpdateItem(
  item: ActivityItem | undefined,
  nextState: ActivityItem['state']
) {
  return !item || item.state !== nextState
}

export function useActivityFeed(
  messages: UIMessage[],
  status: ChatStatus | undefined,
  chatId: string | undefined
): { isResearchMode: boolean } {
  const {
    state,
    addItem,
    updateItem,
    setResearchMode,
    setRunNodes,
    reset,
    open
  } = useActivity()
  const canvas = useCanvas()
  const { enabled: isUnderTheHoodOn } = useUnderTheHood()
  const seenIds = useRef<Set<string>>(new Set())
  const hasAutoOpened = useRef(false)
  const pendingAutoOpen = useRef(false)
  const prevChatId = useRef<string | undefined>(undefined)
  const activityItemsRef = useRef<ActivityItem[]>(state.items)
  // chatId at the end of the most recent activity scan. Separate from
  // prevChatId (owned by the reset effect below) so the scan effect can
  // detect a chat change from inside its own body — reads are allowed in
  // effects, but the previous render-time compare flagged react-hooks/refs.
  const scanChatIdRef = useRef<string | undefined>(undefined)
  // Client-observed run tree times, keyed by node id. UI parts carry no
  // timestamps, so only runs watched live in this session get times.
  const runNodeTimes = useRef<Map<string, NodeTimes>>(new Map())
  const lastRunNodes = useRef<RunNode[]>([])

  // Reset on chatId change
  useEffect(() => {
    if (chatId !== prevChatId.current) {
      prevChatId.current = chatId
      seenIds.current.clear()
      runNodeTimes.current.clear()
      lastRunNodes.current = []
      hasAutoOpened.current = false
      pendingAutoOpen.current = false
      reset()
    }
  }, [chatId, reset])

  useEffect(() => {
    activityItemsRef.current = state.items
  }, [state.items])

  // A deferred auto-open only fires while the Under the hood switch is on.
  // Turning the switch off drops it, so turning it back on doesn't revive it.
  useEffect(() => {
    if (!isUnderTheHoodOn) {
      pendingAutoOpen.current = false
      return
    }
    if (
      !canvas.isWorkspaceOpen &&
      pendingAutoOpen.current &&
      !hasAutoOpened.current
    ) {
      pendingAutoOpen.current = false
      hasAutoOpened.current = true
      open()
    }
  }, [canvas.isWorkspaceOpen, isUnderTheHoodOn, open])

  // Scan latest assistant message
  useEffect(() => {
    const didChatChange = scanChatIdRef.current !== chatId
    scanChatIdRef.current = chatId

    const lastAssistant = messages.findLast(m => m.role === 'assistant')
    if (!lastAssistant) return

    // Detect research mode from metadata or todoWrite parts
    const metadata = lastAssistant.metadata as UIMessageMetadata | undefined
    const hasTodoWrite = lastAssistant.parts?.some(
      p => p.type === 'tool-todoWrite'
    )
    const isResearch = metadata?.userMode === 'research' || !!hasTodoWrite

    const label = isResearch ? 'Report' : 'Quick Search'
    if (isResearch !== state.isResearchMode) {
      setResearchMode(isResearch, label)
    }

    // The run tree follows the same message as the feed: the latest
    // assistant message. It is live only while it is also the last message.
    const isLastAssistantStreaming =
      messages[messages.length - 1] === lastAssistant && isChatLoading(status)
    const runNodes = stampRunNodeTimes(
      buildRunNodes(lastAssistant, isLastAssistantStreaming),
      runNodeTimes.current,
      Date.now()
    )
    if (!areRunNodesEqual(runNodes, lastRunNodes.current)) {
      lastRunNodes.current = runNodes
      setRunNodes(runNodes)
    }

    if (!lastAssistant.parts) return

    let addedNew = false
    const knownIds = new Set(seenIds.current)
    if (!didChatChange) {
      for (const item of activityItemsRef.current) {
        knownIds.add(item.id)
      }
    }
    const existingItems = new Map(
      activityItemsRef.current.map(item => [item.id, item])
    )

    for (const part of lastAssistant.parts) {
      if (part.type === 'tool-search') {
        const toolPart = part as ToolPart<'search'>
        const id = getActivityItemId('search', toolPart.toolCallId)
        const itemState = getToolPartState(toolPart)

        if (knownIds.has(id)) {
          seenIds.current.add(id)
          if (shouldUpdateItem(existingItems.get(id), itemState)) {
            updateItem(id, { state: itemState, data: toolPart })
          }
        } else {
          seenIds.current.add(id)
          knownIds.add(id)
          addItem({
            id,
            type: 'search',
            data: toolPart,
            state: itemState
          })
          addedNew = true
        }
      } else if (part.type === 'tool-fetch') {
        const toolPart = part as ToolPart<'fetch'>
        const id = getActivityItemId('fetch', toolPart.toolCallId)
        const itemState = getToolPartState(toolPart)

        if (knownIds.has(id)) {
          seenIds.current.add(id)
          if (shouldUpdateItem(existingItems.get(id), itemState)) {
            updateItem(id, { state: itemState, data: toolPart })
          }
        } else {
          seenIds.current.add(id)
          knownIds.add(id)
          addItem({
            id,
            type: 'fetch',
            data: toolPart,
            state: itemState
          })
          addedNew = true
        }
      } else if (
        part.type === 'tool-displayLinkPreview' &&
        (part as ToolPart).state === 'output-available'
      ) {
        const toolPart = part as ToolPart
        const parsed = safeParseSerializableLinkPreview(toolPart.output)
        if (parsed) {
          const id = getActivityItemId('link-preview', parsed.id)
          if (knownIds.has(id)) {
            seenIds.current.add(id)
            if (shouldUpdateItem(existingItems.get(id), 'complete')) {
              updateItem(id, { state: 'complete', data: parsed })
            }
          } else {
            seenIds.current.add(id)
            knownIds.add(id)
            addItem({
              id,
              type: 'link-preview',
              data: parsed,
              state: 'complete'
            })
            addedNew = true
          }
        }
      } else if (
        part.type === 'tool-displayCitations' &&
        (part as ToolPart).state === 'output-available'
      ) {
        const toolPart = part as ToolPart
        const output = toolPart.output as { citations?: unknown[] } | undefined
        if (output?.citations && Array.isArray(output.citations)) {
          for (const raw of output.citations) {
            const parsed = safeParseSerializableCitation(raw)
            if (parsed) {
              const id = getActivityItemId('citation', parsed.id)
              if (knownIds.has(id)) {
                seenIds.current.add(id)
                if (shouldUpdateItem(existingItems.get(id), 'complete')) {
                  updateItem(id, { state: 'complete', data: parsed })
                }
              } else {
                seenIds.current.add(id)
                knownIds.add(id)
                addItem({
                  id,
                  type: 'citation',
                  data: parsed,
                  state: 'complete'
                })
                addedNew = true
              }
            }
          }
        }
      }
    }

    // Auto-open panel on first activity in research mode, only when the
    // Under the hood switch is on. With it off the chat stays calm.
    if (addedNew && isResearch && isUnderTheHoodOn && !hasAutoOpened.current) {
      if (canvas.isWorkspaceOpen) {
        pendingAutoOpen.current = true
      } else {
        hasAutoOpened.current = true
        open()
      }
    }
  }, [
    messages,
    status,
    state.isResearchMode,
    addItem,
    updateItem,
    setResearchMode,
    setRunNodes,
    canvas.isWorkspaceOpen,
    isUnderTheHoodOn,
    open,
    chatId
  ])

  return { isResearchMode: state.isResearchMode }
}
