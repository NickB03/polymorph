'use client'

import { useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'
import type { RunNode, RunNodeStatus } from '@/lib/utils/run-tree'

import { type Phase, PhaseIcon } from '@/components/subagent-status-line'

type RunTreeProps = {
  nodes: RunNode[]
  selectedId: string | null
  onSelect: (id: string) => void
}

const KIND_LABEL: Record<RunNode['kind'], string> = {
  lead: 'agent',
  subagent: 'subagent',
  tool: 'tool'
}

/** Same words and icons as the subagent status line. */
const STATUS_PHASE: Record<RunNodeStatus, Phase> = {
  running: 'running',
  done: 'done',
  stopped: 'stopped',
  error: 'failed'
}

/**
 * Formats a run time: tenths of a second under a minute ("1.2s"), then
 * minutes and zero-padded whole seconds ("1m 05s").
 */
export function formatDuration(ms: number): string {
  const tenths = Math.round(Math.max(0, ms) / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  const seconds = Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
}

/** Times are client-observed, so only runs watched live have both. */
function getDuration(node: RunNode): string | null {
  if (node.startedAt === undefined || node.endedAt === undefined) return null
  return formatDuration(node.endedAt - node.startedAt)
}

/**
 * Groups the flat node list by parent. A node whose parent isn't in the
 * list is shown at the top level rather than dropped.
 */
function groupByParent(nodes: RunNode[]) {
  const ids = new Set(nodes.map(node => node.id))
  const roots: RunNode[] = []
  const children = new Map<string, RunNode[]>()
  for (const node of nodes) {
    if (node.parentId === null || !ids.has(node.parentId)) {
      roots.push(node)
      continue
    }
    const siblings = children.get(node.parentId) ?? []
    siblings.push(node)
    children.set(node.parentId, siblings)
  }
  return { roots, children }
}

export function RunTree({ nodes, selectedId, onSelect }: RunTreeProps) {
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const { roots, children } = groupByParent(nodes)

  // The selection can come from elsewhere (a status line in the chat), so
  // bring the selected row into view. jsdom has no scrollIntoView.
  useEffect(() => {
    if (!selectedId) return
    rowRefs.current.get(selectedId)?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])

  const renderNodes = (list: RunNode[], depth: number) =>
    list.map(node => {
      const nested = children.get(node.id)
      return (
        <li key={node.id}>
          <RunTreeRow
            node={node}
            depth={depth}
            isSelected={node.id === selectedId}
            onSelect={onSelect}
            rowRef={el => {
              if (el) rowRefs.current.set(node.id, el)
              else rowRefs.current.delete(node.id)
            }}
          />
          {nested && (
            <ul className="flex flex-col gap-0.5">
              {renderNodes(nested, depth + 1)}
            </ul>
          )}
        </li>
      )
    })

  return (
    <ul aria-label="Run tree" className="flex flex-col gap-0.5">
      {renderNodes(roots, 0)}
    </ul>
  )
}

type RunTreeRowProps = {
  node: RunNode
  depth: number
  isSelected: boolean
  onSelect: (id: string) => void
  rowRef: (el: HTMLButtonElement | null) => void
}

function RunTreeRow({
  node,
  depth,
  isSelected,
  onSelect,
  rowRef
}: RunTreeRowProps) {
  const phase = STATUS_PHASE[node.status]
  const duration = getDuration(node)

  return (
    <button
      ref={rowRef}
      type="button"
      onClick={() => onSelect(node.id)}
      aria-current={isSelected ? 'true' : undefined}
      style={{ paddingLeft: `${8 + depth * 20}px` }}
      className={cn(
        'flex w-full min-w-0 items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-left text-xs text-foreground transition-colors cursor-pointer hover:bg-muted',
        isSelected && 'bg-accent-blue-subtle hover:bg-accent-blue-subtle'
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <PhaseIcon phase={phase} />
        <span
          className={cn(
            'truncate',
            node.kind === 'tool' ? 'font-normal' : 'font-medium'
          )}
        >
          {node.label}
        </span>
        <span className="sr-only">, {phase}</span>
        <span
          aria-hidden="true"
          className="shrink-0 rounded bg-secondary px-1.5 py-px text-[11px] text-muted-foreground"
        >
          {KIND_LABEL[node.kind]}
        </span>
      </span>
      {duration && (
        <span
          data-duration
          className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
        >
          {duration}
        </span>
      )}
    </button>
  )
}
