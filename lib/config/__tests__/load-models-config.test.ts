import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import defaultConfig from '@/config/models/default.json'

import {
  getSubagentModelConfig,
  loadModelsConfigSync,
  validateModelsConfigStructure
} from '../load-models-config'

// Both default and cloud profiles run chat/research on Claude Opus 5.5 with
// adaptive thinking (it cannot be disabled; effort sets the depth) and a
// summarized display so the UI's "Thoughts" disclosure has text to show.
// Background calls run on Claude Haiku 5.5 with thinking off, which Haiku
// allows at effort high or below.
describe('loadModelsConfig — Anthropic provider options', () => {
  const originalCloud = process.env.POLYMORPH_CLOUD_DEPLOYMENT
  const originalVana = process.env.VANA_CLOUD_DEPLOYMENT

  afterEach(() => {
    if (originalCloud === undefined) {
      delete process.env.POLYMORPH_CLOUD_DEPLOYMENT
    } else {
      process.env.POLYMORPH_CLOUD_DEPLOYMENT = originalCloud
    }
    if (originalVana === undefined) {
      delete process.env.VANA_CLOUD_DEPLOYMENT
    } else {
      process.env.VANA_CLOUD_DEPLOYMENT = originalVana
    }
  })

  describe.each([
    ['default profile', undefined],
    ['cloud profile', 'true']
  ] as const)('%s', (_label, cloudEnv) => {
    beforeEach(() => {
      if (cloudEnv) {
        process.env.POLYMORPH_CLOUD_DEPLOYMENT = cloudEnv
      } else {
        delete process.env.POLYMORPH_CLOUD_DEPLOYMENT
      }
      delete process.env.VANA_CLOUD_DEPLOYMENT
    })

    it.each([
      ['speed', 'low'],
      ['quality', 'medium']
    ] as const)(
      'uses Claude Opus 5.5 for the %s tier at effort %s',
      (tier, effort) => {
        const config = loadModelsConfigSync()
        for (const mode of ['chat', 'research'] as const) {
          const model = config.models.byMode[mode][tier]
          expect(model.id).toBe('claude-opus-5-5')
          expect(model.providerId).toBe('anthropic')
          expect(model.providerOptions?.anthropic).toEqual({
            thinking: { type: 'adaptive', display: 'summarized' },
            effort,
            fallbacks: 'default'
          })
        }
      }
    )

    it('runs background calls on Claude Haiku 5.5 with thinking off', () => {
      const config = loadModelsConfigSync()
      for (const key of ['relatedQuestions', 'trendingSuggestions'] as const) {
        const model = config.models[key]
        expect(model.id).toBe('claude-haiku-5-5')
        expect(model.providerId).toBe('anthropic')
        expect(model.providerOptions?.anthropic).toEqual({
          thinking: { type: 'disabled' },
          effort: 'low'
        })
      }
    })

    it('exposes a subagent model copied from relatedQuestions at effort low', () => {
      const config = loadModelsConfigSync()
      const model = getSubagentModelConfig()
      expect(model.id).toBeTruthy()
      expect(model.providerOptions?.anthropic?.effort).toBe('low')
      expect(model).toEqual(config.models.relatedQuestions)
    })
  })
})

describe('validateModelsConfigStructure', () => {
  const valid = structuredClone(defaultConfig)

  it('accepts the default config', () => {
    expect(() => validateModelsConfigStructure(valid)).not.toThrow()
  })

  it('rejects a config without models.subagent', () => {
    expect(() =>
      validateModelsConfigStructure({
        ...valid,
        models: { ...valid.models, subagent: undefined }
      })
    ).toThrow('Invalid models config: missing required sections')
  })
})
