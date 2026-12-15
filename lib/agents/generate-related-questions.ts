import { type ModelMessage, Output, streamText } from 'ai'

import {
  isTracingEnabled,
  telemetryMetadataOptions,
  telemetryRecordingOptions
} from '@/lib/utils/telemetry'

import { getRelatedQuestionsModel } from '../config/model-types'
import { relatedQuestionSchema } from '../schema/related'
import { createModelId } from '../utils'
import { getModel } from '../utils/registry'

import { RELATED_QUESTIONS_PROMPT } from './prompts/related-questions-prompt'

export function createRelatedQuestionsStream(
  messages: ModelMessage[],
  abortSignal?: AbortSignal,
  correlationId?: string
) {
  const relatedModel = getRelatedQuestionsModel()
  const modelId = createModelId(relatedModel)

  const { runtimeContext, includeRuntimeContext } = telemetryMetadataOptions({
    modelId,
    agentType: 'related-questions-generator',
    messageCount: messages.length,
    ...(correlationId ? { correlationId } : {})
  })

  return streamText({
    model: getModel(modelId),
    output: Output.array({
      element: relatedQuestionSchema,
      name: 'RelatedQuestion',
      description: 'Generate a concise follow-up question (max 10-12 words)'
    }),
    system: RELATED_QUESTIONS_PROMPT,
    messages: [
      ...messages,
      {
        role: 'user',
        content:
          'Based on the conversation history and search results, generate 3 unique follow-up questions that would help the user explore different aspects of the topic. Focus on questions that dig deeper into specific findings or explore related areas not yet covered.'
      }
    ],
    abortSignal,
    // Set explicitly: the provider SDK doesn't know every current model's
    // output limit and warns when it has to guess.
    maxOutputTokens: 2048,
    ...(relatedModel.providerOptions && {
      providerOptions: relatedModel.providerOptions
    }),
    runtimeContext,
    telemetry: {
      isEnabled: isTracingEnabled(),
      functionId: 'related-questions',
      ...telemetryRecordingOptions(),
      includeRuntimeContext
    }
  })
}
