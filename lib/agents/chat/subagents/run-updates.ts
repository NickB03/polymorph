import type { UIMessage } from 'ai'

// A subagent streams its whole run back to the lead as preliminary tool
// output, and the last update is saved with the chat. Fetched pages and long
// search results would ride along with every update and every later request,
// so updates are slimmed to what the UI shows and sent only when it changes.
// The subagent model itself still reads the full pages: only the copies sent
// to the client are slimmed.

/** Search result text kept per result: enough for the snippet the UI shows. */
export const SEARCH_RESULT_TEXT_LIMIT = 500
/** Text-only changes are sent at most this often. */
export const RUN_UPDATE_INTERVAL_MS = 250

type Part = UIMessage['parts'][number]
type ResultItem = Record<string, unknown> & { content?: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getOutput(part: Part): Record<string, unknown> | undefined {
  const output = (part as { output?: unknown }).output
  return isRecord(output) ? output : undefined
}

/** Fetch: the UI shows the page title and its length, never the text. */
function slimFetchResult(result: unknown): unknown {
  if (!isRecord(result) || typeof result.content !== 'string') return result
  return { ...result, content: '', contentLength: result.content.length }
}

function capSearchResult(result: unknown): unknown {
  if (!isRecord(result)) return result
  const item = result as ResultItem
  if (
    typeof item.content !== 'string' ||
    item.content.length <= SEARCH_RESULT_TEXT_LIMIT
  ) {
    return result
  }
  return { ...item, content: item.content.slice(0, SEARCH_RESULT_TEXT_LIMIT) }
}

function slimResults(
  output: Record<string, unknown>,
  slimResult: (result: unknown) => unknown
): Record<string, unknown> {
  const slimmed: Record<string, unknown> = { ...output }
  if (Array.isArray(output.results)) {
    slimmed.results = output.results.map(slimResult)
  }
  if (isRecord(output.citationMap)) {
    slimmed.citationMap = Object.fromEntries(
      Object.entries(output.citationMap).map(([key, value]) => [
        key,
        slimResult(value)
      ])
    )
  }
  return slimmed
}

function slimPart(part: Part): Part {
  if (part.type !== 'tool-fetch' && part.type !== 'tool-search') return part
  const output = getOutput(part)
  if (!output) return part
  const slimResult =
    part.type === 'tool-fetch' ? slimFetchResult : capSearchResult
  return { ...part, output: slimResults(output, slimResult) } as Part
}

/**
 * A copy of a subagent's message without fetched page text and with search
 * result text capped. Text, inputs, states and the fields the UI reads
 * (titles, URLs, images, a fetched page's length) are kept.
 */
export function slimSubagentMessage(message: UIMessage): UIMessage {
  return { ...message, parts: message.parts.map(slimPart) }
}

/** What the UI draws from each part apart from its text. */
function getShape(message: UIMessage): string {
  return JSON.stringify(
    message.parts.map(part => {
      const loose = part as {
        type: string
        state?: unknown
        toolCallId?: unknown
        preliminary?: unknown
      }
      return [
        loose.type,
        loose.state,
        loose.toolCallId,
        loose.preliminary,
        getOutput(part)?.state
      ]
    })
  )
}

function getText(message: UIMessage): string {
  return message.parts
    .map(part =>
      part.type === 'text' || part.type === 'reasoning' ? part.text : ''
    )
    .join('\u0000')
}

type ThrottleOptions = {
  /** Clock in milliseconds; injectable for tests. */
  now?: () => number
  intervalMs?: number
}

/**
 * Slims each streamed snapshot and passes on only those the UI would draw
 * differently. A new part or a state change is sent at once; these are few,
 * and holding one back could leave a step out of view while it runs. Text
 * changes are sent at most every `intervalMs`. The last snapshot is always
 * sent, so the tool's final output is the finished run.
 */
export async function* throttleSubagentUpdates(
  messages: AsyncIterable<UIMessage>,
  { now = Date.now, intervalMs = RUN_UPDATE_INTERVAL_MS }: ThrottleOptions = {}
): AsyncGenerator<UIMessage> {
  let last:
    { message: UIMessage; shape: string; text: string; at: number } | undefined
  // The latest snapshot not yet sent, so the run always ends on it.
  let pending: UIMessage | undefined

  for await (const message of messages) {
    const slim = slimSubagentMessage(message)
    const shape = getShape(slim)
    const text = getText(slim)
    if (last && shape === last.shape) {
      // Nothing the UI shows changed, or only text within the interval.
      if (text === last.text || now() - last.at < intervalMs) {
        pending = slim
        continue
      }
    }
    last = { message: slim, shape, text, at: now() }
    pending = undefined
    yield slim
  }

  // Held back snapshots may differ only in what the UI doesn't draw (a tool
  // input still streaming); send the last one unless it is the same.
  if (pending && JSON.stringify(pending) !== JSON.stringify(last?.message)) {
    yield pending
  }
}
