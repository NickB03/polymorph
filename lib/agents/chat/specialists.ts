import { z } from 'zod'

import {
  competitorResearchInputSchema,
  competitorResearchOutputSchema,
  competitorResearchToolName
} from './specialists/competitor-research'
import {
  WEB_RESEARCHER_SYSTEM_PROMPT,
  webResearcherInputSchema
} from './subagents/web-researcher'
import type { ChatAgentTools } from './toolset'

export type ChatSpecialist<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny
> = {
  name: string
  description: string
  inputSchema: TInput
  outputSchema: TOutput
  systemPrompt: string
  toolNames: Array<keyof ChatAgentTools>
}

export function defineChatSpecialist<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny
>(specialist: ChatSpecialist<TInput, TOutput>) {
  return specialist
}

export const competitorResearchSpecialist = defineChatSpecialist({
  name: 'competitorResearch',
  description:
    'Live competitor analysis with a summary, matrix, and notable risks.',
  inputSchema: competitorResearchInputSchema,
  outputSchema: competitorResearchOutputSchema,
  systemPrompt:
    'Compare the provided competitors against the requested dimensions using live search and fetch evidence, then produce structured findings.',
  toolNames: [competitorResearchToolName]
})

export const competitorResearchSpecialistFixture = competitorResearchSpecialist

// The tool's output is the subagent's UIMessage; the lead only sees the
// final summary (via toModelOutput).
const webResearcherOutputSchema = z
  .object({
    id: z.string(),
    role: z.literal('assistant'),
    parts: z.array(z.object({ type: z.string() }).passthrough())
  })
  .passthrough()

export const webResearcherSpecialist = defineChatSpecialist({
  name: 'webResearcher',
  description:
    'Subagent that researches one focused question on the web and returns a short summary with source URLs.',
  inputSchema: webResearcherInputSchema,
  outputSchema: webResearcherOutputSchema,
  systemPrompt: WEB_RESEARCHER_SYSTEM_PROMPT,
  toolNames: ['webResearcher']
})

export const chatSpecialistFixtures = [
  competitorResearchSpecialist,
  webResearcherSpecialist
]
