export type JudgeProvider = 'anthropic' | 'openrouter'

export type JudgeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const JUDGE_EFFORTS: readonly JudgeEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

export const DEFAULT_JUDGE_MODELS: Record<JudgeProvider, string> = {
  anthropic: 'claude-sonnet-5-5',
  openrouter: 'google/gemini-3.1-flash-lite-preview'
}

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

export interface JudgeConfig {
  judgeProvider: JudgeProvider
  judgeModel: string
  judgeBaseUrl?: string
  judgeApiKey?: string
  judgeReasoningEnabled: boolean
  judgeReasoningMaxTokens: number
  /** Anthropic only: thinking depth (replaces the reasoning token budget). */
  judgeEffort: JudgeEffort
}

export function validInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const n = parseInt(raw, 10)
  return Number.isNaN(n) ? fallback : n
}

export function validPositiveInt(
  raw: string | undefined,
  fallback: number
): number {
  const n = validInt(raw, fallback)
  return n > 0 ? n : fallback
}

export function requirePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string
): number {
  if (raw == null || raw === '') return fallback
  const n = parseInt(raw, 10)
  if (Number.isNaN(n) || n <= 0 || String(n) !== raw.trim()) {
    throw new Error(
      `Invalid ${name}: "${raw}" — must be a positive integer (or unset to use default ${fallback})`
    )
  }
  return n
}

export function validBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw == null) return fallback
  return raw === 'true'
}

function baseUrlHost(raw: string | undefined): string | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  try {
    return new URL(value).host
  } catch {
    return undefined
  }
}

// With JUDGE_PROVIDER unset, an OpenRouter JUDGE_BASE_URL keeps the judge on
// OpenRouter, so an env written for the old judge keeps working until it is
// switched over.
export function resolveJudgeProvider(env: NodeJS.ProcessEnv): JudgeProvider {
  const value = env.JUDGE_PROVIDER?.trim()
  if (!value) {
    return baseUrlHost(env.JUDGE_BASE_URL) === 'openrouter.ai'
      ? 'openrouter'
      : 'anthropic'
  }
  if (value === 'anthropic' || value === 'openrouter') return value
  throw new Error(
    `Invalid JUDGE_PROVIDER: "${value}". Valid providers: anthropic, openrouter`
  )
}

function parseJudgeEffort(raw: string | undefined): JudgeEffort {
  const value = raw?.trim()
  if (!value) return 'low'
  if ((JUDGE_EFFORTS as readonly string[]).includes(value)) {
    return value as JudgeEffort
  }
  throw new Error(
    `Invalid JUDGE_EFFORT: "${value}". Valid values: ${JUDGE_EFFORTS.join(', ')}`
  )
}

// The Anthropic judge falls back to the app's own key so one secret covers
// both; OpenRouter keeps requiring an explicit JUDGE_API_KEY.
function resolveJudgeApiKey(
  provider: JudgeProvider,
  env: NodeJS.ProcessEnv
): string | undefined {
  const judgeKey = env.JUDGE_API_KEY?.trim()
  if (judgeKey) return judgeKey
  return provider === 'anthropic'
    ? env.ANTHROPIC_API_KEY?.trim() || undefined
    : undefined
}

export function validateJudgeCredentials(
  env: NodeJS.ProcessEnv = process.env
): void {
  const provider = resolveJudgeProvider(env)
  parseJudgeEffort(env.JUDGE_EFFORT)

  if (!resolveJudgeApiKey(provider, env)) {
    throw new Error(
      provider === 'anthropic'
        ? 'JUDGE_API_KEY or ANTHROPIC_API_KEY is required for LLM judge evaluators. Set it in Railway env vars.'
        : 'JUDGE_API_KEY is required for LLM judge evaluators. Set it in Railway env vars.'
    )
  }

  const baseUrl = env.JUDGE_BASE_URL?.trim()
  if (baseUrl) {
    let host: string
    try {
      host = new URL(baseUrl).host
    } catch {
      throw new Error(
        `JUDGE_BASE_URL is not a valid URL: "${baseUrl}". Expected format: ${OPENROUTER_BASE_URL}`
      )
    }
    if (provider === 'anthropic' && host === 'openrouter.ai') {
      throw new Error(
        'JUDGE_BASE_URL points at OpenRouter but JUDGE_PROVIDER is anthropic. Unset JUDGE_BASE_URL or set JUDGE_PROVIDER=openrouter.'
      )
    }
  }

  // OpenRouter model ids look like "vendor/model"; Anthropic ids never do.
  const model = env.JUDGE_MODEL?.trim()
  if (provider === 'anthropic' && model?.includes('/')) {
    throw new Error(
      `JUDGE_MODEL "${model}" is an OpenRouter model id but the judge is on Anthropic. Unset JUDGE_MODEL or set it to an Anthropic model id.`
    )
  }
}

export function createJudgeConfig(
  env: NodeJS.ProcessEnv = process.env
): JudgeConfig {
  const judgeProvider = resolveJudgeProvider(env)
  const baseUrl = env.JUDGE_BASE_URL?.trim()
  return {
    judgeProvider,
    judgeModel: env.JUDGE_MODEL?.trim() || DEFAULT_JUDGE_MODELS[judgeProvider],
    judgeBaseUrl:
      baseUrl ||
      (judgeProvider === 'openrouter' ? OPENROUTER_BASE_URL : undefined),
    judgeApiKey: resolveJudgeApiKey(judgeProvider, env),
    judgeReasoningEnabled: validBool(env.JUDGE_REASONING_ENABLED, true),
    judgeReasoningMaxTokens: validPositiveInt(
      env.JUDGE_REASONING_MAX_TOKENS,
      1024
    ),
    judgeEffort: parseJudgeEffort(env.JUDGE_EFFORT)
  }
}
