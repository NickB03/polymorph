import {
  convertToModelMessages,
  getToolName,
  isToolUIPart,
  type ModelMessage,
  type ToolSet,
  type UIMessage as AiUIMessage
} from 'ai'

import { isSubagentToolName } from '@/lib/agents/chat/subagents/names'
import { markSubagentStopped } from '@/lib/agents/chat/subagents/stopped-run'
import type { UIMessage } from '@/lib/types/ai'

/**
 * A run stopped mid-stream can be saved with its last streamed output marked
 * `preliminary`. The SDK drops such parts as incomplete, so the lead would
 * forget it ever ran the tool. Treat the last output as final instead, so the
 * tool's `toModelOutput` still turns it into a summary. A subagent's output is
 * also marked as stopped, so the lead knows the summary may be cut short.
 * Works on copies; the saved messages are left as they are.
 */
function settlePreliminaryOutputs(messages: UIMessage[]): UIMessage[] {
  return messages.map(message => {
    if (!message.parts?.some(isPreliminaryOutput)) return message
    return {
      ...message,
      parts: message.parts.map(part =>
        isPreliminaryOutput(part) ? settleStoppedOutput(part) : part
      )
    }
  })
}

function settleStoppedOutput(
  part: UIMessage['parts'][number]
): UIMessage['parts'][number] {
  if (!isToolUIPart(part) || part.state !== 'output-available') return part
  const output =
    isSubagentToolName(getToolName(part)) && isUIMessageLike(part.output)
      ? markSubagentStopped(part.output)
      : part.output
  return { ...part, output, preliminary: false }
}

function isUIMessageLike(value: unknown): value is AiUIMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { parts?: unknown }).parts)
  )
}

function isPreliminaryOutput(part: UIMessage['parts'][number]): boolean {
  return (
    isToolUIPart(part) &&
    part.state === 'output-available' &&
    part.preliminary === true
  )
}

/**
 * Converts chat history for the lead agent.
 *
 * - `tools` lets the SDK apply each tool's `toModelOutput`, so a subagent's
 *   saved run reaches the lead as its summary, not every page it read.
 * - Tool calls that never finished are dropped; providers reject a tool call
 *   with no result.
 */
export async function convertChatMessages(
  messages: UIMessage[],
  tools?: ToolSet
): Promise<ModelMessage[]> {
  return convertToModelMessages(settlePreliminaryOutputs(messages), {
    tools,
    ignoreIncompleteToolCalls: true
  })
}
