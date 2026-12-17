import type { ToolUIPart, UIMessage } from 'ai'

import type { SubagentToolName } from '@/lib/agents/chat/subagents/names'

/**
 * A subagent tool part as the client sees it. While the subagent runs, its
 * output is the subagent's own message, streamed as preliminary output.
 */
export type SubagentToolPart = ToolUIPart & {
  type: `tool-${SubagentToolName}`
  preliminary?: boolean
  input?: { task?: string }
  output?: UIMessage
}
