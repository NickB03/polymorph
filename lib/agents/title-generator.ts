import { generateText } from 'ai'

import {
  isTracingEnabled,
  telemetryMetadataOptions,
  telemetryRecordingOptions
} from '@/lib/utils/telemetry'

import { getRelatedQuestionsModel } from '../config/model-types'
import { createModelId } from '../utils'
import { getModel } from '../utils/registry'

interface GenerateChatTitleParams {
  userMessageContent: string
  abortSignal?: AbortSignal
  correlationId?: string
}

/**
 * Generates a concise chat title using the small-task model configured for
 * related questions (see config/models/*.json).
 * @param userMessageContent The content of the user's first message.
 * @returns A promise that resolves to the generated title string.
 */
export async function generateChatTitle({
  userMessageContent,
  abortSignal,
  correlationId
}: GenerateChatTitleParams): Promise<string> {
  // Fallback title uses the first 75 characters of the message or a default string.
  const fallbackTitle = userMessageContent.substring(0, 75).trim() || 'New Chat'

  try {
    const titleModel = getRelatedQuestionsModel()
    const modelId = createModelId(titleModel)
    const systemPrompt = `System: You are an AI assistant specialized in creating very short, concise, and informative titles for chat conversations based on the user's first message. The title should ideally be 3-5 words long, and no more than 10 words. Only output the title itself, with no prefixes, labels, or quotation marks.`

    const telemetryMetadata = telemetryMetadataOptions({
      modelId,
      agentType: 'title-generator',
      promptLength: userMessageContent.length,
      ...(correlationId ? { correlationId } : {})
    })

    const { text: generatedTitle } = await generateText({
      model: getModel(modelId),
      system: systemPrompt,
      prompt: userMessageContent,
      abortSignal,
      // Set explicitly: the provider SDK doesn't know every current model's
      // output limit and warns when it has to guess.
      maxOutputTokens: 256,
      // Titles never benefit from reasoning; the configured small-task model
      // carries the provider options that turn it down or off.
      ...(titleModel.providerOptions && {
        providerOptions: titleModel.providerOptions
      }),
      runtimeContext: telemetryMetadata.runtimeContext,
      telemetry: {
        isEnabled: isTracingEnabled(),
        functionId: 'title-generation',
        ...telemetryRecordingOptions(),
        includeRuntimeContext: telemetryMetadata.includeRuntimeContext
      }
    })

    const cleanedTitle = generatedTitle.trim()

    // If the model returns an empty string, use the fallback.
    if (!cleanedTitle) {
      console.warn('LLM generated an empty title, using fallback.')
      return fallbackTitle
    }

    // Remove any surrounding quotes that the model might have added
    return cleanedTitle.replace(/^[\"']|[\"']$/g, '')
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'AbortError' || error.name === 'ResponseAborted')
    ) {
      if (process.env.NODE_ENV === 'development') {
        console.info('Title generation aborted; using fallback title.')
      }
    } else {
      console.error('Error generating chat title with LLM:', error)
    }
    // If LLM generation fails or is aborted, return the fallback title.
    return fallbackTitle
  }
}
