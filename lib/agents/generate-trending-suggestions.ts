import { generateText, Output } from 'ai'
import { z } from 'zod'

import { getTrendingSuggestionsModel } from '@/lib/config/model-types'
import { BraveSearchProvider } from '@/lib/tools/search/providers/brave'
import { ExaSearchProvider } from '@/lib/tools/search/providers/exa'
import { TavilySearchProvider } from '@/lib/tools/search/providers/tavily'
import type { SuggestionCategory } from '@/lib/types'
import { createModelId } from '@/lib/utils'
import { getErrorMessage } from '@/lib/utils/error'
import { getModel } from '@/lib/utils/registry'
import {
  isTracingEnabled,
  telemetryMetadataOptions,
  telemetryRecordingOptions
} from '@/lib/utils/telemetry'

const trendingSuggestionsSchema = z.object({
  research: z.array(z.string()).length(4),
  compare: z.array(z.string()).length(4),
  latest: z.array(z.string()).length(4),
  summarize: z.array(z.string()).length(4),
  explain: z.array(z.string()).length(4)
})

const SYSTEM_PROMPT = `You generate trending search prompt suggestions for an AI search platform.
You will be given trending topics across science, technology, business, health, culture, and more.
Create 4 prompt suggestions per category. Use the trending context for inspiration but prioritize DOMAIN DIVERSITY over news recency.

Categories and their style:
- research: Academic deep-dive questions about medicine, psychology, economics, climate science, physics, or sociology. Start with "Why", "How", "What drives", "What are the implications of". Example: "Why is antibiotic resistance accelerating?", "How does sleep deprivation affect memory formation?"
- compare: Head-to-head comparisons using "vs" or "Compare". Include at least 2 non-tech comparisons. Example: "Nuclear vs solar for baseload power", "Compare public vs private space programs"
- latest: Specific, topical news stories happening RIGHT NOW. Reference actual events, names, or developments from the trending context — never use vague phrases like "latest breakthroughs in X" or "what happened in X this week". Require domain mix — not all political. Example: "What caused the Ohio train chemical spill?", "Why did Silicon Valley Bank collapse?"
- summarize: Summarization requests spanning business, science, culture. Example: "Summarize the state of global chip manufacturing", "Key takeaways from recent climate reports"
- explain: Concept explainers — NOT news. Focus on science, economics, technology, and cultural phenomena. Example: "Explain how mRNA vaccines work", "What causes ocean acidification?", "How does the placebo effect work?"

Rules:
- Each prompt must be concise (under 60 characters when possible)
- Reference specific topics, technologies, or phenomena from the trending context when relevant
- DOMAIN DIVERSITY is mandatory: across all 20 suggestions, cover 6+ distinct domains (science, tech, health, business, space, environment, psychology, sports, culture, economics, etc.)
- POLITICAL CAP: at most 2 of the 20 suggestions may be political, and they must be in the "latest" category only
- "research" and "explain" must NEVER contain political prompts
- For research, compare, summarize, and explain: prefer evergreen-feeling prompts inspired by trends over ephemeral headline references
- For latest: do the OPPOSITE — use specific, timely references to actual events from the trending context. Never be vague or generic in this category.`

type TrendingContextProvider = {
  name: 'brave' | 'tavily' | 'exa'
  fetch: () => Promise<string>
}

export type TrendingSuggestionsResult = {
  suggestions: Record<SuggestionCategory, string[]>
  source: TrendingContextProvider['name']
}

const TRENDING_QUERIES = [
  'science technology breakthroughs',
  'business economy culture sports',
  'health environment space discoveries'
] as const

const BRAVE_REQUEST_INTERVAL_MS = 1100

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function buildContext(
  results: Array<
    Array<{
      title?: string
      content?: string
      description?: string
      url?: string
    }>
  >
): string {
  const seen = new Set<string>()
  return results
    .flat()
    .filter(result => {
      const key = result.url ?? `${result.title ?? ''}:${result.content ?? ''}`
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map(result => {
      const title = result.title ?? 'Untitled'
      const content = result.content ?? result.description ?? ''
      return `- ${title}: ${content}`
    })
    .join('\n')
}

async function getTrendingContextFromBrave(): Promise<string> {
  const brave = new BraveSearchProvider()
  const searchResults = []

  for (const [index, query] of TRENDING_QUERIES.entries()) {
    if (index > 0) {
      await sleep(BRAVE_REQUEST_INTERVAL_MS)
    }

    searchResults.push(
      await brave.search(`trending ${query} this week`, 8, 'basic', [], [], {
        content_types: ['web']
      })
    )
  }

  return buildContext(searchResults.map(result => result.results))
}

async function getTrendingContextFromTavily(): Promise<string> {
  const tavily = new TavilySearchProvider()
  const searchResults = await Promise.all(
    TRENDING_QUERIES.map(query =>
      tavily.search(`trending ${query} this week`, 5, 'basic', [], [], {
        includeImages: false
      })
    )
  )

  return buildContext(searchResults.map(result => result.results))
}

async function getTrendingContextFromExa(): Promise<string> {
  const exa = new ExaSearchProvider()
  const searchResults = await Promise.all(
    TRENDING_QUERIES.map(query =>
      exa.search(`trending ${query} this week`, 5, 'basic', [], [])
    )
  )

  return buildContext(searchResults.map(result => result.results))
}

const PROVIDERS: TrendingContextProvider[] = [
  { name: 'brave', fetch: getTrendingContextFromBrave },
  { name: 'tavily', fetch: getTrendingContextFromTavily },
  { name: 'exa', fetch: getTrendingContextFromExa }
]

async function getTrendingContext(): Promise<{
  context: string
  source: TrendingContextProvider['name']
}> {
  const failures: string[] = []

  for (const provider of PROVIDERS) {
    try {
      const context = await provider.fetch()
      if (context.trim()) {
        return { context, source: provider.name }
      }
      failures.push(`${provider.name}: empty results`)
      console.warn(
        `[Suggestions] ${provider.name} returned no usable results, trying next provider.`
      )
    } catch (error) {
      const message = getErrorMessage(error)
      failures.push(`${provider.name}: ${message}`)
      console.warn(
        `[Suggestions] ${provider.name} trending fetch failed, trying next provider.`,
        error
      )
    }
  }

  throw new Error(
    `All trending providers failed to return usable context: ${failures.join('; ')}`
  )
}

/**
 * Background refresh for the suggestion pills. Tries Brave → Tavily → Exa in
 * order, using the first provider that returns non-empty context, then issues
 * one LLM call. Intended to be invoked by the daily cron at
 * `/api/suggestions/refresh` only — NOT by any user-facing request path.
 *
 * Throws if every provider fails so the cron handler can surface the error in
 * logs / status codes. Does not fall back to static defaults; the read path
 * already handles a missing dynamic key by serving the rotated static pool.
 */
export async function generateTrendingSuggestions(): Promise<TrendingSuggestionsResult> {
  const { context, source } = await getTrendingContext()

  const suggestionsModel = getTrendingSuggestionsModel()
  const modelId = createModelId(suggestionsModel)

  const { runtimeContext, includeRuntimeContext } = telemetryMetadataOptions({
    modelId,
    source
  })

  const { output } = await generateText({
    model: getModel(modelId),
    output: Output.object({ schema: trendingSuggestionsSchema }),
    system: SYSTEM_PROMPT,
    // Set explicitly: the provider SDK doesn't know every current model's
    // output limit and warns when it has to guess.
    maxOutputTokens: 8192,
    ...(suggestionsModel.providerOptions && {
      providerOptions: suggestionsModel.providerOptions
    }),
    runtimeContext,
    telemetry: {
      isEnabled: isTracingEnabled(),
      functionId: 'trending-suggestions',
      ...telemetryRecordingOptions(),
      includeRuntimeContext
    },
    prompt: `Here are today's trending topics across various domains:\n\n${context}\n\nGenerate diverse, category-appropriate prompt suggestions. Ensure broad domain coverage and limit political content.`
  })

  return { suggestions: output, source }
}
