// Client-safe: no server imports. Turns one assistant message into the flat
// list of nodes the Under the hood run tree draws.

import { isSubagentToolName } from '@/lib/agents/chat/subagents/names'
import { INTERACTIVE_TOOL_PART_TYPES } from '@/lib/tools/tool-ui/metadata'
import type { UIMessage } from '@/lib/types/ai'
import { getDomain } from '@/lib/utils/domain'

export type RunNodeStatus = 'running' | 'done' | 'error' | 'stopped'

export type RunNode = {
  id: string
  parentId: string | null
  kind: 'lead' | 'subagent' | 'tool'
  label: string
  status: RunNodeStatus
  /** Client-observed only: set when the node was first seen running live. */
  startedAt?: number
  /** Client-observed only: set when a timed node reached a final status. */
  endedAt?: number
}

const LEAD_LABEL = 'Lead agent'
const FALLBACK_TASK = 'Research task'

/** A tool part as saved data may hold it; every field may be missing. */
type LooseToolPart = {
  type: string
  toolCallId?: unknown
  state?: unknown
  preliminary?: unknown
  input?: unknown
  output?: unknown
}

/**
 * Status of a tool part, with the same rules as the subagent status line:
 * an error or denied part failed; a finished, non-preliminary part is done;
 * anything else is running while the message streams and stopped after.
 */
export function getToolRunStatus(
  part: { state?: unknown; preliminary?: unknown },
  isStreaming: boolean
): RunNodeStatus {
  if (part.state === 'output-error' || part.state === 'output-denied') {
    return 'error'
  }
  if (part.state === 'output-available' && !part.preliminary) return 'done'
  return isStreaming ? 'running' : 'stopped'
}

/**
 * Search and fetch stream a 'searching' / 'fetching' output first; only
 * their last output is 'complete'. Anything short of that is unfinished.
 */
function getSourceStepStatus(
  part: LooseToolPart,
  isStreaming: boolean
): RunNodeStatus {
  const status = getToolRunStatus(part, isStreaming)
  if (status !== 'done') return status
  const outputState = (part.output as { state?: unknown } | null | undefined)
    ?.state
  if (outputState === 'complete') return 'done'
  return isStreaming ? 'running' : 'stopped'
}

const INTERACTIVE_PART_TYPES = new Set<string>(INTERACTIVE_TOOL_PART_TYPES)

/**
 * A part waiting on the user didn't get cut short: an interactive display
 * tool ends the stream at input-available until the user picks, and an
 * approval waits for the user's answer.
 */
function isWaitingOnUser(part: LooseToolPart): boolean {
  if (part.state === 'approval-requested') return true
  if (part.state === 'approval-responded') return true
  return (
    part.state === 'input-available' && INTERACTIVE_PART_TYPES.has(part.type)
  )
}

/** Saved data may be malformed: skip anything that isn't a typed object. */
function getToolParts(parts: unknown): LooseToolPart[] {
  if (!Array.isArray(parts)) return []
  return parts.filter(
    (part): part is LooseToolPart =>
      typeof part === 'object' &&
      part !== null &&
      typeof (part as { type?: unknown }).type === 'string' &&
      typeof (part as { toolCallId?: unknown }).toolCallId === 'string' &&
      (part as { type: string }).type.startsWith('tool-')
  )
}

function isSourceStep(part: LooseToolPart): boolean {
  return part.type === 'tool-search' || part.type === 'tool-fetch'
}

function readInputString(part: LooseToolPart, key: string): string | null {
  const value = (part.input as Record<string, unknown> | null | undefined)?.[
    key
  ]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * While a part's input streams, its fields grow with every delta. Labels
 * stay on the fallback until the input is complete, so the tree doesn't
 * change (and re-dispatch) on each delta.
 */
function isInputStreaming(part: LooseToolPart): boolean {
  return part.state === 'input-streaming'
}

function getSourceStepLabel(part: LooseToolPart): string {
  if (isInputStreaming(part)) {
    return part.type === 'tool-search' ? 'Search' : 'Fetch'
  }
  if (part.type === 'tool-search') {
    const query = readInputString(part, 'query')
    return query ? `Search: ${query}` : 'Search'
  }
  const url = readInputString(part, 'url')
  if (!url) return 'Fetch'
  return `Fetch: ${getDomain(url) ?? url}`
}

function getSubagentLabel(part: LooseToolPart): string {
  if (isInputStreaming(part)) return FALLBACK_TASK
  return readInputString(part, 'task') ?? FALLBACK_TASK
}

/**
 * Builds the run tree for one assistant message: the lead (id = message id),
 * its subagents and its own search and fetch steps, and each subagent's
 * nested search and fetch steps. Ids are tool call ids. Pure: no times.
 */
export function buildRunNodes(
  message: UIMessage,
  isStreaming: boolean
): RunNode[] {
  const children: RunNode[] = []
  const seen = new Set<string>([message.id])
  // Set when a top-level tool part that gets no node of its own (todoWrite,
  // display tools and the like) never finished. A part waiting on the user
  // (an interactive pick or an approval) counts as finished.
  let hasUnfinishedOtherPart = false

  const add = (node: RunNode) => {
    if (seen.has(node.id)) return
    seen.add(node.id)
    children.push(node)
  }

  for (const part of getToolParts(message.parts)) {
    const id = part.toolCallId as string

    if (isSourceStep(part)) {
      add({
        id,
        parentId: message.id,
        kind: 'tool',
        label: getSourceStepLabel(part),
        status: getSourceStepStatus(part, isStreaming)
      })
      continue
    }

    const toolName = part.type.slice('tool-'.length)
    if (!isSubagentToolName(toolName)) {
      if (
        !isWaitingOnUser(part) &&
        getToolRunStatus(part, isStreaming) === 'stopped'
      ) {
        hasUnfinishedOtherPart = true
      }
      continue
    }

    const status = getToolRunStatus(part, isStreaming)
    add({
      id,
      parentId: message.id,
      kind: 'subagent',
      label: getSubagentLabel(part),
      status
    })

    // A nested step can only still be running while its subagent runs.
    const nestedStreaming = isStreaming && status === 'running'
    const output = part.output as { parts?: unknown } | null | undefined
    for (const nested of getToolParts(output?.parts)) {
      if (!isSourceStep(nested)) continue
      add({
        id: nested.toolCallId as string,
        parentId: id,
        kind: 'tool',
        label: getSourceStepLabel(nested),
        status: getSourceStepStatus(nested, nestedStreaming)
      })
    }
  }

  // The lead runs while the message streams. Once it ends, the lead stopped
  // if one of its own steps was cut short (Stop pressed): a direct child
  // node, or another top-level tool part. Steps nested under a subagent
  // don't count: a subagent that finished normally speaks for its steps.
  // A failed child doesn't fail the lead, which still writes its answer.
  const hasStoppedChild = children.some(
    node => node.parentId === message.id && node.status === 'stopped'
  )
  const leadStatus: RunNodeStatus = isStreaming
    ? 'running'
    : hasStoppedChild || hasUnfinishedOtherPart
      ? 'stopped'
      : 'done'

  return [
    {
      id: message.id,
      parentId: null,
      kind: 'lead',
      label: LEAD_LABEL,
      status: leadStatus
    },
    ...children
  ]
}
