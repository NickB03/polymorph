import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildTraceUrl } from './trace-url'

const ENV = 'NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE'

describe('buildTraceUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns null when the template is unset', () => {
    vi.stubEnv(ENV, '')
    expect(buildTraceUrl('abc')).toBeNull()
  })

  it('fills the trace id into the template', () => {
    vi.stubEnv(ENV, 'https://phoenix.example/projects/p/traces/{traceId}')
    expect(buildTraceUrl('abc')).toBe(
      'https://phoenix.example/projects/p/traces/abc'
    )
  })

  it('encodes the trace id', () => {
    vi.stubEnv(ENV, 'https://phoenix.example/traces/{traceId}')
    expect(buildTraceUrl('a/b?c')).toBe(
      'https://phoenix.example/traces/a%2Fb%3Fc'
    )
  })

  it('accepts an http template', () => {
    vi.stubEnv(ENV, 'http://localhost:6006/traces/{traceId}')
    expect(buildTraceUrl('abc')).toBe('http://localhost:6006/traces/abc')
  })

  it('returns null when the template has no {traceId} token', () => {
    vi.stubEnv(ENV, 'https://phoenix.example/traces/')
    expect(buildTraceUrl('abc')).toBeNull()
  })

  it('returns null for a template that is not an http(s) URL', () => {
    vi.stubEnv(ENV, 'javascript:alert({traceId})')
    expect(buildTraceUrl('abc')).toBeNull()
  })

  it('returns null for a dot-only trace id', () => {
    vi.stubEnv(ENV, 'https://phoenix.example/traces/{traceId}')
    expect(buildTraceUrl('.')).toBeNull()
    expect(buildTraceUrl('..')).toBeNull()
  })

  it('returns null for an empty trace id', () => {
    vi.stubEnv(ENV, 'https://phoenix.example/traces/{traceId}')
    expect(buildTraceUrl('')).toBeNull()
  })
})
