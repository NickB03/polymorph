import {
  convertToModelMessages,
  isToolUIPart,
  type ModelMessage,
  type ToolSet
} from 'ai'

import type { UIMessage } from '@/lib/types/ai'

/**
 * A run stopped mid-stream can be saved with its last streamed output marked
 * `preliminary`. The SDK drops such parts as incomplete, so the lead would
 * forget it ever ran the tool. Treat the last output as final instead, so the
 * tool's `toModelOutput` still turns it into a summary.
 */
function settlePreliminaryOutputs(messages: UIMessage[]): UIMessage[] {
  return messages.map(message => {
    if (!message.parts?.some(isPreliminaryOutput)) return message
    return {
      ...message,
      parts: message.parts.map(part =>
        isPreliminaryOutput(part) ? { ...part, preliminary: false } : part
      )
    }
  })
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
