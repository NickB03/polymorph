import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deleteCookie, setCookie } from '@/lib/utils/cookies'

import { MessageActions } from './message-actions'

const TEMPLATE = 'https://phoenix.example/projects/p/traces/{traceId}'

function renderActions(props: { isOwner?: boolean; traceId?: string }) {
  return render(
    <MessageActions
      message="Answer"
      messageId="m1"
      traceId={'traceId' in props ? props.traceId : 'trace-1'}
      isOwner={props.isOwner}
    />
  )
}

function queryTraceLink() {
  return screen.queryByRole('link', { name: 'Open trace' })
}

describe('MessageActions trace link', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE', TEMPLATE)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    deleteCookie('underTheHood')
  })

  it('shows "Open trace" for the owner with the switch on', () => {
    setCookie('underTheHood', '1', 365)
    renderActions({ isOwner: true })

    const link = queryTraceLink()
    expect(link).toBeInTheDocument()
    expect(link).toHaveAttribute(
      'href',
      'https://phoenix.example/projects/p/traces/trace-1'
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('hides it for a visitor even with the switch on', () => {
    setCookie('underTheHood', '1', 365)
    renderActions({ isOwner: false })
    expect(queryTraceLink()).not.toBeInTheDocument()
  })

  it('hides it when isOwner is not passed', () => {
    setCookie('underTheHood', '1', 365)
    renderActions({})
    expect(queryTraceLink()).not.toBeInTheDocument()
  })

  it('hides it when the switch is off', () => {
    renderActions({ isOwner: true })
    expect(queryTraceLink()).not.toBeInTheDocument()
  })

  it('hides it when there is no trace id', () => {
    setCookie('underTheHood', '1', 365)
    renderActions({ isOwner: true, traceId: undefined })
    expect(queryTraceLink()).not.toBeInTheDocument()
  })

  it('hides it when no trace URL template is set', () => {
    vi.stubEnv('NEXT_PUBLIC_PHOENIX_TRACE_URL_TEMPLATE', '')
    setCookie('underTheHood', '1', 365)
    renderActions({ isOwner: true })
    expect(queryTraceLink()).not.toBeInTheDocument()
  })
})
