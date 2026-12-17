import type { UIMessage } from 'ai'

// Client-safe: no server imports.
//
// A subagent run stopped mid-stream is saved with its last streamed message.
// When history is converted for the lead, that message is marked so the
// subagent's toModelOutput can tell the lead its summary may be cut short.
// The mark is added to a copy at conversion time and is never saved.

const STOPPED_METADATA_KEY = 'subagentStoppedBeforeFinishing'

export const STOPPED_BEFORE_FINISHING_NOTE =
  '(The subagent stopped before finishing, so this summary may be incomplete.)'

export function markSubagentStopped<MESSAGE extends UIMessage>(
  message: MESSAGE
): MESSAGE {
  const metadata = isRecord(message.metadata) ? message.metadata : {}
  return {
    ...message,
    metadata: { ...metadata, [STOPPED_METADATA_KEY]: true }
  }
}

export function wasSubagentStopped(message: UIMessage | undefined): boolean {
  return (
    isRecord(message?.metadata) &&
    message.metadata[STOPPED_METADATA_KEY] === true
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
