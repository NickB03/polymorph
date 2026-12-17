import {
  isStepCount,
  type LanguageModel,
  readUIMessageStream,
  type Tool,
  tool,
  ToolLoopAgent,
  toUIMessageStream,
  type UIMessage
} from 'ai'
import { z } from 'zod'

import { getSubagentModelConfig } from '@/lib/config/load-models-config'
import type { fetchTool } from '@/lib/tools/fetch/server'
import type { createSearchTool } from '@/lib/tools/search/server'
import { createModelId } from '@/lib/utils'
import { getModel } from '@/lib/utils/registry'
import {
  isTracingEnabled,
  telemetryRecordingOptions
} from '@/lib/utils/telemetry'

import { throttleSubagentUpdates } from './run-updates'
import {
  STOPPED_BEFORE_FINISHING_NOTE,
  wasSubagentStopped
} from './stopped-run'

export const webResearcherInputSchema = z.object({
  task: z.string().min(1).max(2000)
})

export const WEB_RESEARCHER_SYSTEM_PROMPT = `You are a web research subagent. A lead agent has handed you one focused research task.

- Use the search tool to find sources, and the fetch tool to read the most relevant pages.
- Stay on the task you were given. Do not research anything else.
- Prefer primary and recent sources. Note when sources disagree.
- When you are done, end with a summary of your findings, under 300 words. Give the full source URL for each finding (https://...), so the lead agent can cite it.
- The lead agent only sees your final summary, so put everything that matters in it.
- If your tools are no longer available, stop researching and write your final summary from what you have found so far.`

/** Steps a run may take. The last one has no tools, so it writes the summary. */
export const WEB_RESEARCHER_MAX_STEPS = 8

const FINAL_STEP_INSTRUCTIONS = `${WEB_RESEARCHER_SYSTEM_PROMPT}

This is your last step and your tools are no longer available. Write your final summary now, with the full source URL for each finding.`

// Plain wording: the lead must not read an empty run as a success.
const NO_FINDINGS_SUMMARY =
  'The subagent stopped before reporting any findings.'
const STEP_ERROR_TEXT = 'This step failed.'

/** Passes a stream through, reporting the error of any `error` part. */
function captureFatalError<PART extends { type: string }>(
  stream: ReadableStream<PART>,
  onFatalError: (error: unknown) => void
): ReadableStream<PART> {
  return stream.pipeThrough(
    new TransformStream<PART, PART>({
      transform(part, controller) {
        if (part.type === 'error' && 'error' in part) onFatalError(part.error)
        controller.enqueue(part)
      }
    })
  )
}

type CreateWebResearcherToolArgs = {
  searchTool: ReturnType<typeof createSearchTool>
  fetchTool: typeof fetchTool
  /** Overrides the configured subagent model (tests). */
  model?: LanguageModel
  /** Clock for throttling streamed updates (tests). */
  now?: () => number
  /** The lead's effective telemetry setting; defaults to the global flag. */
  telemetryEnabled?: boolean
}

export function createWebResearcherTool({
  searchTool,
  fetchTool,
  model,
  now,
  telemetryEnabled
}: CreateWebResearcherToolArgs): Tool<{ task: string }, UIMessage> {
  return tool({
    description:
      'Delegate one focused web research task to a subagent that searches and reads pages on its own, then returns a short summary with source URLs. Call it several times in one step to research separate questions in parallel. Give each call a self-contained task.',
    inputSchema: webResearcherInputSchema,
    execute: async function* ({ task }, { abortSignal }) {
      const subagentModel = getSubagentModelConfig()
      const agent = new ToolLoopAgent({
        model: model ?? getModel(createModelId(subagentModel)),
        instructions: WEB_RESEARCHER_SYSTEM_PROMPT,
        tools: { search: searchTool, fetch: fetchTool },
        stopWhen: isStepCount(WEB_RESEARCHER_MAX_STEPS),
        // A run still calling tools at the cap would otherwise end on a tool
        // step, and the lead would get no summary or URLs to cite.
        prepareStep: ({ stepNumber }) =>
          stepNumber === WEB_RESEARCHER_MAX_STEPS - 1
            ? { activeTools: [], instructions: FINAL_STEP_INSTRUCTIONS }
            : undefined,
        // Set explicitly: the provider SDK doesn't know every current model's
        // output limit and warns when it has to guess.
        maxOutputTokens: 4096,
        ...(subagentModel.providerOptions && {
          providerOptions: subagentModel.providerOptions
        }),
        telemetry: {
          isEnabled: telemetryEnabled ?? isTracingEnabled(),
          functionId: 'web-researcher-subagent',
          ...telemetryRecordingOptions()
        }
      })

      // The UI stream hides error details, so keep the fatal error from the
      // agent's own stream and fail the tool with the real cause. Only `error`
      // parts end the run; a failed search or fetch is a `tool-error` part the
      // subagent recovers from, so it must not be mistaken for the cause.
      let fatalError: unknown
      try {
        const result = await agent.stream({ prompt: task, abortSignal })
        const messages = readUIMessageStream<UIMessage>({
          stream: toUIMessageStream({
            stream: captureFatalError(result.stream, error => {
              fatalError = error
            }),
            // Text for the subagent's own failed tool rows. Neutral, so a
            // failed search doesn't read as the whole subagent failing.
            onError: () => STEP_ERROR_TEXT
          }),
          terminateOnError: true
        })
        // Slimmed and coalesced: the UI needs no page text, and every update
        // re-sends the whole run. Text is kept whole, so the last update holds
        // the full summary that toModelOutput gives the lead.
        yield* throttleSubagentUpdates(messages, { now })
      } catch (error) {
        throw fatalError ?? error
      }

      // An abort ends the stream quietly; fail the tool so the run stops.
      abortSignal?.throwIfAborted()
    },
    toModelOutput: ({ output }) => {
      const lastText = output?.parts.findLast(part => part.type === 'text')
      const summary = lastText?.text.trim()
      if (!summary) return { type: 'text', value: NO_FINDINGS_SUMMARY }
      return {
        type: 'text',
        value: wasSubagentStopped(output)
          ? `${summary}\n\n${STOPPED_BEFORE_FINISHING_NOTE}`
          : summary
      }
    }
  })
}
