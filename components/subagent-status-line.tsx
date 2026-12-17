'use client'

import { useId, useState } from 'react'

import type { UIMessage } from 'ai'
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleStop,
  Loader2
} from 'lucide-react'

import type { ToolPart } from '@/lib/types/ai'
import type { SubagentToolPart } from '@/lib/types/subagent'
import { cn } from '@/lib/utils'

import { ToolSection } from './tool-section'

type SubagentStatusLineProps = {
  part: SubagentToolPart
  isMessageStreaming: boolean
  onSelect?: (toolCallId: string) => void
}

type Phase = 'running' | 'stopped' | 'failed' | 'done'

const FALLBACK_TASK = 'Research task'

/**
 * Counts the sources a subagent read: its finished nested search and fetch
 * steps. A search counts as one source however many results it returned,
 * so the number matches the steps listed when the line is expanded.
 */
export function countSourcesRead(output?: UIMessage): number {
  if (!output) return 0
  return output.parts.filter(isFinishedSourceStep).length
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
  if (part.state === 'output-error') return 'failed'
  if (part.state === 'output-available' && !part.preliminary) return 'done'
  // Not finished. A saved part can stay preliminary after Stop was pressed,
  // so once the message is no longer streaming the run has stopped.
  return isMessageStreaming ? 'running' : 'stopped'
}

function getNestedSteps(output?: UIMessage): ToolPart[] {
  if (!output) return []
  return output.parts.filter(
    part => part.type === 'tool-search' || part.type === 'tool-fetch'
  ) as unknown as ToolPart[]
}

function getSummary(output?: UIMessage): string | undefined {
  const lastText = output?.parts.findLast(part => part.type === 'text')
  return lastText?.text.trim() || undefined
}

export function SubagentStatusLine({
  part,
  isMessageStreaming,
  onSelect
}: SubagentStatusLineProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [openStepId, setOpenStepId] = useState<string | null>(null)
  const contentId = useId()

  const phase = getPhase(part, isMessageStreaming)
  const task = part.input?.task?.trim() || FALLBACK_TASK
  const output = part.state === 'output-available' ? part.output : undefined
  const steps = getNestedSteps(output)
  const summary = getSummary(output)
  const sourcesRead = countSourcesRead(output)

  const handleClick = () => {
    setIsOpen(open => !open)
    onSelect?.(part.toolCallId)
  }

  return (
    <div
      className="rounded-lg border bg-card"
      {...(phase === 'running'
        ? { role: 'status', 'aria-live': 'polite' as const }
        : {})}
    >
      <button
        type="button"
        onClick={handleClick}
        aria-expanded={isOpen}
        aria-controls={isOpen ? contentId : undefined}
        className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-2">
          <PhaseIcon phase={phase} />
          {phase === 'failed' ? (
            <span className="truncate font-medium text-foreground">
              Couldn&apos;t finish: {task}
            </span>
          ) : (
            <>
              {phase === 'stopped' && (
                <span className="shrink-0 font-medium text-foreground">
                  Stopped
                </span>
              )}
              <span
                className={cn(
                  'truncate',
                  phase !== 'stopped' && 'font-medium text-foreground'
                )}
              >
                {task}
              </span>
            </>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {phase === 'done' && (
            <span className="tabular-nums">
              Read {sourcesRead} {sourcesRead === 1 ? 'source' : 'sources'}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-3.5 transition-transform duration-200',
              isOpen && 'rotate-180'
            )}
          />
        </span>
      </button>
      {isOpen && (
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

function PhaseIcon({ phase }: { phase: Phase }) {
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
