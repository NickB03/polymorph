'use client'

import { useId, useState } from 'react'

import type { UIMessage } from 'ai'
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleStop,
  Loader2,
  PanelRightOpen
} from 'lucide-react'

import type { ToolPart } from '@/lib/types/ai'
import type { SubagentToolPart } from '@/lib/types/subagent'
import { cn } from '@/lib/utils'
import { getToolRunStatus } from '@/lib/utils/run-tree'

import { ToolSection } from './tool-section'

type SubagentStatusLineProps = {
  part: SubagentToolPart
  isMessageStreaming: boolean
  onSelect?: (toolCallId: string) => void
}

export type Phase = 'running' | 'stopped' | 'failed' | 'done'

const FALLBACK_TASK = 'Research task'

/**
 * Counts the sources a subagent read: its finished nested search and fetch
 * steps. A search counts as one source however many results it returned,
 * so the number matches the steps listed when the line is expanded.
 */
export function countSourcesRead(output?: UIMessage): number {
  return getParts(output).filter(isFinishedSourceStep).length
}

/** Saved output may be malformed; treat anything without a parts array as empty. */
function getParts(output?: UIMessage): UIMessage['parts'] {
  return Array.isArray(output?.parts) ? output.parts : []
}

function isFinishedSourceStep(part: UIMessage['parts'][number]): boolean {
  if (part.type !== 'tool-search' && part.type !== 'tool-fetch') return false
  if (!('state' in part) || part.state !== 'output-available') return false
  // Search and fetch stream a 'searching' / 'fetching' output first; only
  // their last output is 'complete'.
  const output = (part as { output?: { state?: string } }).output
  return output?.state === 'complete'
}

function getPhase(part: SubagentToolPart, isMessageStreaming: boolean): Phase {
  // Shared with the run tree. Subagent tools never use approvals (global
  // constraint), so a denied part counts as failed rather than a spinner. A
  // saved part can stay preliminary after Stop was pressed, so once the
  // message is no longer streaming an unfinished run has stopped.
  const status = getToolRunStatus(part, isMessageStreaming)
  return status === 'error' ? 'failed' : status
}

function getNestedSteps(output?: UIMessage): ToolPart[] {
  return getParts(output).filter(
    part => part.type === 'tool-search' || part.type === 'tool-fetch'
  ) as unknown as ToolPart[]
}

function getSummary(output?: UIMessage): string | undefined {
  const lastText = getParts(output).findLast(part => part.type === 'text')
  const text = (lastText as { text?: unknown } | undefined)?.text
  return typeof text === 'string' ? text.trim() || undefined : undefined
}

function getTask(part: SubagentToolPart): string {
  const task = (part.input as { task?: unknown } | undefined)?.task
  return (typeof task === 'string' && task.trim()) || FALLBACK_TASK
}

function getStatusText(phase: Phase, task: string, sourcesRead: number) {
  switch (phase) {
    case 'running':
      return `Researching: ${task}`
    case 'done':
      return `Done: ${task}, read ${formatSources(sourcesRead)}`
    case 'stopped':
      return `Stopped: ${task}`
    case 'failed':
      return `Couldn't finish: ${task}`
  }
}

function formatSources(count: number): string {
  return `${count} ${count === 1 ? 'source' : 'sources'}`
}

export function SubagentStatusLine({
  part,
  isMessageStreaming,
  onSelect
}: SubagentStatusLineProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [openStepId, setOpenStepId] = useState<string | null>(null)
  const contentId = useId()
  const hintId = useId()

  const phase = getPhase(part, isMessageStreaming)
  const task = getTask(part)
  const output = part.state === 'output-available' ? part.output : undefined
  const steps = getNestedSteps(output)
  const summary = getSummary(output)
  const sourcesRead = countSourcesRead(output)

  // With onSelect (Under the hood switch on), the run tree shows the steps,
  // so a click selects the run instead of expanding it inline.
  const togglesInline = !onSelect
  const isExpanded = togglesInline && isOpen

  const handleClick = () => {
    if (onSelect) {
      onSelect(part.toolCallId)
      return
    }
    setIsOpen(open => !open)
  }

  return (
    <div className="rounded-lg border bg-card">
      <span role="status" aria-live="polite" className="sr-only">
        {getStatusText(phase, task, sourcesRead)}
      </span>
      {/* Outside the button, so it describes the click without joining the
          button's name. Hidden so browse mode doesn't read it as a line of
          its own; aria-describedby still resolves hidden elements. */}
      {!togglesInline && (
        <span id={hintId} hidden>
          Show in Under the hood
        </span>
      )}
      <button
        type="button"
        onClick={handleClick}
        aria-expanded={togglesInline ? isExpanded : undefined}
        aria-controls={isExpanded ? contentId : undefined}
        aria-describedby={togglesInline ? undefined : hintId}
        className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-2">
          <PhaseIcon phase={phase} />
          <span className="truncate font-medium text-foreground">
            {phase === 'failed' || phase === 'stopped'
              ? getStatusText(phase, task, sourcesRead)
              : task}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {phase === 'done' && (
            <span className="tabular-nums">
              Read {formatSources(sourcesRead)}
            </span>
          )}
          {togglesInline ? (
            <ChevronDown
              aria-hidden="true"
              data-icon="expand"
              className={cn(
                'size-3.5 transition-transform duration-200',
                isExpanded && 'rotate-180'
              )}
            />
          ) : (
            <PanelRightOpen
              aria-hidden="true"
              data-icon="opens-panel"
              className="size-3.5"
            />
          )}
        </span>
      </button>
      {isExpanded && (
        <div id={contentId} className="border-t px-1 py-2 space-y-2">
          {steps.length > 0 && (
            <div>
              {steps.map((step, index) => (
                <ToolSection
                  key={step.toolCallId}
                  tool={step}
                  isOpen={openStepId === step.toolCallId}
                  onOpenChange={open =>
                    setOpenStepId(open ? step.toolCallId : null)
                  }
                  status={isMessageStreaming ? 'streaming' : 'ready'}
                  onQuerySelect={() => {}}
                  borderless
                  isFirst={index === 0}
                  isLast={index === steps.length - 1}
                />
              ))}
            </div>
          )}
          {summary && (
            <p className="px-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
              {summary}
            </p>
          )}
          {steps.length === 0 && !summary && (
            <p className="px-2 text-xs text-muted-foreground">No steps yet.</p>
          )}
        </div>
      )}
    </div>
  )
}

/** Status icon shared with the Under the hood run tree, so both views match. */
export function PhaseIcon({ phase }: { phase: Phase }) {
  switch (phase) {
    case 'running':
      return (
        <Loader2
          aria-hidden="true"
          data-icon="running"
          className="size-3.5 shrink-0 animate-spin"
        />
      )
    case 'done':
      return (
        <Check
          aria-hidden="true"
          data-icon="done"
          className="size-3.5 shrink-0 text-success"
        />
      )
    case 'stopped':
      return (
        <CircleStop
          aria-hidden="true"
          data-icon="stopped"
          className="size-3.5 shrink-0"
        />
      )
    case 'failed':
      return (
        <AlertCircle
          aria-hidden="true"
          data-icon="failed"
          className="size-3.5 shrink-0 text-destructive"
        />
      )
  }
}

export default SubagentStatusLine
