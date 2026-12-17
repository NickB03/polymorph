import { pruneMessages, readUIMessageStream } from 'ai'
import { randomUUID } from 'crypto'

import { createChatAgent } from '@/lib/agents/chat/registry'
import { convertChatMessages } from '@/lib/streaming/helpers/convert-chat-messages'
import { inlineFileUrls } from '@/lib/streaming/helpers/inline-file-urls'
import {
  needsReasoningStrip,
  stripReasoningParts
} from '@/lib/streaming/helpers/strip-reasoning-parts'
import type { SearchResults } from '@/lib/types'
import type { UIMessage } from '@/lib/types/ai'
import type { ModelType } from '@/lib/types/model-type'
import type { Model } from '@/lib/types/models'
import type { SearchMode, UserMode } from '@/lib/types/search'
import { createModelId } from '@/lib/utils'
import { maybeTruncateMessages } from '@/lib/utils/context-window'
import {
  flushTraces,
  isEvalReplayTracingEnabled,
  isTracingEnabled,
  withOtelRootSpan
} from '@/lib/utils/telemetry'

type EvalSuite = 'capability' | 'regression' | 'smoke' | 'traffic-monitor'

export interface EvalChatRunInput {
  caseId: string
  suite: EvalSuite
  conversation: Array<{
    role: 'user' | 'assistant'
    parts: Array<{ type: 'text'; text: string }>
  }>
  searchMode: SearchMode
  userMode?: UserMode
  intent?: string
  modelType: ModelType
  model: Model
  corpusVersion?: string
  abortSignal?: AbortSignal
}

export interface EvalChatRunResult {
  answerText: string
  citations: Array<{ url: string; title: string }>
  searchResults: Array<{
    query: string
    results: Array<{ title: string; url: string; snippet: string }>
  }>
  toolNames: string[]
  usedInteractiveOnlyOutput: boolean
  modelId: string
  correlationId?: string
  otelTraceId?: string
  /** Legacy compatibility for older eval payloads. */
  traceId?: string
  durationMs: number
}

export class EvalReplayEmptyOutputError extends Error {
  constructor({
    caseId,
    modelId,
    correlationId
  }: {
    caseId: string
    modelId: string
    correlationId: string
  }) {
    super(
      `[eval-runner] Empty eval replay output for case ${caseId} (model=${modelId}, correlationId=${correlationId})`
    )
    this.name = 'EvalReplayEmptyOutputError'
  }
}

interface NormalizeEvalRunResultInput {
  finalMessage?: { parts?: unknown[] } | null
  modelId: string
  durationMs: number
  correlationId?: string
  otelTraceId?: string
  traceId?: string
}

function isTextPart(part: unknown): part is {
  type: 'text'
  text: string
} {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: string }).type === 'text' &&
    typeof (part as { text?: string }).text === 'string'
  )
}

function isToolOutputPart(part: unknown): part is {
  type: string
  output?: unknown
} {
  return (
    typeof part === 'object' &&
    part !== null &&
    typeof (part as { type?: string }).type === 'string' &&
    (part as { type: string }).type.startsWith('tool-')
  )
}

/** Parts of a finished subagent tool part's UIMessage output, or none. */
function getFinishedSubagentParts(part: {
  type: string
  output?: unknown
}): unknown[] {
  if ((part as { state?: string }).state !== 'output-available') return []
  const nestedParts = (part.output as { parts?: unknown } | undefined)?.parts
  return Array.isArray(nestedParts) ? nestedParts : []
}

function normalizeSearchResults(output: SearchResults) {
  return [
    {
      query: output.query ?? '',
      results: Array.isArray(output.results)
        ? output.results.map(result => ({
            title: result?.title ?? '',
            url: result?.url ?? '',
            snippet: result?.content ?? ''
          }))
        : []
    }
  ]
}

function getCitationsFromSearchResults(output: SearchResults) {
  if (output.citationMap) {
    return Object.values(output.citationMap).map(citation => ({
      title: citation?.title ?? '',
      url: citation?.url ?? ''
    }))
  }

  if (!Array.isArray(output.results)) {
    return []
  }

  return output.results.map(result => ({
    title: result?.title ?? '',
    url: result?.url ?? ''
  }))
}

function dedupeCitations(citations: Array<{ url: string; title: string }>) {
  const seen = new Set<string>()

  return citations.filter(citation => {
    const key = `${citation.url}::${citation.title}`
    if (!citation.url || seen.has(key)) {
      return false
    }

    seen.add(key)
    return true
  })
}

export function normalizeEvalRunResult({
  finalMessage,
  modelId,
  durationMs,
  correlationId,
  otelTraceId,
  traceId
}: NormalizeEvalRunResultInput): EvalChatRunResult {
  const parts = finalMessage?.parts ?? []
  const answerText = parts
    .filter(isTextPart)
    .map(part => part.text)
    .join('')

  const toolNames: string[] = []
  const searchResults: EvalChatRunResult['searchResults'] = []
  const citations: Array<{ url: string; title: string }> = []

  function collectSearchOutput(output: SearchResults) {
    searchResults.push(...normalizeSearchResults(output))
    citations.push(...getCitationsFromSearchResults(output))
  }

  for (const part of parts) {
    if (!isToolOutputPart(part)) continue

    const toolName = part.type.slice(5)
    toolNames.push(toolName)

    if (part.type === 'tool-search' && part.output) {
      collectSearchOutput(part.output as SearchResults)
      continue
    }

    // A subagent's searches live inside its UIMessage output. Count them so
    // evals see the sources behind the lead's answer; their tool names stay
    // out of toolNames, which lists only the lead's own tools.
    if (part.type === 'tool-webResearcher') {
      for (const nestedPart of getFinishedSubagentParts(part)) {
        if (
          isToolOutputPart(nestedPart) &&
          nestedPart.type === 'tool-search' &&
          nestedPart.output
        ) {
          collectSearchOutput(nestedPart.output as SearchResults)
        }
      }
      continue
    }

    if (part.type === 'tool-displayCitations' && part.output) {
      const output = part.output as {
        citations?: Array<{ href?: string; title?: string }>
      }
      citations.push(
        ...(output.citations ?? []).map(citation => ({
          title: citation?.title ?? '',
          url: citation?.href ?? ''
        }))
      )
    }
  }

  return {
    answerText,
    citations: dedupeCitations(citations),
    searchResults,
    toolNames: Array.from(new Set(toolNames)),
    usedInteractiveOnlyOutput: !answerText.trim() && toolNames.length > 0,
    modelId,
    ...(correlationId ? { correlationId } : {}),
    ...(otelTraceId ? { otelTraceId } : {}),
    ...(traceId ? { traceId } : {}),
    durationMs
  }
}

function hasEvalOutput(result: EvalChatRunResult) {
  return result.answerText.trim().length > 0 || result.toolNames.length > 0
}

export async function runEvalChat({
  caseId,
  suite,
  conversation,
  searchMode,
  userMode,
  intent,
  modelType,
  model,
  corpusVersion,
  abortSignal
}: EvalChatRunInput): Promise<EvalChatRunResult> {
  const startTime = Date.now()
  const modelId = createModelId(model)
  const correlationId = randomUUID()
  let otelTraceId: string | undefined
  const telemetryEnabled = isTracingEnabled() && isEvalReplayTracingEnabled()
  const uiMessages = conversation.map(message => ({
    id: randomUUID(),
    ...message
  })) as UIMessage[]
  const messagesToConvert = needsReasoningStrip(modelId)
    ? stripReasoningParts(uiMessages)
    : uiMessages

  const executeReplay = async () => {
    const researchAgent = createChatAgent({
      model: modelId,
      modelConfig: model,
      correlationId,
      otelTraceId,
      searchMode,
      userMode,
      intent,
      modelType,
      telemetryEnabled,
      experimentalContext: {
        caseId,
        suite,
        executionMode: 'eval',
        ...(corpusVersion ? { corpusVersion } : {})
      }
    })

    // Converted after the agent exists: its tools turn saved subagent runs
    // into their summaries.
    let modelMessages = await convertChatMessages(
      messagesToConvert,
      researchAgent.tools
    )
    modelMessages = pruneMessages({
      messages: modelMessages,
      reasoning: 'before-last-message',
      toolCalls: 'before-last-2-messages',
      emptyMessages: 'remove'
    })
    modelMessages = await inlineFileUrls(modelMessages, null)
    modelMessages = maybeTruncateMessages(modelMessages, model)

    const result = await researchAgent.stream({
      messages: modelMessages,
      abortSignal
    })

    let finalMessage: { parts?: unknown[] } | null = null
    for await (const uiMessage of readUIMessageStream({
      stream: result.toUIMessageStream()
    })) {
      finalMessage = uiMessage as { parts?: unknown[] }
    }

    return finalMessage
  }

  const finalMessage = telemetryEnabled
    ? await withOtelRootSpan(
        {
          name: 'eval-replay',
          metadata: {
            correlationId,
            executionMode: 'eval',
            caseId,
            suite,
            modelId,
            searchMode,
            userMode,
            intent,
            modelType,
            corpusVersion
          }
        },
        async activeTrace => {
          otelTraceId = activeTrace.otelTraceId
          return executeReplay()
        }
      )
    : await executeReplay()

  await flushTraces()

  const evalResult = normalizeEvalRunResult({
    finalMessage,
    modelId,
    correlationId,
    ...(otelTraceId ? { otelTraceId } : {}),
    durationMs: Date.now() - startTime
  })

  if (!hasEvalOutput(evalResult)) {
    throw new EvalReplayEmptyOutputError({ caseId, modelId, correlationId })
  }

  return evalResult
}
