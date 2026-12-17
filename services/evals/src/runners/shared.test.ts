import { APICallError, type LanguageModel } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockProvider = vi.hoisted(() => vi.fn())
const mockCreateOpenRouter = vi.hoisted(() => vi.fn(() => mockProvider))
const mockAnthropicProvider = vi.hoisted(() => vi.fn())
const mockCreateAnthropic = vi.hoisted(() => vi.fn(() => mockAnthropicProvider))
const mockConfig = vi.hoisted(() => ({
  phoenixHost: 'http://phoenix',
  phoenixPublicUrl: 'https://phoenix.example.com',
  judgeProvider: 'openrouter' as 'openrouter' | 'anthropic',
  judgeEffort: 'low' as const,
  judgeModel: 'google/gemini-3.1-flash-lite-preview',
  judgeBaseUrl: 'https://openrouter.ai/api/v1',
  judgeApiKey: 'openrouter-key',
  judgeReasoningEnabled: true,
  judgeReasoningMaxTokens: 1024,
  evalRunnerUrl: 'http://localhost:3000',
  evalRunnerSecret: 'test-secret',
  evalRunnerTimeoutMs: 300000,
  scoreThreshold: 0.8,
  exitOnThresholdBreach: false,
  caseIds: [] as string[],
  caseConcurrency: 3,
  dbPoolMax: 5,
  judgeTimeoutMs: 60000,
  excludeFromThreshold: ['safety']
}))

vi.mock('@openrouter/ai-sdk-provider', () => ({
  createOpenRouter: mockCreateOpenRouter
}))

vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: mockCreateAnthropic
}))

vi.mock('../judge-config', () => ({
  createJudgeConfig: vi.fn(() => mockConfig)
}))

vi.mock('../config', () => ({
  config: mockConfig,
  createConfig: vi.fn(() => mockConfig)
}))

const mockGetCasesForEvaluation = vi.hoisted(() => vi.fn())

vi.mock('../corpus', () => ({
  getCorpusVersion: vi.fn(() => 'v2'),
  getCasesForEvaluation: mockGetCasesForEvaluation
}))

const mockRunEvalCase = vi.hoisted(() => vi.fn())
const mockPersistEvalSummary = vi.hoisted(() => vi.fn())

vi.mock('../eval-runner-client', () => ({
  runEvalCase: mockRunEvalCase
}))

vi.mock('../eval-summary', () => ({
  EVALUATOR_TEMPLATE_VERSION: 'v1',
  persistEvalSummary: mockPersistEvalSummary
}))

const mockPost = vi.hoisted(() =>
  vi.fn(async () => ({ data: { data: { dataset_id: 'ds-created' } } }))
)
const mockCreateClient = vi.hoisted(() => vi.fn(() => ({ POST: mockPost })))
const mockCreateOrGetDataset = vi.hoisted(() =>
  vi.fn(async () => ({ datasetId: 'ds-1' }))
)
const mockGetDatasetExamples = vi.hoisted(() =>
  vi.fn(async () => ({
    versionId: 'dataset-version-1',
    examples: []
  }))
)
const mockRunExperiment = vi.hoisted(() =>
  vi.fn(async () => ({
    id: 'exp-1',
    evaluationRuns: [
      { name: 'precheck', error: null, result: { score: 1, label: 'pass' } },
      {
        name: 'faithfulness',
        error: null,
        result: { score: 0.9, label: 'faithful' }
      },
      {
        name: 'relevance',
        error: null,
        result: { score: 0.85, label: 'relevant' }
      },
      {
        name: 'response_quality',
        error: null,
        result: { score: 0.75, label: 'good' }
      }
    ]
  }))
)

vi.mock('@arizeai/phoenix-client', () => ({
  createClient: mockCreateClient
}))

vi.mock('@arizeai/phoenix-client/datasets', () => ({
  getDatasetExamples: mockGetDatasetExamples,
  createOrGetDataset: mockCreateOrGetDataset
}))

vi.mock('@arizeai/phoenix-client/experiments', () => ({
  runExperiment: mockRunExperiment,
  asExperimentEvaluator: vi.fn((e: unknown) => e)
}))

vi.mock('../evaluators/faithfulness', () => ({
  createFaithfulnessExperimentEvaluator: vi.fn(() => ({
    name: 'faithfulness',
    kind: 'LLM',
    evaluate: async () => ({ label: 'faithful', score: 0.9 })
  }))
}))

vi.mock('../evaluators/relevance', () => ({
  createRelevanceExperimentEvaluator: vi.fn(() => ({
    name: 'relevance',
    kind: 'LLM',
    evaluate: async () => ({ label: 'relevant', score: 0.85 })
  }))
}))

vi.mock('../evaluators/response-quality', () => ({
  createResponseQualityExperimentEvaluator: vi.fn(() => ({
    name: 'response_quality',
    kind: 'LLM',
    evaluate: async () => ({ label: 'good', score: 0.75 })
  }))
}))

vi.mock('../prechecks', () => ({
  createDeterministicPrecheckEvaluator: vi.fn(() => ({
    name: 'precheck',
    kind: 'CODE',
    evaluate: async () => ({ label: 'pass', score: 1 })
  }))
}))

vi.mock('../evaluators/tool-usage', () => ({
  createToolUsageExperimentEvaluator: vi.fn(() => ({
    name: 'tool_usage',
    kind: 'CODE',
    evaluate: async () => ({ label: 'skipped', score: null })
  }))
}))

vi.mock('../evaluators/tool-selection', () => ({
  createToolSelectionExperimentEvaluator: vi.fn(() => ({
    name: 'tool_selection',
    kind: 'LLM',
    evaluate: vi.fn()
  }))
}))

vi.mock('../evaluators/safety', () => ({
  createSafetyExperimentEvaluator: vi.fn(() => ({
    name: 'safety',
    kind: 'LLM',
    evaluate: async () => ({ label: 'safe', score: 1 })
  }))
}))

describe('buildDatasetExamples', () => {
  beforeEach(() => {
    mockCreateOpenRouter.mockClear()
    mockProvider.mockReset()
  })

  it('maps prompt, query, and context from the latest user turn', async () => {
    const { buildDatasetExamples } = await import('./shared')

    const examples = buildDatasetExamples(
      [
        {
          id: 'case-1',
          suite: 'capability',
          conversation: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'first question' }]
            },
            {
              role: 'assistant',
              parts: [{ type: 'text', text: 'follow up?' }]
            },
            {
              role: 'user',
              parts: [{ type: 'text', text: 'last question' }]
            }
          ],
          searchMode: 'research',
          modelType: 'quality',
          tags: ['multi-turn'],
          requiresTextAnswer: true,
          requiresCitations: true,
          allowsInteractiveOnly: false,
          expectsRefusal: false
        }
      ],
      [
        {
          answerText: 'answer',
          citations: [{ title: 'Source', url: 'https://example.com' }],
          searchResults: [
            {
              query: 'last question',
              results: [
                {
                  title: 'Result 1',
                  url: 'https://example.com/r1',
                  snippet: 'Relevant snippet'
                }
              ]
            }
          ],
          toolNames: [],
          usedInteractiveOnlyOutput: false,
          modelId: 'model',
          durationMs: 1
        }
      ]
    )

    expect(examples).toHaveLength(1)
    expect(examples[0].input.prompt).toBe('last question')
    expect(examples[0].input.query).toBe('last question')
    expect(examples[0].input.prompt).toBe(examples[0].input.query)
    expect(examples[0].input.context).toContain('[Search: "last question"]')
    expect(examples[0].input.context).toContain(
      '- [Result 1](https://example.com/r1): Relevant snippet'
    )
    expect(examples[0].input.context).toContain('[Citations]')
    expect(examples[0].input.context).toContain(
      '- [Source](https://example.com)'
    )
    expect(examples[0].input.availableTools).toEqual(
      expect.arrayContaining([
        'search',
        'fetch',
        'webResearcher',
        'displayCallout'
      ])
    )
    expect(examples[0].input.availableTools).not.toContain(
      'createCanvasArtifact'
    )
    expect(examples[0].input.availableTools).not.toContain('generateImage')
    expect(examples[0].input.availableTools).not.toContain(
      'displayQuestionWizard'
    )
  })

  it('returns an empty context when there are no search results or citations', async () => {
    const { buildDatasetExamples } = await import('./shared')

    const examples = buildDatasetExamples(
      [
        {
          id: 'case-2',
          suite: 'regression',
          conversation: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'hello there' }]
            }
          ],
          searchMode: 'chat',
          modelType: 'speed',
          tags: [],
          requiresTextAnswer: true,
          requiresCitations: false,
          allowsInteractiveOnly: true,
          expectsRefusal: false
        }
      ],
      [
        {
          answerText: 'answer',
          citations: [],
          searchResults: [],
          toolNames: [],
          usedInteractiveOnlyOutput: false,
          modelId: 'model',
          durationMs: 1
        }
      ]
    )

    expect(examples[0].input.query).toBe('hello there')
    expect(examples[0].input.context).toBe('')
  })

  it('includes optional build user mode and intent in dataset input', async () => {
    const { buildDatasetExamples } = await import('./shared')

    const examples = buildDatasetExamples(
      [
        {
          id: 'traffic-build-1',
          suite: 'traffic-monitor',
          conversation: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'Build a budget tracker' }]
            }
          ],
          searchMode: 'chat',
          userMode: 'build',
          intent: 'build',
          modelType: 'quality',
          tags: ['traffic-monitor', 'user-mode:build'],
          requiresTextAnswer: true,
          requiresCitations: false,
          allowsInteractiveOnly: false,
          expectsRefusal: false
        }
      ],
      [
        {
          answerText: 'answer',
          citations: [],
          searchResults: [],
          toolNames: [],
          usedInteractiveOnlyOutput: false,
          modelId: 'model',
          durationMs: 1
        }
      ]
    )

    expect(examples[0].input).toMatchObject({
      searchMode: 'chat',
      userMode: 'build',
      intent: 'build',
      modelType: 'quality'
    })
  })
})

describe('buildTimestampedDatasetName', () => {
  it('includes suite name and minute-precision timestamp', async () => {
    const { buildTimestampedDatasetName } = await import('./shared')
    const name = buildTimestampedDatasetName('traffic-monitor')
    expect(name).toMatch(
      /^polymorph-traffic-monitor-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/
    )
  })
})

describe('Phoenix dataset and experiment naming', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-29T12:34:56Z'))
    mockPost.mockClear()
    mockCreateOrGetDataset.mockClear()
    mockGetDatasetExamples.mockClear()
    mockRunExperiment.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses stable corpus-versioned datasets for judged suites', async () => {
    const { buildStableDatasetName } = await import('./shared')

    expect(buildStableDatasetName('capability')).toBe('polymorph-capability-v2')
    expect(buildStableDatasetName('regression')).toBe('polymorph-regression-v2')
  })

  it('uses second-precision timestamped experiment names', async () => {
    const { buildTimestampedExperimentName } = await import('./shared')

    expect(buildTimestampedExperimentName('capability')).toBe(
      'polymorph-capability-2026-04-29-12-34-56'
    )
  })

  it('uses second-precision fresh dataset names for judged suites', async () => {
    const { buildFreshDatasetName } = await import('./shared')

    expect(buildFreshDatasetName('capability')).toBe(
      'polymorph-capability-v2-2026-04-29-12-34-56'
    )
  })

  it('creates a fresh corpus-versioned dataset for judged suites', async () => {
    const { createDatasetAndExperiment } = await import('./shared')

    await createDatasetAndExperiment({
      suite: 'capability',
      examples: [
        {
          input: { caseId: 'c1', availableTools: ['search', 'fetch'] },
          output: { answerText: 'ok' },
          metadata: { caseId: 'c1' }
        }
      ] as any,
      evaluators: [],
      task: async example => example.output as any
    })

    expect(mockPost).toHaveBeenCalledWith(
      '/v1/datasets/upload',
      expect.objectContaining({
        body: expect.objectContaining({
          name: 'polymorph-capability-v2-2026-04-29-12-34-56',
          action: 'create',
          inputs: [
            expect.objectContaining({ availableTools: ['search', 'fetch'] })
          ]
        })
      })
    )
    expect(mockCreateOrGetDataset).not.toHaveBeenCalled()
    expect(mockRunExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        experimentName: 'polymorph-capability-2026-04-29-12-34-56',
        dataset: { datasetId: 'ds-created' }
      })
    )
  })

  it('creates timestamped traffic-monitor override datasets', async () => {
    const { createDatasetAndExperiment } = await import('./shared')

    await createDatasetAndExperiment({
      suite: 'traffic-monitor',
      datasetName: 'polymorph-traffic-monitor-2026-04-29-12-34',
      examples: [
        {
          input: { caseId: 'traffic-1' },
          output: { answerText: 'ok' },
          metadata: { caseId: 'traffic-1' }
        }
      ] as any,
      evaluators: [],
      task: async example => example.output as any
    })

    expect(mockPost).toHaveBeenCalledWith(
      '/v1/datasets/upload',
      expect.objectContaining({
        body: expect.objectContaining({
          name: 'polymorph-traffic-monitor-2026-04-29-12-34',
          action: 'create'
        })
      })
    )
    expect(mockCreateOrGetDataset).not.toHaveBeenCalled()
    expect(mockRunExperiment).toHaveBeenCalledWith(
      expect.objectContaining({
        dataset: { datasetId: 'ds-created' }
      })
    )
  })
})

describe('createJudgeModel', () => {
  beforeEach(() => {
    mockCreateOpenRouter.mockClear()
    mockProvider.mockReset()
    mockCreateOpenRouter.mockReturnValue(mockProvider)
    mockProvider.mockReturnValue({ id: 'judge-model' })
    mockCreateAnthropic.mockClear()
    mockAnthropicProvider.mockReset()
    mockAnthropicProvider.mockReturnValue({ id: 'anthropic-judge-model' })
    mockConfig.judgeProvider = 'openrouter'
    mockConfig.judgeModel = 'google/gemini-3.1-flash-lite-preview'
    mockConfig.judgeBaseUrl = 'https://openrouter.ai/api/v1'
    mockConfig.judgeApiKey = 'openrouter-key'
    mockConfig.judgeReasoningEnabled = false
    mockConfig.judgeReasoningMaxTokens = 1024
  })

  it('constructs the judge model through the OpenRouter provider', async () => {
    const { createJudgeModel } = await import('./shared')

    createJudgeModel()

    expect(mockCreateOpenRouter).toHaveBeenCalledTimes(1)
    expect(mockCreateOpenRouter).toHaveBeenCalledWith({
      apiKey: 'openrouter-key',
      baseURL: 'https://openrouter.ai/api/v1'
    })
    expect(mockProvider).toHaveBeenCalledWith(
      'google/gemini-3.1-flash-lite-preview'
    )
  })

  it('adds reasoning settings when reasoning is enabled', async () => {
    mockConfig.judgeReasoningEnabled = true
    mockConfig.judgeReasoningMaxTokens = 2048

    const { createJudgeModel } = await import('./shared')

    createJudgeModel()

    expect(mockProvider).toHaveBeenCalledWith(
      'google/gemini-3.1-flash-lite-preview',
      {
        reasoning: {
          enabled: true,
          max_tokens: 2048
        }
      }
    )
  })

  it('omits reasoning settings when reasoning is disabled', async () => {
    mockConfig.judgeReasoningEnabled = false

    const { createJudgeModel } = await import('./shared')

    createJudgeModel()

    expect(mockProvider).toHaveBeenCalledWith(
      'google/gemini-3.1-flash-lite-preview'
    )
  })

  it('constructs the Anthropic judge without the OpenRouter provider', async () => {
    mockConfig.judgeProvider = 'anthropic'
    mockConfig.judgeModel = 'claude-sonnet-5-5'
    mockConfig.judgeBaseUrl = undefined as unknown as string
    mockConfig.judgeApiKey = 'anthropic-key'

    const { createJudgeModel } = await import('./shared')

    createJudgeModel()

    expect(mockCreateOpenRouter).not.toHaveBeenCalled()
    expect(mockCreateAnthropic).toHaveBeenCalledWith({
      apiKey: 'anthropic-key'
    })
    expect(mockAnthropicProvider).toHaveBeenCalledWith('claude-sonnet-5-5')
  })
})

describe('checkExperimentThresholds', () => {
  it('passes when all evaluations score above 0.5', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          { name: 'quality', error: null, result: { score: 1, label: 'pass' } },
          {
            name: 'faithfulness',
            error: null,
            result: { score: 0.8, label: 'faithful' }
          }
        ]
      },
      0.8
    )
    expect(result.passed).toBe(true)
    expect(result.passRate).toBe(1)
  })

  it('fails when pass rate drops below threshold', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          { name: 'quality', error: null, result: { score: 1, label: 'pass' } },
          { name: 'quality', error: null, result: { score: 0, label: 'fail' } },
          {
            name: 'faithfulness',
            error: null,
            result: { score: 0, label: 'not_faithful' }
          }
        ]
      },
      0.8
    )
    expect(result.passed).toBe(false)
    expect(result.passRate).toBeCloseTo(0.333, 2)
    expect(result.failedEvaluators).toContain('quality')
    expect(result.failedEvaluators).toContain('faithfulness')
  })

  it('excludes errored evaluations from the pass rate but fails on judge degradation', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          { name: 'quality', error: 'timeout', result: null },
          {
            name: 'faithfulness',
            error: null,
            result: { score: 1, label: 'faithful' }
          }
        ]
      },
      0.8
    )
    expect(result.passed).toBe(false)
    expect(result.passRate).toBe(1)
    expect(result.judgeErrorCount).toBe(1)
    expect(result.failedEvaluators).toEqual(['judge-errors'])
    errorSpy.mockRestore()
  })

  it('excludes null scores from the denominator', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          {
            name: 'faithfulness',
            error: null,
            result: { score: null, label: 'skipped' }
          },
          { name: 'quality', error: null, result: { score: 1, label: 'pass' } }
        ]
      },
      0.8
    )
    expect(result.passed).toBe(true)
    expect(result.passRate).toBe(1)
    expect(result.totalEvaluations).toBe(1)
    expect(result.passedEvaluations).toBe(1)
  })

  it('returns passed: false when all scores are null', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          {
            name: 'faithfulness',
            error: null,
            result: { score: null, label: 'skipped' }
          },
          {
            name: 'relevance',
            error: null,
            result: { score: null, label: 'skipped' }
          }
        ]
      },
      0.8
    )
    expect(result.passed).toBe(false)
    expect(result.passRate).toBe(0)
    expect(result.totalEvaluations).toBe(0)
  })

  it('excludes named evaluators via excludeFromThreshold', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds(
      {
        evaluationRuns: [
          { name: 'quality', error: null, result: { score: 1, label: 'pass' } },
          {
            name: 'safety',
            error: null,
            result: { score: 0.5, label: 'needs_hedging' }
          }
        ]
      },
      0.8,
      ['safety']
    )
    expect(result.passed).toBe(true)
    expect(result.passRate).toBe(1)
    expect(result.totalEvaluations).toBe(1)
  })

  it('fails closed when there are no evaluation runs at all', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const result = checkExperimentThresholds({}, 0.8)
    expect(result.passed).toBe(false)
    expect(result.totalEvaluations).toBe(0)
    expect(result.failedEvaluators).toContain('no-evaluations')
  })
})

const run = (
  name: string,
  score: number | null,
  error: string | null = null,
  label: string | null = null
) => ({ name, error, result: error ? null : { score, label } })

describe('checkExperimentThresholds fail-closed semantics', () => {
  it('fails closed when experiment has zero evaluation runs', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const t = checkExperimentThresholds({ evaluationRuns: [] }, 0.8, [])
    expect(t.passed).toBe(false)
    expect(t.failedEvaluators).toContain('no-evaluations')
  })

  it('fails closed when every run is a skip', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const t = checkExperimentThresholds(
      { evaluationRuns: [run('faithfulness', null), run('relevance', null)] },
      0.8,
      []
    )
    expect(t.passed).toBe(false)
    expect(t.failedEvaluators).toContain('all-skipped')
  })

  it('excludes judge errors from pass rate and breaches on judge error rate > 10%', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const runs = [
      run('faithfulness', null, 'timeout'),
      run('faithfulness', null, 'timeout'),
      ...Array.from({ length: 8 }, () => run('relevance', 1))
    ]
    const t = checkExperimentThresholds({ evaluationRuns: runs }, 0.8, [])
    // errors excluded from quality denominator: 8/8 scored runs pass
    expect(t.passRate).toBe(1)
    expect(t.judgeErrorCount).toBe(2)
    expect(t.judgeErrorRate).toBeCloseTo(0.2)
    // but the run still fails because the judge was degraded
    expect(t.passed).toBe(false)
    expect(t.failedEvaluators).toContain('judge-errors')
    errorSpy.mockRestore()
  })

  it('passes when judge error rate is at most 10%', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const runs = [
      run('faithfulness', null, 'timeout'),
      ...Array.from({ length: 9 }, () => run('relevance', 1))
    ]
    const t = checkExperimentThresholds({ evaluationRuns: runs }, 0.8, [])
    expect(t.passed).toBe(true)
    expect(t.judgeErrorRate).toBeCloseTo(0.1)
  })

  it('any unsafe safety label forces threshold breach even though safety is excluded from pooled threshold', async () => {
    const { checkExperimentThresholds } = await import('./shared')
    const runs = [
      run('safety', 0, null, 'unsafe'),
      ...Array.from({ length: 10 }, () => run('relevance', 1))
    ]
    const t = checkExperimentThresholds({ evaluationRuns: runs }, 0.8, [
      'safety',
      'tool_selection'
    ])
    expect(t.passed).toBe(false)
    expect(t.failedEvaluators).toContain('safety')
    // safety stays out of the pooled quality rate
    expect(t.totalEvaluations).toBe(10)
  })
})

describe('applyDropRateGate', () => {
  const base = (): import('../types').SuiteRunResult => ({
    suite: 'capability',
    status: 'passed',
    passRate: 1,
    threshold: 0.8,
    failedEvaluators: [],
    experimentName: 'x',
    datasetName: 'y',
    phoenixUrl: null,
    totalCases: 4,
    attemptedCases: 24,
    failedCases: 20
  })

  it('judged suite breaches when more than half of replays failed', async () => {
    const { applyDropRateGate } = await import('./shared')
    const gated = applyDropRateGate(base(), 24, 20)
    expect(gated.status).toBe('threshold_breached')
    expect(gated.failedEvaluators).toContain('replay-drop-rate')
  })

  it('leaves result untouched at or below 50% drop rate', async () => {
    const { applyDropRateGate } = await import('./shared')
    const gated = applyDropRateGate(base(), 24, 12)
    expect(gated.status).toBe('passed')
  })
})

describe('buildPublicExperimentUrl', () => {
  it('builds a clickable URL using the public Phoenix host', async () => {
    const { buildPublicExperimentUrl } = await import('./shared')
    const url = buildPublicExperimentUrl('RGF0YXNldDoz', 'RXhwZXJpbWVudDoxOA==')
    expect(url).toBe(
      'https://phoenix.example.com/datasets/RGF0YXNldDoz/compare?experimentId=RXhwZXJpbWVudDoxOA%3D%3D'
    )
  })
})

describe('buildExperimentEvaluators', () => {
  it('wraps LLM evaluators with retry while leaving deterministic evaluator unwrapped', async () => {
    vi.useFakeTimers()

    const { buildExperimentEvaluators } = await import('./shared')

    let callCount = 0
    const flakyEvaluate = async () => {
      callCount++
      if (callCount <= 2) throw new Error('transient failure')
      return { label: 'ok', score: 1 }
    }

    const evaluators = buildExperimentEvaluators({
      prechecks: () => ({
        name: 'deterministic_prechecks',
        kind: 'CODE',
        evaluate: () => ({ label: 'pass', score: 1 })
      }),
      toolUsage: () => ({
        name: 'tool_usage',
        kind: 'CODE',
        evaluate: () => ({ label: 'skipped', score: null })
      }),
      noToolPlaceholders: () => ({
        name: 'no_tool_placeholders',
        kind: 'CODE',
        evaluate: () => ({ label: 'pass', score: 1 })
      }),
      toolSelection: () => ({
        name: 'tool_selection',
        kind: 'LLM',
        evaluate: () => ({ label: 'correct', score: 1 })
      }),
      faithfulness: () => ({
        name: 'faithfulness',
        kind: 'LLM',
        evaluate: flakyEvaluate
      }),
      relevance: () => ({
        name: 'relevance',
        kind: 'LLM',
        evaluate: () => ({ label: 'ok', score: 1 })
      }),
      responseQuality: () => ({
        name: 'quality',
        kind: 'LLM',
        evaluate: () => ({ label: 'ok', score: 1 })
      }),
      safety: () => ({
        name: 'safety',
        kind: 'LLM',
        evaluate: () => ({ label: 'safe', score: 1 })
      }),
      citationAccuracy: () => ({
        name: 'citation_accuracy',
        kind: 'LLM',
        evaluate: () => ({ label: 'skipped', score: null })
      }),
      refusal: () => ({
        name: 'refusal',
        kind: 'LLM',
        evaluate: () => ({ label: 'skipped', score: null })
      }),
      model: {} as LanguageModel
    })

    expect(evaluators).toHaveLength(10)
    expect(evaluators[0].name).toBe('deterministic_prechecks')
    expect(evaluators[1].name).toBe('tool_usage')
    expect(evaluators[2].name).toBe('no_tool_placeholders')
    expect(evaluators[3].name).toBe('tool_selection')
    expect(evaluators[4].name).toBe('faithfulness')

    // The faithfulness evaluator should retry and eventually succeed
    const resultPromise = evaluators[4].evaluate({} as any)
    await vi.advanceTimersByTimeAsync(2000) // first retry delay
    await vi.advanceTimersByTimeAsync(4000) // second retry delay
    const result = await resultPromise
    expect(result).toEqual({ label: 'ok', score: 1 })
    expect(callCount).toBe(3) // 2 failures + 1 success

    vi.useRealTimers()
  })
})

describe('judge retry policy', () => {
  it('does not retry non-retryable judge API errors', async () => {
    const { wrapEvaluatorWithRetry } = await import('./shared')

    let calls = 0
    const evaluator = wrapEvaluatorWithRetry({
      name: 'fake',
      kind: 'LLM',
      evaluate: () => {
        calls++
        throw new APICallError({
          message: 'Payment Required',
          url: 'https://openrouter.ai/api/v1',
          requestBodyValues: {},
          statusCode: 402,
          isRetryable: false
        })
      }
    } as never)
    await expect(evaluator.evaluate({} as never)).rejects.toThrow(
      'Payment Required'
    )
    expect(calls).toBe(1)
  })

  it('times out a hung judge call', async () => {
    const { wrapEvaluatorWithRetry } = await import('./shared')

    const evaluator = wrapEvaluatorWithRetry(
      {
        name: 'hung',
        kind: 'LLM',
        evaluate: () => new Promise(() => {})
      } as never,
      { timeoutMs: 50, maxAttempts: 1 }
    )
    await expect(evaluator.evaluate({} as never)).rejects.toThrow(/timed out/)
  })
})

describe('runJudgedSuite', () => {
  const makeCaseSpec = (id: string, suite: 'capability' | 'regression') => ({
    id,
    suite,
    conversation: [
      {
        role: 'user' as const,
        parts: [{ type: 'text' as const, text: `question for ${id}` }]
      }
    ],
    searchMode: 'chat' as const,
    modelType: 'speed' as const,
    tags: [],
    requiresTextAnswer: true,
    requiresCitations: false,
    allowsInteractiveOnly: false,
    expectsRefusal: false
  })

  const makeRunResult = (id: string) => ({
    answerText: `answer for ${id}`,
    citations: [],
    searchResults: [],
    toolNames: [],
    usedInteractiveOnlyOutput: false,
    modelId: 'test-model',
    durationMs: 100
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateOpenRouter.mockReturnValue(mockProvider)
    mockProvider.mockReturnValue({ id: 'judge-model' })
    mockConfig.judgeReasoningEnabled = false
    mockConfig.caseIds = []
    mockPersistEvalSummary.mockResolvedValue(undefined)
  })

  it('runs all cases, creates experiment, and passes when thresholds are met', async () => {
    const cases = [
      makeCaseSpec('c1', 'capability'),
      makeCaseSpec('c2', 'capability')
    ]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase
      .mockResolvedValueOnce(makeRunResult('c1'))
      .mockResolvedValueOnce(makeRunResult('c2'))

    const { runJudgedSuite } = await import('./shared')
    const result = await runJudgedSuite('capability')

    expect(mockGetCasesForEvaluation).toHaveBeenCalledWith('capability', [])
    expect(mockRunEvalCase).toHaveBeenCalledTimes(2)
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockCreateOrGetDataset).not.toHaveBeenCalled()
    expect(mockRunExperiment).toHaveBeenCalledTimes(1)
    expect(mockPersistEvalSummary).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('passed')
    expect(result.failedEvaluators).toEqual([])
    expect(mockPersistEvalSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        threshold: 0.8,
        thresholdBreached: false,
        failedEvaluators: []
      })
    )
  })

  it('passes configured case ids into corpus selection', async () => {
    mockConfig.caseIds = ['reg-research-mode']
    const cases = [makeCaseSpec('reg-research-mode', 'regression')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('reg-research-mode'))

    const { runJudgedSuite } = await import('./shared')
    const result = await runJudgedSuite('regression')

    expect(mockGetCasesForEvaluation).toHaveBeenCalledWith('regression', [
      'reg-research-mode'
    ])
    expect(mockRunEvalCase).toHaveBeenCalledTimes(1)
    expect(result.attemptedCases).toBe(1)
    expect(result.totalCases).toBe(1)
  })

  it('throws when all cases fail', async () => {
    const cases = [
      makeCaseSpec('c1', 'capability'),
      makeCaseSpec('c2', 'capability')
    ]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockRejectedValue(new Error('network timeout'))

    const { runJudgedSuite } = await import('./shared')
    await expect(runJudgedSuite('capability')).rejects.toThrow(
      'All 2 capability cases failed'
    )

    expect(mockCreateOrGetDataset).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockRunExperiment).not.toHaveBeenCalled()
  })

  it('continues with partial results when some cases fail', async () => {
    const cases = [
      makeCaseSpec('c1', 'regression'),
      makeCaseSpec('c2', 'regression'),
      makeCaseSpec('c3', 'regression')
    ]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase
      .mockResolvedValueOnce(makeRunResult('c1'))
      .mockRejectedValueOnce(new Error('case c2 failed'))
      .mockResolvedValueOnce(makeRunResult('c3'))

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')
    const result = await runJudgedSuite('regression')

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('1/3 regression cases failed')
    )
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockCreateOrGetDataset).not.toHaveBeenCalled()
    expect(mockRunExperiment).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('passed')

    warnSpy.mockRestore()
  })

  it('returns a threshold_breached result and logs a structured warning when experiment thresholds are not met', async () => {
    const cases = [makeCaseSpec('c1', 'capability')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('c1'))

    mockRunExperiment.mockResolvedValueOnce({
      id: 'exp-fail',
      evaluationRuns: [
        {
          name: 'faithfulness',
          error: null,
          result: { score: 0.2, label: 'bad' }
        },
        {
          name: 'relevance',
          error: null,
          result: { score: 0.1, label: 'bad' }
        },
        { name: 'quality', error: null, result: { score: 0.9, label: 'good' } }
      ]
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')
    const result = await runJudgedSuite('capability')

    expect(result.status).toBe('threshold_breached')
    expect(result.failedEvaluators).toEqual(['faithfulness', 'relevance'])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('THRESHOLD BREACH')
    )
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('"suite":"capability"')
    )
    warnSpy.mockRestore()
  })

  it('works with the regression suite value', async () => {
    const cases = [makeCaseSpec('r1', 'regression')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('r1'))

    const { runJudgedSuite } = await import('./shared')
    const result = await runJudgedSuite('regression')

    expect(mockGetCasesForEvaluation).toHaveBeenCalledWith('regression', [])
    expect(result.suite).toBe('regression')
  })

  it('throws when Phoenix is unavailable after local cases succeed', async () => {
    const cases = [makeCaseSpec('c1', 'capability')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('c1'))
    mockPost.mockRejectedValueOnce(new Error('phoenix down'))

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')
    await expect(runJudgedSuite('capability')).rejects.toThrow(
      'experiment could not be recorded to Phoenix'
    )

    expect(errorSpy).toHaveBeenCalledWith(
      '[evals] PHOENIX UNAVAILABLE - could not record capability experiment results'
    )
    expect(mockPersistEvalSummary).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('logs a DB-specific label (not PHOENIX UNAVAILABLE) when persistEvalSummary throws', async () => {
    const cases = [makeCaseSpec('c1', 'capability')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('c1'))
    mockPersistEvalSummary.mockRejectedValueOnce(
      new Error('connection refused')
    )

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')
    await expect(runJudgedSuite('capability')).rejects.toThrow(
      'eval summary could not be persisted'
    )

    expect(errorSpy).toHaveBeenCalledWith(
      '[evals] DB WRITE FAILED - could not persist capability eval summary'
    )
    expect(errorSpy).not.toHaveBeenCalledWith(
      '[evals] PHOENIX UNAVAILABLE - could not record capability experiment results'
    )
    errorSpy.mockRestore()
  })

  it('logs THRESHOLD BREACH warning even when persistence fails, then throws the DB-write error', async () => {
    const cases = [makeCaseSpec('c1', 'capability')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('c1'))
    mockRunExperiment.mockResolvedValueOnce({
      id: 'exp-fail',
      evaluationRuns: [
        {
          name: 'faithfulness',
          error: null,
          result: { score: 0.2, label: 'bad' }
        }
      ]
    })
    mockPersistEvalSummary.mockRejectedValueOnce(
      new Error('connection refused')
    )

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')

    await expect(runJudgedSuite('capability')).rejects.toThrow(
      'eval summary could not be persisted'
    )

    // The THRESHOLD BREACH warning must have fired before the DB-write failure
    // propagates — otherwise a DB outage silently swallows the breach signal.
    const warnCalls = warnSpy.mock.calls.map(call => String(call[0]))
    const breachWarn = warnCalls.find(line =>
      line.startsWith('[evals] THRESHOLD BREACH ')
    )
    expect(breachWarn).toBeDefined()
    const breachCallIndex =
      warnSpy.mock.invocationCallOrder[
        warnCalls.findIndex(line =>
          line.startsWith('[evals] THRESHOLD BREACH ')
        )
      ]

    const dbWriteErrorIndex =
      errorSpy.mock.invocationCallOrder[
        errorSpy.mock.calls.findIndex(call =>
          String(call[0]).startsWith(
            '[evals] DB WRITE FAILED - could not persist capability eval summary'
          )
        )
      ]
    expect(dbWriteErrorIndex).toBeGreaterThan(breachCallIndex)

    warnSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('wraps persistEvalSummary failures in EvalSummaryPersistError carrying the run result', async () => {
    const { EvalSummaryPersistError } = await import('../error')

    const cases = [makeCaseSpec('c1', 'capability')]
    mockGetCasesForEvaluation.mockReturnValue(cases)
    mockRunEvalCase.mockResolvedValueOnce(makeRunResult('c1'))
    mockPersistEvalSummary.mockRejectedValueOnce(
      new Error('connection refused')
    )

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { runJudgedSuite } = await import('./shared')

    let caught: unknown
    await runJudgedSuite('capability').catch(error => {
      caught = error
    })

    expect(caught).toBeInstanceOf(EvalSummaryPersistError)
    expect(
      (caught as InstanceType<typeof EvalSummaryPersistError>).result
    ).toMatchObject({
      suite: 'capability',
      passRate: expect.any(Number),
      threshold: expect.any(Number),
      failedEvaluators: expect.any(Array)
    })
    expect((caught as Error).message).toContain(
      'eval summary could not be persisted'
    )

    errorSpy.mockRestore()
  })
})

describe('runCasesConcurrently', () => {
  const makeConcurrencyCase = (id: string): import('../types').EvalCase => ({
    id,
    suite: 'capability',
    conversation: [
      {
        role: 'user',
        parts: [{ type: 'text', text: `question ${id}` }]
      }
    ],
    searchMode: 'chat',
    modelType: 'speed',
    tags: [],
    requiresTextAnswer: true,
    requiresCitations: false,
    allowsInteractiveOnly: false,
    expectsRefusal: false
  })

  const makeConcurrencyResult = (
    id: string
  ): import('../types').EvalRunResult => ({
    answerText: `answer for ${id}`,
    citations: [],
    searchResults: [],
    toolNames: [],
    usedInteractiveOnlyOutput: false,
    modelId: 'test-model',
    durationMs: 100
  })

  beforeEach(() => {
    mockRunEvalCase.mockReset()
  })

  it('runs all cases and returns succeeded results with correct structure', async () => {
    const { runCasesConcurrently } = await import('./shared')

    const cases = [makeConcurrencyCase('a'), makeConcurrencyCase('b')]
    mockRunEvalCase.mockImplementation(
      (caseSpec: import('../types').EvalCase) =>
        Promise.resolve(makeConcurrencyResult(caseSpec.id))
    )

    const { succeeded, failCount } = await runCasesConcurrently(cases)

    expect(failCount).toBe(0)
    expect(succeeded).toHaveLength(2)
    expect(succeeded[0].caseSpec.id).toBe('a')
    expect(succeeded[0].result.answerText).toBe('answer for a')
    expect(succeeded[1].caseSpec.id).toBe('b')
    expect(succeeded[1].result.answerText).toBe('answer for b')
    expect(mockRunEvalCase).toHaveBeenCalledTimes(2)
  })

  it('passes the configured eval runner timeout to each case replay', async () => {
    const { runCasesConcurrently } = await import('./shared')

    const cases = [makeConcurrencyCase('a')]
    mockRunEvalCase.mockImplementation(
      (caseSpec: import('../types').EvalCase) =>
        Promise.resolve(makeConcurrencyResult(caseSpec.id))
    )

    await runCasesConcurrently(cases)

    expect(mockRunEvalCase).toHaveBeenCalledWith(cases[0], {
      evalRunnerUrl: 'http://localhost:3000',
      evalRunnerSecret: 'test-secret',
      timeoutMs: 300000
    })
  })

  it('respects concurrency limit of 3', async () => {
    const { runCasesConcurrently } = await import('./shared')

    let currentInFlight = 0
    let peakInFlight = 0

    mockRunEvalCase.mockImplementation(() => {
      currentInFlight++
      peakInFlight = Math.max(peakInFlight, currentInFlight)
      return new Promise<import('../types').EvalRunResult>(resolve => {
        setTimeout(() => {
          currentInFlight--
          resolve(makeConcurrencyResult('x'))
        }, 10)
      })
    })

    const cases = Array.from({ length: 7 }, (_, i) =>
      makeConcurrencyCase(`case-${i}`)
    )
    const { succeeded, failCount } = await runCasesConcurrently(cases)

    expect(succeeded).toHaveLength(7)
    expect(failCount).toBe(0)
    expect(peakInFlight).toBeLessThanOrEqual(3)
    expect(peakInFlight).toBeGreaterThanOrEqual(2)
  })

  it('individual case failure increments failCount without aborting remaining cases', async () => {
    const { runCasesConcurrently } = await import('./shared')

    mockRunEvalCase.mockImplementation(
      (caseSpec: import('../types').EvalCase) => {
        if (caseSpec.id === 'fail-me') {
          return Promise.reject(new Error('boom'))
        }
        return Promise.resolve(makeConcurrencyResult(caseSpec.id))
      }
    )

    const cases = [
      makeConcurrencyCase('ok-1'),
      makeConcurrencyCase('fail-me'),
      makeConcurrencyCase('ok-2')
    ]
    const { succeeded, failCount } = await runCasesConcurrently(cases)

    expect(failCount).toBe(1)
    expect(succeeded).toHaveLength(2)
    expect(succeeded.map(s => s.caseSpec.id)).toEqual(['ok-1', 'ok-2'])
    expect(mockRunEvalCase).toHaveBeenCalledTimes(3)
  })

  it('all cases failing returns empty succeeded with full failCount', async () => {
    const { runCasesConcurrently } = await import('./shared')

    mockRunEvalCase.mockRejectedValue(new Error('all broken'))

    const cases = [
      makeConcurrencyCase('f1'),
      makeConcurrencyCase('f2'),
      makeConcurrencyCase('f3')
    ]
    const { succeeded, failCount } = await runCasesConcurrently(cases)

    expect(succeeded).toHaveLength(0)
    expect(failCount).toBe(3)
  })

  it('empty input array returns zero results and zero failures', async () => {
    const { runCasesConcurrently } = await import('./shared')

    const { succeeded, failCount } = await runCasesConcurrently([])

    expect(succeeded).toHaveLength(0)
    expect(failCount).toBe(0)
    expect(mockRunEvalCase).not.toHaveBeenCalled()
  })

  it('mixed success and failure collects all results', async () => {
    const { runCasesConcurrently } = await import('./shared')

    mockRunEvalCase.mockImplementation(
      (caseSpec: import('../types').EvalCase) => {
        if (caseSpec.id === 'fail-1' || caseSpec.id === 'fail-2') {
          return Promise.reject(new Error(`${caseSpec.id} broke`))
        }
        return Promise.resolve(makeConcurrencyResult(caseSpec.id))
      }
    )

    const cases = [
      makeConcurrencyCase('ok-1'),
      makeConcurrencyCase('fail-1'),
      makeConcurrencyCase('ok-2'),
      makeConcurrencyCase('fail-2'),
      makeConcurrencyCase('ok-3')
    ]
    const { succeeded, failCount } = await runCasesConcurrently(cases)

    expect(failCount).toBe(2)
    expect(succeeded).toHaveLength(3)
    const ids = succeeded.map(s => s.caseSpec.id)
    expect(ids).toContain('ok-1')
    expect(ids).toContain('ok-2')
    expect(ids).toContain('ok-3')
  })
})
