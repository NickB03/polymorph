import { Fragment, type ReactNode, useCallback, useMemo } from 'react'

import { UseChatHelpers } from '@ai-sdk/react'

import { isSubagentToolName } from '@/lib/agents/chat/subagents/names'
import { JSON_BLOCK_REGEX } from '@/lib/motion/part-ids'
import { toProxyFileUrl } from '@/lib/supabase/file-url'
import type { SearchResultItem } from '@/lib/types'
import type {
  CanvasArtifactData,
  CanvasArtifactStatusData,
  ToolPart,
  UIDataTypes,
  UIMessage,
  UIMessageMetadata,
  UITools
} from '@/lib/types/ai'
import type { DynamicToolPart } from '@/lib/types/dynamic-tools'
import type { SubagentToolPart } from '@/lib/types/subagent'
import { isChatLoading } from '@/lib/utils'

import { useUnderTheHood } from '@/hooks/use-under-the-hood'

import { useActivity } from './activity/activity-context'
import {
  CanvasArtifactCard,
  tryParseCanvasArtifactCardData
} from './tool-ui/canvas-artifact-card'
import { safeParseSerializableOptionList } from './tool-ui/option-list/schema'
import type { TodoWriteOutput } from './tool-ui/plan/from-todo-write'
import { isRegisteredToolUI, tryRenderToolUI } from './tool-ui/registry'
import { renderToolPart } from './tool-ui/tool-part-registry'
import { AnswerSection } from './answer-section'
import { DynamicToolDisplay } from './dynamic-tool-display'
import { MessageActions } from './message-actions'
import { ResearchPlan } from './research-plan'
import ResearchProcessSection from './research-process-section'
import { SubagentStatusLine } from './subagent-status-line'
import { UserFileSection } from './user-file-section'
import { UserTextSection } from './user-text-section'

/**
 * Single-pass scan of message parts for todoWrite state and research tool activity.
 *
 * A subagent run counts as one research call: finished when its output is
 * final, active while it runs. A run left unfinished in a message that is no
 * longer streaming (Stop pressed) is neither, so the plan card does not keep
 * showing a task as in progress.
 */
function scanTodoWriteParts(
  parts: UIMessage['parts'],
  isMessageStreaming: boolean
) {
  let firstTodoWriteIndex: number | undefined
  let latestOutput: TodoWriteOutput | undefined
  let isStreaming = false
  let hasError = false
  let completedToolCalls = 0
  let hasActiveToolCall = false

  for (let i = 0; i < (parts?.length ?? 0); i++) {
    const part = parts![i]

    // Count research tool activity after plan creation
    if (firstTodoWriteIndex !== undefined && part.type !== 'tool-todoWrite') {
      const type = part.type
      if (type === 'tool-search' || type === 'tool-fetch') {
        const state = (part as { state?: string }).state
        if (state === 'output-available') completedToolCalls++
        else if (state === 'input-streaming' || state === 'input-available')
          hasActiveToolCall = true
      } else if (
        type.startsWith('tool-') &&
        isSubagentToolName(type.substring(5))
      ) {
        const { state, preliminary } = part as SubagentToolPart
        if (state === 'output-available' && !preliminary) completedToolCalls++
        else if (
          isMessageStreaming &&
          (state === 'input-streaming' ||
            state === 'input-available' ||
            state === 'output-available')
        )
          hasActiveToolCall = true
      }
      continue
    }

    if (part.type !== 'tool-todoWrite') continue

    if (firstTodoWriteIndex === undefined) firstTodoWriteIndex = i

    const state = (part as ToolPart<'todoWrite'>).state
    if (state === 'output-available') {
      latestOutput = (part as ToolPart<'todoWrite'>).output
    } else if (state === 'input-streaming' || state === 'input-available') {
      isStreaming = true
    } else if (state === 'output-error') {
      hasError = true
    }
  }

  return {
    firstTodoWriteIndex,
    latestOutput,
    isStreaming,
    hasError,
    completedToolCalls,
    hasActiveToolCall
  }
}

/**
 * A subagent status line wired to the Under the hood run tree. Rendered only
 * while the switch is on, so with it off no message reads the activity state.
 *
 * A click opens the panel and selects the run. The tree holds only the latest
 * assistant message's runs; a line from an earlier message (or one clicked
 * before the tree caught up) still opens the panel but clears the selection,
 * so no unrelated run stays highlighted.
 */
function RunTreeLinkedStatusLine({
  part,
  isMessageStreaming
}: {
  part: SubagentToolPart
  isMessageStreaming: boolean
}) {
  const { state, selectNode, open } = useActivity()
  const { runNodes } = state

  const handleSelect = useCallback(
    (toolCallId: string) => {
      const isInTree = runNodes.some(node => node.id === toolCallId)
      selectNode(isInTree ? toolCallId : null)
      open()
    },
    [runNodes, selectNode, open]
  )

  return (
    <SubagentStatusLine
      part={part}
      isMessageStreaming={isMessageStreaming}
      onSelect={handleSelect}
    />
  )
}

/** Segments produced by extractToolUIFromText */
type TextSegment = { type: 'text'; content: string }
type ToolUISegment = { type: 'tool-ui'; component: ReactNode; key: string }
type Segment = TextSegment | ToolUISegment

const PSEUDO_DISPLAY_TOOL_PLACEHOLDER_PATTERNS = [
  {
    matchedPattern: 'fenced-comment-placeholder',
    pattern:
      /```(?:json|javascript|js|typescript|ts|tsx)?\s*\n\s*\/\*\s*(display[A-Za-z]+)\s+tool call\s*\*\/\s*\n```/g
  },
  {
    matchedPattern: 'fenced-tool-code-function-placeholder',
    pattern:
      /```(?:json|javascript|js|typescript|ts|tsx)?\s*\n\s*(?:\/\*\s*tool_code\s*\*\/\s*\n\s*)?(display[A-Za-z]+)\s*\([\s\S]*?\n```/g
  },
  {
    matchedPattern: 'fenced-json-comment-function-placeholder',
    pattern:
      /```(?:json|javascript|js|typescript|ts|tsx)?\s*\n\s*\/\*\s*\{[\s\S]*?["']tool["']\s*:\s*["'](display[A-Za-z]+)["'][\s\S]*?\}\s*\*\/\s*\n\s*\1\s*\([\s\S]*?\n```/g
  }
] as const

/**
 * Scan text for ```json fenced code blocks that match a registered tool UI schema.
 * Returns the original text unchanged if no matches are found.
 */
function extractToolUIFromText(text: string, messageId: string): Segment[] {
  // Reset lastIndex — JSON_BLOCK_REGEX is module-scoped with /g flag.
  JSON_BLOCK_REGEX.lastIndex = 0
  const segments: Segment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let toolUIFound = false

  while ((match = JSON_BLOCK_REGEX.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1])
      const rendered = tryRenderToolUI(
        parsed,
        `${messageId}-extract-${match.index}`
      )
      if (rendered) {
        toolUIFound = true
        if (match.index > lastIndex) {
          segments.push({
            type: 'text',
            content: text.slice(lastIndex, match.index)
          })
        }
        segments.push({
          type: 'tool-ui',
          component: rendered,
          key: `extracted-${match.index}`
        })
        lastIndex = match.index + match[0].length
      }
    } catch {
      // Not valid JSON or no schema match — leave as-is
    }
  }

  if (!toolUIFound) return [{ type: 'text', content: text }]

  if (lastIndex < text.length) {
    segments.push({ type: 'text', content: text.slice(lastIndex) })
  }
  return segments
}

function collectCompletedDisplayToolResults(parts: UIMessage['parts']) {
  const completedDisplayTools = new Set<string>()

  for (const part of parts || []) {
    if (
      part.type?.startsWith?.('tool-display') &&
      'state' in part &&
      part.state === 'output-available'
    ) {
      completedDisplayTools.add(part.type.substring(5))
      continue
    }

    if (
      part.type === 'dynamic-tool' &&
      part.state === 'output-available' &&
      typeof part.toolName === 'string' &&
      part.toolName.startsWith('display')
    ) {
      completedDisplayTools.add(part.toolName)
    }
  }

  return completedDisplayTools
}

function stripPseudoDisplayToolPlaceholders({
  text,
  completedDisplayTools,
  messageId,
  metadata
}: {
  text: string
  completedDisplayTools: Set<string>
  messageId: string
  metadata?: UIMessageMetadata
}) {
  let sanitizedText = text
  let suppressedAny = false

  for (const {
    pattern,
    matchedPattern
  } of PSEUDO_DISPLAY_TOOL_PLACEHOLDER_PATTERNS) {
    sanitizedText = sanitizedText.replace(
      pattern,
      (match, toolName: string) => {
        suppressedAny = true
        console.debug(
          '[RenderMessage] Suppressed pseudo display tool placeholder',
          {
            messageId,
            modelId: metadata?.modelId,
            userMode: metadata?.userMode,
            toolName,
            matchedPattern,
            hadCompletedDisplayTool: completedDisplayTools.has(toolName)
          }
        )
        return ''
      }
    )
  }

  if (!suppressedAny) return sanitizedText

  return sanitizedText.replace(/\n{3,}/g, '\n\n').trim()
}

/** Collect image URLs from completed generateImage tool parts for deduplication */
function collectGeneratedImageUrls(parts: UIMessage['parts']): Set<string> {
  const urls = new Set<string>()
  for (const part of parts || []) {
    if (part.type === 'tool-generateImage') {
      const toolPart = part as { state?: string; output?: unknown }
      if (toolPart.state === 'output-available' && toolPart.output) {
        const output = toolPart.output as { imageUrl?: string }
        if (output.imageUrl) urls.add(output.imageUrl)
      }
    }
  }
  return urls
}

const MARKDOWN_IMAGE_REGEX = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)\n?/g

/** Remove markdown image syntax that references already-rendered generated images */
function stripDuplicateImageMarkdown(
  text: string,
  generatedImageUrls: Set<string>
): string {
  if (generatedImageUrls.size === 0) return text
  return text.replace(MARKDOWN_IMAGE_REGEX, (match, url) =>
    generatedImageUrls.has(url) ? '' : match
  )
}

function isHiddenInfrastructurePart(part: { type?: string } | undefined) {
  return (
    part?.type === 'data-canvasArtifactStatus' || part?.type === 'step-start'
  )
}

function isSuccessfulReadCanvasArtifactOutput(output: unknown) {
  if (!output || typeof output !== 'object') return false

  const data = output as Record<string, unknown>
  return (
    typeof data.artifactId === 'string' &&
    typeof data.chatId === 'string' &&
    typeof data.status === 'string' &&
    data.status !== 'not_found' &&
    !('error' in data) &&
    !('errorCode' in data)
  )
}

type ToolPartForDynamicFallback = {
  state?: string
  input?: unknown
  output?: unknown
  errorText?: string
  toolCallId?: string
}

function toDynamicToolPart(
  toolName: string,
  toolPart: ToolPartForDynamicFallback,
  fallbackToolCallId: string
): DynamicToolPart {
  const base = {
    type: 'dynamic-tool' as const,
    toolCallId: toolPart.toolCallId ?? fallbackToolCallId,
    toolName,
    input: toolPart.input
  }

  switch (toolPart.state) {
    case 'input-streaming':
      return { ...base, state: 'input-streaming' }
    case 'output-available':
      return { ...base, state: 'output-available', output: toolPart.output }
    case 'output-error':
      return {
        ...base,
        state: 'output-error',
        errorText: toolPart.errorText ?? 'Tool failed'
      }
    case 'input-available':
    default:
      return { ...base, state: 'input-available' }
  }
}

function mergeSequentialAssistantText(previous: string, next: string) {
  const previousTrimmed = previous.trim()
  const nextTrimmed = next.trim()

  if (!previousTrimmed) return next
  if (!nextTrimmed) return previous

  if (previousTrimmed === nextTrimmed) {
    return previous.length >= next.length ? previous : next
  }

  if (previousTrimmed.startsWith(nextTrimmed)) {
    return previous
  }

  if (nextTrimmed.startsWith(previousTrimmed)) {
    return next
  }

  return `${previous}\n\n${next}`
}

/**
 * Build the renderable part list, and collect the latest canvas-artifact
 * status per artifact while walking it.
 *
 * `sourceIndex` is recorded as a NORMALIZED position (how many renderable
 * parts precede the status part), not a raw `message.parts` index: the render
 * loop iterates the normalized list, and comparing the two index spaces —
 * which diverge because hidden parts are dropped and sequential text merged —
 * produced wrong status overrides.
 */
function normalizeRenderableParts(parts: UIMessage['parts']) {
  const normalizedParts: NonNullable<UIMessage['parts']> = []
  const latestCanvasArtifactStatuses = new Map<
    string,
    CanvasArtifactStatusData & { sourceIndex: number }
  >()

  for (const part of parts ?? []) {
    if (part.type === 'data-canvasArtifactStatus') {
      const statusData = (part as { data?: CanvasArtifactStatusData }).data
      if (statusData?.artifactId) {
        latestCanvasArtifactStatuses.set(statusData.artifactId, {
          ...statusData,
          sourceIndex: normalizedParts.length
        })
      }
      continue
    }

    if (isHiddenInfrastructurePart(part as { type?: string })) {
      continue
    }

    const lastPart = normalizedParts[normalizedParts.length - 1] as
      | { type?: string; text?: string; state?: string; providerMetadata?: any }
      | undefined

    if (part.type === 'text' && lastPart?.type === 'text') {
      normalizedParts[normalizedParts.length - 1] = {
        ...lastPart,
        ...part,
        text: mergeSequentialAssistantText(lastPart.text ?? '', part.text)
      } as NonNullable<UIMessage['parts']>[number]
      continue
    }

    normalizedParts.push(part)
  }

  return { renderParts: normalizedParts, latestCanvasArtifactStatuses }
}

function getLatestPersistedCanvasArtifactPartIndexes(
  parts: UIMessage['parts']
) {
  const latestIndexes = new Map<string, number>()

  for (const [index, part] of (parts || []).entries()) {
    if (part.type !== 'data-canvasArtifact') continue
    const data = (part as { data?: CanvasArtifactData }).data
    if (data?.artifactId) {
      latestIndexes.set(data.artifactId, index)
    }
  }

  return latestIndexes
}

interface RenderMessageProps {
  message: UIMessage
  messageId: string
  getIsOpen: (id: string, partType?: string, hasNextPart?: boolean) => boolean
  onOpenChange: (id: string, open: boolean) => void
  onQuerySelect: (query: string) => void
  chatId?: string
  status?: UseChatHelpers<UIMessage<unknown, UIDataTypes, UITools>>['status']
  submitInteractiveToolOutput?: (params: {
    toolCallId: string
    output: unknown
  }) => void
  onUpdateMessage?: (messageId: string, newContent: string) => Promise<void>
  reload?: (messageId: string) => Promise<void | string | null | undefined>
  isLatestMessage?: boolean
  citationMaps?: Record<string, Record<number, SearchResultItem>>
  isResearchMode?: boolean
  /** Callback when a canvas artifact card is clicked */
  onCanvasArtifactClick?: (artifactId: string) => void
}

export function RenderMessage({
  message,
  messageId,
  getIsOpen,
  onOpenChange,
  onQuerySelect,
  chatId,
  status,
  submitInteractiveToolOutput,
  onUpdateMessage,
  reload,
  isLatestMessage = false,
  citationMaps = {},
  isResearchMode = false,
  onCanvasArtifactClick
}: RenderMessageProps) {
  const metadata = message.metadata as UIMessageMetadata | undefined
  // Only the latest message can be the one streaming; saved and earlier
  // messages are never live, even while a later message streams.
  const isMessageStreaming = isLatestMessage && isChatLoading(status)
  // Changes only when the switch is toggled, so messages don't re-render on
  // activity updates.
  const { enabled: isUnderTheHoodOn } = useUnderTheHood()

  // Single pass over message.parts — hoisted above the user-message early
  // return so the hook runs unconditionally (rules of hooks).
  const {
    todoScan,
    renderParts,
    latestPersistedCanvasArtifactPartIndexes,
    latestCanvasArtifactStatuses,
    generatedImageUrls,
    completedDisplayToolResults,
    toolUISegmentsByPartIndex
  } = useMemo(() => {
    const todoScan = scanTodoWriteParts(message.parts, isMessageStreaming)
    const { renderParts, latestCanvasArtifactStatuses } =
      normalizeRenderableParts(message.parts)
    const generatedImageUrls = collectGeneratedImageUrls(message.parts)
    const completedDisplayToolResults = collectCompletedDisplayToolResults(
      message.parts
    )

    // Pre-compute tool-UI segments for each text part. Avoids re-running
    // extractToolUIFromText (which JSON.parses fenced blocks) on every token
    // during streaming.
    const toolUISegmentsByPartIndex = new Map<number, Segment[]>()
    for (let i = 0; i < renderParts.length; i++) {
      const part = renderParts[i]
      if (
        part.type === 'text' &&
        typeof (part as { text?: string }).text === 'string'
      ) {
        const rawText = (part as { text: string }).text
        const transformed = stripPseudoDisplayToolPlaceholders({
          text: stripDuplicateImageMarkdown(rawText, generatedImageUrls),
          completedDisplayTools: completedDisplayToolResults,
          messageId,
          metadata
        })
        toolUISegmentsByPartIndex.set(
          i,
          extractToolUIFromText(transformed, messageId)
        )
      }
    }

    return {
      todoScan,
      renderParts,
      latestPersistedCanvasArtifactPartIndexes:
        getLatestPersistedCanvasArtifactPartIndexes(renderParts),
      latestCanvasArtifactStatuses,
      generatedImageUrls,
      completedDisplayToolResults,
      toolUISegmentsByPartIndex
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- metadata is only read by a console.debug inside stripPseudoDisplayToolPlaceholders and does not affect the cached output; including it would force needless recomputes when the AI SDK reconstructs message metadata after persistence.
  }, [message.parts, messageId, isMessageStreaming])

  // Use provided citation maps (from all messages)
  if (message.role === 'user') {
    return (
      <>
        {message.parts?.map((part, index) => {
          switch (part.type) {
            case 'text':
              return (
                <UserTextSection
                  key={`${messageId}-user-text-${index}`}
                  content={part.text}
                  messageId={messageId}
                  onUpdateMessage={onUpdateMessage}
                />
              )
            case 'file':
              return (
                <UserFileSection
                  key={`${messageId}-user-file-${index}`}
                  file={{
                    name: part.filename || 'Unknown file',
                    url: toProxyFileUrl(part.url),
                    contentType: part.mediaType
                  }}
                />
              )
            default:
              return null
          }
        })}
      </>
    )
  }

  const isVisibleContentPart = (
    part: NonNullable<UIMessage['parts']>[number],
    index: number
  ) => {
    if (part.type === 'text' || part.type?.startsWith?.('tool-display')) {
      return true
    }

    if (part.type === 'tool-readCanvasArtifact') {
      const toolPart = part as { state?: string; output?: unknown }
      return (
        toolPart.state === 'output-error' ||
        (toolPart.state === 'output-available' &&
          !isSuccessfulReadCanvasArtifactOutput(toolPart.output))
      )
    }

    if (
      part.type === 'tool-createCanvasArtifact' ||
      part.type === 'tool-updateCanvasArtifact'
    ) {
      const toolPart = part as { state?: string; output?: unknown }
      if (
        toolPart.state !== 'output-available' ||
        !toolPart.output ||
        typeof toolPart.output !== 'object'
      ) {
        return false
      }
      const artifactId = (toolPart.output as { artifactId?: unknown })
        .artifactId
      return (
        typeof artifactId === 'string' &&
        artifactId.length > 0 &&
        !latestPersistedCanvasArtifactPartIndexes.has(artifactId)
      )
    }

    if (part.type === 'data-canvasArtifact') {
      const canvasData = (part as { data?: CanvasArtifactData }).data
      return (
        !!canvasData?.artifactId &&
        latestPersistedCanvasArtifactPartIndexes.get(canvasData.artifactId) ===
          index
      )
    }

    if (part.type === 'dynamic-tool') {
      const dynamicToolPart = part as DynamicToolPart
      if (
        dynamicToolPart.toolName === 'readCanvasArtifact' &&
        dynamicToolPart.state === 'output-available' &&
        isSuccessfulReadCanvasArtifactOutput(dynamicToolPart.output)
      ) {
        return false
      }

      if (
        (dynamicToolPart.toolName === 'createCanvasArtifact' ||
          dynamicToolPart.toolName === 'updateCanvasArtifact') &&
        dynamicToolPart.state === 'output-available' &&
        dynamicToolPart.output &&
        typeof dynamicToolPart.output === 'object'
      ) {
        const artifactId = (dynamicToolPart.output as { artifactId?: unknown })
          .artifactId
        return (
          typeof artifactId === 'string' &&
          artifactId.length > 0 &&
          !latestPersistedCanvasArtifactPartIndexes.has(artifactId)
        )
      }

      return true
    }

    if (part.type?.startsWith?.('tool-')) {
      const toolPart = part as { state?: string; output?: unknown }
      const toolName = part.type.substring(5)
      return (
        isRegisteredToolUI(toolName) &&
        toolPart.state === 'output-available' &&
        !!toolPart.output
      )
    }

    return false
  }

  // Pre-compute: for each text part, whether there's any visible content after it.
  // Single reverse pass avoids O(n²) slice+some inside the render loop.
  const hasVisibleContentAfter = new Array<boolean>(renderParts.length)
  let seenVisible = false
  for (let i = renderParts.length - 1; i >= 0; i--) {
    hasVisibleContentAfter[i] = seenVisible
    if (isVisibleContentPart(renderParts[i], i)) {
      seenVisible = true
    }
  }

  // Interleave text parts with grouped non-text segments
  const elements: React.ReactNode[] = []
  // Buffer collects non-text parts for ResearchProcessSection.
  let buffer: NonNullable<UIMessage['parts']>[number][] = []
  const flushBuffer = (keySuffix: string) => {
    if (buffer.length === 0) return
    elements.push(
      <ResearchProcessSection
        key={`${messageId}-proc-${keySuffix}`}
        message={message}
        messageId={messageId}
        processSectionId={`${messageId}-proc-${keySuffix}`}
        parts={buffer as Parameters<typeof ResearchProcessSection>[0]['parts']}
        getIsOpen={getIsOpen}
        onOpenChange={onOpenChange}
        onQuerySelect={onQuerySelect}
        status={status}
        submitInteractiveToolOutput={submitInteractiveToolOutput}
        isLatestMessage={isLatestMessage}
      />
    )
    buffer = []
  }

  // Deferred-first-tool pattern: buffer display tools that arrive before
  // the first text part, then flush them immediately after the first text.
  let hasSeenText = false
  const deferredDisplayParts: { part: any; index: number }[] = []

  // Track whether actions were rendered inline (inside an AnswerSection)
  // or need to be appended at the very end of the message.
  let actionsShownInline = false
  let lastTextContent = ''
  let renderedTodoWrite = false

  // Render a display tool part into a React element
  const renderDisplayToolElement = (
    displayPart: any,
    partIndex: number
  ): React.ReactNode => {
    return renderToolPart({
      toolName: displayPart.type.substring(5),
      toolPart: displayPart,
      messageId,
      partIndex,
      isResearchMode,
      status,
      submitInteractiveToolOutput
    })
  }

  renderParts.forEach((part, index) => {
    if (part.type === 'text') {
      // Suppress intro text preceding a completed research-depth option list.
      // The status line replaces both the question text and the receipt card.
      const nextPart = renderParts[index + 1]
      if (nextPart?.type === 'tool-displayOptionList') {
        const nextToolPart = nextPart as { state?: string; input?: unknown }
        if (nextToolPart.state === 'output-available') {
          const nextParsed = safeParseSerializableOptionList(nextToolPart.input)
          if (nextParsed?.id === 'research-depth') {
            return
          }
        }
      }

      // Flush accumulated non-text parts before rendering text
      flushBuffer(`seg-${index}`)

      const hasDeferredDisplayToolAfterText = deferredDisplayParts.length > 0
      const isLastVisiblePart =
        !hasVisibleContentAfter[index] && !hasDeferredDisplayToolAfterText
      const isStreamingComplete =
        status !== 'streaming' && status !== 'submitted'
      const shouldShowActions =
        isLastVisiblePart && (isLatestMessage ? isStreamingComplete : true)

      const segments = toolUISegmentsByPartIndex.get(index) ?? []
      for (let si = 0; si < segments.length; si++) {
        const segment = segments[si]
        if (segment.type === 'tool-ui') {
          elements.push(
            <Fragment
              key={`${messageId}-extracted-tool-${index}-${segment.key}`}
            >
              {segment.component}
            </Fragment>
          )
        } else if (segment.content.trim()) {
          // Only show actions on the very last text segment of the last text part
          const isLastSegment = si === segments.length - 1
          const showActionsHere = shouldShowActions && isLastSegment
          if (showActionsHere) actionsShownInline = true
          lastTextContent = segment.content
          elements.push(
            <AnswerSection
              key={`${messageId}-text-${index}-${si}`}
              content={segment.content}
              isOpen={getIsOpen(
                messageId,
                part.type,
                index < renderParts.length - 1
              )}
              onOpenChange={open => onOpenChange(messageId, open)}
              chatId={chatId}
              showActions={showActionsHere}
              messageId={messageId}
              metadata={metadata}
              reload={reload}
              status={status}
              citationMaps={citationMaps}
            />
          )
        }
      }

      // Mark that we've seen text content
      hasSeenText = true

      // Flush any display tools that were deferred (arrived before first text)
      for (const deferred of deferredDisplayParts) {
        elements.push(renderDisplayToolElement(deferred.part, deferred.index))
      }
      deferredDisplayParts.length = 0
    } else if (part.type?.startsWith?.('tool-display')) {
      if (!hasSeenText) {
        // Buffer display tools arriving before any text
        deferredDisplayParts.push({ part, index })
      } else {
        // After first text, render display tools inline at natural position
        flushBuffer(`seg-${index}`)
        elements.push(renderDisplayToolElement(part, index))
      }
    } else if (part.type === 'tool-todoWrite') {
      // todoWrite parts render as a single Research Plan, not in the buffer.
      // Only the first position renders; subsequent parts are skipped.
      if (!renderedTodoWrite) {
        renderedTodoWrite = true
        flushBuffer(`seg-${index}`)
        elements.push(
          <ResearchPlan
            key={`${messageId}-research-plan`}
            output={todoScan.latestOutput}
            isStreaming={!todoScan.latestOutput && todoScan.isStreaming}
            hasError={todoScan.hasError && !todoScan.latestOutput}
            completedToolCalls={todoScan.completedToolCalls}
            hasActiveToolCall={todoScan.hasActiveToolCall}
            isComplete={isLatestMessage ? !isChatLoading(status) : true}
            messageId={messageId}
          />
        )
      }
    } else if (
      part.type === 'tool-createCanvasArtifact' ||
      part.type === 'tool-updateCanvasArtifact'
    ) {
      // Canvas artifact tool parts — render card with onClick or suppress
      const toolPart = part as { state?: string; output?: unknown }
      if (toolPart.state === 'output-available' && toolPart.output) {
        const output = toolPart.output as { artifactId?: unknown }
        // Skip failed creation attempts with no persisted artifact (artifactId
        // is '' when compile fails before DB insert — these are transient
        // failures the AI will retry, not something to surface in the chat).
        if (typeof output.artifactId !== 'string' || !output.artifactId) {
          return
        }
        if (latestPersistedCanvasArtifactPartIndexes.has(output.artifactId)) {
          return // Already rendered via data-canvasArtifact — skip
        }
        // No matching data part — render card with onClick
        const cardData = tryParseCanvasArtifactCardData(toolPart.output)
        if (cardData) {
          const latestStatus = latestCanvasArtifactStatuses.get(
            cardData.artifactId
          )
          const latestStatusOverride =
            latestStatus && latestStatus.sourceIndex > index
              ? latestStatus
              : undefined
          flushBuffer(`seg-${index}`)
          elements.push(
            <CanvasArtifactCard
              key={`${messageId}-canvas-tool-${index}`}
              data={
                latestStatusOverride
                  ? {
                      ...cardData,
                      status: latestStatusOverride.status,
                      draftRevision: latestStatusOverride.draftRevision,
                      currentVersionId: latestStatusOverride.currentVersionId
                    }
                  : cardData
              }
              onClick={
                onCanvasArtifactClick
                  ? () => onCanvasArtifactClick(cardData.artifactId)
                  : undefined
              }
            />
          )
          return
        }
      }
      // Input-streaming/input-available or unparseable — push to buffer
      buffer.push(part)
    } else if (part.type === 'data-canvasArtifact') {
      // Render a clickable canvas artifact card
      flushBuffer(`seg-${index}`)
      const canvasData = (part as { data?: CanvasArtifactData }).data
      if (
        canvasData?.artifactId &&
        latestPersistedCanvasArtifactPartIndexes.get(canvasData.artifactId) ===
          index
      ) {
        const latestStatus = latestCanvasArtifactStatuses.get(
          canvasData.artifactId
        )
        const latestStatusOverride =
          latestStatus && latestStatus.sourceIndex > index
            ? latestStatus
            : undefined
        elements.push(
          <CanvasArtifactCard
            key={`${messageId}-canvas-artifact-${index}`}
            data={
              latestStatusOverride
                ? {
                    ...canvasData,
                    status: latestStatusOverride.status,
                    draftRevision: latestStatusOverride.draftRevision,
                    currentVersionId: latestStatusOverride.currentVersionId
                  }
                : canvasData
            }
            onClick={
              onCanvasArtifactClick
                ? () => onCanvasArtifactClick(canvasData.artifactId)
                : undefined
            }
          />
        )
      }
    } else if (part.type === 'data-canvasArtifactStatus') {
      // Status updates don't render a visible element in chat
      // (the card already shows the latest status)
    } else if (part.type === 'tool-readCanvasArtifact') {
      const toolPart = part as {
        state?: string
        output?: unknown
      }
      if (toolPart.state === 'output-available') {
        if (isSuccessfulReadCanvasArtifactOutput(toolPart.output)) {
          return
        }
        flushBuffer(`seg-${index}`)
        elements.push(
          <DynamicToolDisplay
            key={`${messageId}-read-canvas-tool-${index}`}
            part={toDynamicToolPart(
              'readCanvasArtifact',
              part as ToolPartForDynamicFallback,
              `${messageId}-tool-${index}`
            )}
          />
        )
        return
      }
      if (toolPart.state === 'output-error') {
        flushBuffer(`seg-${index}`)
        elements.push(
          <DynamicToolDisplay
            key={`${messageId}-read-canvas-tool-${index}`}
            part={toDynamicToolPart(
              'readCanvasArtifact',
              part as ToolPartForDynamicFallback,
              `${messageId}-tool-${index}`
            )}
          />
        )
        return
      }
      buffer.push(part)
    } else if (part.type?.startsWith?.('tool-')) {
      const toolPart = part as {
        state?: string
        output?: unknown
      }
      const toolName = part.type.substring(5)
      // Subagent runs render as one calm status line each, never as rows in
      // the research process section.
      if (isSubagentToolName(toolName)) {
        const subagentPart = part as unknown as SubagentToolPart
        flushBuffer(`seg-${index}`)
        const subagentKey = `${messageId}-subagent-${subagentPart.toolCallId ?? index}`
        elements.push(
          isUnderTheHoodOn ? (
            <RunTreeLinkedStatusLine
              key={subagentKey}
              part={subagentPart}
              isMessageStreaming={isMessageStreaming}
            />
          ) : (
            <SubagentStatusLine
              key={subagentKey}
              part={subagentPart}
              isMessageStreaming={isMessageStreaming}
            />
          )
        )
        return
      }
      // Only dispatch through renderDisplayToolElement when the tool name is
      // registered in the Tool UI registry. renderToolPart returns a
      // "could not be rendered" placeholder for any output-available state,
      // so unregistered tools (tool-search, tool-fetch, …) must fall through
      // to the buffer → ResearchProcessSection path instead.
      if (
        isRegisteredToolUI(toolName) &&
        toolPart.state === 'output-available' &&
        toolPart.output
      ) {
        const element = renderDisplayToolElement(part, index)
        if (element) {
          flushBuffer(`seg-${index}`)
          elements.push(
            <Fragment key={`${messageId}-tool-ui-${index}`}>{element}</Fragment>
          )
          return
        }
      }
      buffer.push(part)
    } else if (part.type === 'reasoning' || part.type?.startsWith?.('data-')) {
      buffer.push(part)
    } else if (part.type === 'dynamic-tool') {
      flushBuffer(`seg-${index}`)
      const dynamicToolPart = part as DynamicToolPart
      if (
        dynamicToolPart.toolName === 'readCanvasArtifact' &&
        dynamicToolPart.state === 'output-available' &&
        isSuccessfulReadCanvasArtifactOutput(dynamicToolPart.output)
      ) {
        return
      }

      if (
        (dynamicToolPart.toolName === 'createCanvasArtifact' ||
          dynamicToolPart.toolName === 'updateCanvasArtifact') &&
        dynamicToolPart.state === 'output-available' &&
        dynamicToolPart.output &&
        typeof dynamicToolPart.output === 'object'
      ) {
        const artifactId = (dynamicToolPart.output as { artifactId?: unknown })
          .artifactId
        if (
          typeof artifactId === 'string' &&
          artifactId.length > 0 &&
          !latestPersistedCanvasArtifactPartIndexes.has(artifactId)
        ) {
          const cardData = tryParseCanvasArtifactCardData(
            dynamicToolPart.output
          )
          if (cardData) {
            const latestStatus = latestCanvasArtifactStatuses.get(
              cardData.artifactId
            )
            const latestStatusOverride =
              latestStatus && latestStatus.sourceIndex > index
                ? latestStatus
                : undefined
            elements.push(
              <CanvasArtifactCard
                key={`${messageId}-dynamic-canvas-tool-${index}`}
                data={
                  latestStatusOverride
                    ? {
                        ...cardData,
                        status: latestStatusOverride.status,
                        draftRevision: latestStatusOverride.draftRevision,
                        currentVersionId: latestStatusOverride.currentVersionId
                      }
                    : cardData
                }
                onClick={
                  onCanvasArtifactClick
                    ? () => onCanvasArtifactClick(cardData.artifactId)
                    : undefined
                }
              />
            )
            return
          }
        }
      }

      elements.push(
        <DynamicToolDisplay
          key={`${messageId}-dynamic-tool-${index}`}
          part={dynamicToolPart}
        />
      )
    }
  })

  // Edge case: tool-only response (no text at all) — render deferred tools at end
  for (const deferred of deferredDisplayParts) {
    elements.push(renderDisplayToolElement(deferred.part, deferred.index))
  }

  // Flush tail (no subsequent text)
  flushBuffer('tail')

  // If actions weren't shown inline (because visible content like cards
  // appeared after the last text), render them at the very end.
  if (!actionsShownInline && lastTextContent.trim()) {
    const isStreamingComplete = status !== 'streaming' && status !== 'submitted'
    const shouldShow = isLatestMessage ? isStreamingComplete : true
    elements.push(
      <MessageActions
        key={`${messageId}-trailing-actions`}
        message={lastTextContent}
        messageId={messageId}
        traceId={metadata?.otelTraceId ?? metadata?.traceId}
        feedbackScore={metadata?.feedbackScore}
        chatId={chatId}
        reload={reload ? () => reload(messageId) : undefined}
        status={status}
        visible={shouldShow}
        citationMaps={citationMaps}
      />
    )
  }

  return <>{elements}</>
}
