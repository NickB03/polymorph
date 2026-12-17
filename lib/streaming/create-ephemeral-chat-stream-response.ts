import {
  consumeStream,
  createUIMessageStream,
  createUIMessageStreamResponse,
  pruneMessages,
  smoothStream,
  UIMessageStreamWriter
} from 'ai'
import { randomUUID } from 'crypto'

import { createChatValidationContract } from '@/lib/agents/chat/message-contract'
import { GUEST_USER_ID } from '@/lib/canvas/constants'
import {
  hasGuestCanvasSecret,
  verifyGuestCanvasToken
} from '@/lib/canvas/guest-token'
import { loadCanvasArtifactState } from '@/lib/canvas/service'
import type { CanvasToolContext } from '@/lib/canvas/tool-context'
import type { UIMessage } from '@/lib/types/ai'
import { createModelId } from '@/lib/utils'
import { getErrorMessage } from '@/lib/utils/error'
import { jsonError } from '@/lib/utils/json-error'
import { flushTraces, withOtelRootSpan } from '@/lib/utils/telemetry'

import { maybeTruncateMessages } from '../utils/context-window'

import { convertChatMessages } from './helpers/convert-chat-messages'
import { hasPendingInteractiveTool } from './helpers/has-pending-interactive-tool'
import { inlineFileUrls } from './helpers/inline-file-urls'
import { hasNativeInteractiveToolOutput } from './helpers/native-tool-output-continuation'
import { streamRelatedQuestions } from './helpers/stream-related-questions'
import {
  needsReasoningStrip,
  stripReasoningParts
} from './helpers/strip-reasoning-parts'
import { createCanvasEmitter } from './helpers/write-canvas-data'
import { BaseStreamConfig } from './types'

type EphemeralStreamConfig = Pick<
  BaseStreamConfig,
  | 'model'
  | 'abortSignal'
  | 'searchMode'
  | 'userMode'
  | 'intent'
  | 'modelType'
  | 'trigger'
  | 'agentFactory'
> & {
  messages: UIMessage[]
  chatId?: string
  guestCanvasToken?: string
}

export async function createEphemeralChatStreamResponse(
  config: EphemeralStreamConfig
): Promise<Response> {
  const {
    messages,
    model,
    abortSignal,
    userMode,
    modelType,
    chatId,
    trigger,
    guestCanvasToken,
    agentFactory
  } = config
  const modelId = createModelId(model)
  const validationContract = createChatValidationContract(modelId)

  if (!messages || messages.length === 0) {
    return jsonError('BAD_REQUEST', 'messages are required', 400)
  }

  const correlationId = randomUUID()
  let otelTraceId: string | undefined

  const stream = createUIMessageStream<UIMessage>({
    // Pass originalMessages so handleUIMessageStreamFinish reuses the
    // assistant message ID on native client-side tool-output continuations.
    originalMessages: messages,
    execute: async ({ writer }: { writer: UIMessageStreamWriter }) => {
      const executeBody = async () => {
        const validatedMessages = await validationContract.validate(messages)
        const messagesToConvert = needsReasoningStrip(modelId)
          ? stripReasoningParts(validatedMessages)
          : validatedMessages

        // Build canvas tool context for guest users. Without a signing secret
        // the guest token can never be issued, so leave canvas tools
        // unregistered instead of failing after the artifact is created.
        let canvasToolContext: CanvasToolContext | undefined
        if (chatId && hasGuestCanvasSecret()) {
          // Verify guest canvas token if provided
          let verifiedToken: Awaited<
            ReturnType<typeof verifyGuestCanvasToken>
          > = null
          if (guestCanvasToken) {
            verifiedToken = await verifyGuestCanvasToken(guestCanvasToken)
          }
          const currentArtifact = verifiedToken
            ? await loadCanvasArtifactState({
                artifactId: verifiedToken.artifactId,
                userId: GUEST_USER_ID
              })
            : null

          const emitter = createCanvasEmitter(writer)
          canvasToolContext = {
            chatId,
            userId: GUEST_USER_ID,
            isGuest: true,
            emitter,
            ...(verifiedToken ? { guestCanvasToken } : {}),
            ...(currentArtifact
              ? {
                  currentArtifact: {
                    artifactId: currentArtifact.artifactId,
                    draftRevision: currentArtifact.draftRevision
                  }
                }
              : {})
          }
        }

        const chatAgent = agentFactory({
          modelId,
          writer,
          correlationId,
          otelTraceId,
          canvasToolContext,
          ...(chatId
            ? {
                imageToolContext: {
                  userId: GUEST_USER_ID,
                  chatId,
                  isGuest: true
                }
              }
            : {})
        })

        // Converted after the agent exists: its tools turn saved subagent
        // runs into their summaries.
        let modelMessages = await convertChatMessages(
          messagesToConvert,
          chatAgent.tools
        )

        modelMessages = pruneMessages({
          messages: modelMessages,
          reasoning: 'before-last-message',
          toolCalls: 'before-last-2-messages',
          emptyMessages: 'remove'
        })

        // Inline any HTTPS file URLs as binary data so the model receives
        // image content directly instead of URLs it cannot fetch. Guests have
        // no authenticated identity, so private storage paths are never inlined.
        modelMessages = await inlineFileUrls(modelMessages, null)

        modelMessages = maybeTruncateMessages(modelMessages, model)

        const result = await chatAgent.stream({
          messages: modelMessages,
          abortSignal,
          experimental_transform: smoothStream({ chunking: 'word' })
        })
        // NOTE: Do NOT call result.consumeStream() here — writer.merge()
        // already consumes the stream via toUIMessageStream(), making an
        // additional consumeStream() call redundant.
        writer.merge(
          result.toUIMessageStream({
            messageMetadata: ({ part }) => {
              if (part.type === 'start') {
                return {
                  correlationId,
                  ...(otelTraceId ? { otelTraceId } : {}),
                  userMode,
                  modelType,
                  modelId
                }
              }
            }
          })
        )

        const responseMessages = (await result.response).messages
        if (
          !hasNativeInteractiveToolOutput(messages) &&
          responseMessages &&
          responseMessages.length > 0 &&
          !hasPendingInteractiveTool(responseMessages)
        ) {
          const lastUserMessage = [...modelMessages]
            .reverse()
            .find(msg => msg.role === 'user')
          const messagesForQuestions = lastUserMessage
            ? [lastUserMessage, ...responseMessages]
            : responseMessages
          await streamRelatedQuestions(
            writer,
            messagesForQuestions,
            abortSignal,
            correlationId
          )
        }
      } // end executeBody

      await withOtelRootSpan(
        {
          name: 'guest-chat-response',
          sessionId: chatId,
          metadata: {
            correlationId,
            executionMode: 'guest-chat',
            modelId,
            userMode,
            modelType
          }
        },
        async activeTrace => {
          otelTraceId = activeTrace.otelTraceId
          await executeBody()
        }
      )
    },
    onError: (error: unknown) => {
      return getErrorMessage(error)
    },
    onFinish: async () => {
      await flushTraces()
    }
  })

  return createUIMessageStreamResponse({
    stream,
    consumeSseStream: consumeStream
  })
}
