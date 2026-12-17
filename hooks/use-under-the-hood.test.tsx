import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { deleteCookie, getCookie, setCookie } from '@/lib/utils/cookies'

import { UNDER_THE_HOOD_COOKIE, useUnderTheHood } from './use-under-the-hood'

describe('useUnderTheHood', () => {
  afterEach(() => {
    deleteCookie(UNDER_THE_HOOD_COOKIE)
  })

  it('uses the underTheHood cookie name', () => {
    expect(UNDER_THE_HOOD_COOKIE).toBe('underTheHood')
  })

  it('is off when there is no cookie', () => {
    const { result } = renderHook(() => useUnderTheHood())

    expect(result.current.enabled).toBe(false)
  })

  it('is off when the cookie holds 0 or an unknown value', () => {
    setCookie(UNDER_THE_HOOD_COOKIE, '0')
    const { result, rerender } = renderHook(() => useUnderTheHood())
    expect(result.current.enabled).toBe(false)

    setCookie(UNDER_THE_HOOD_COOKIE, 'yes')
    rerender()
    expect(result.current.enabled).toBe(false)
  })

  it('writes underTheHood=1 when turned on and 0 when turned off', () => {
    const { result } = renderHook(() => useUnderTheHood())

    act(() => result.current.setEnabled(true))
    expect(getCookie(UNDER_THE_HOOD_COOKIE)).toBe('1')
    expect(result.current.enabled).toBe(true)

    act(() => result.current.setEnabled(false))
    expect(getCookie(UNDER_THE_HOOD_COOKIE)).toBe('0')
    expect(result.current.enabled).toBe(false)
  })

  it('reads a saved setting back in a fresh hook', () => {
    const first = renderHook(() => useUnderTheHood())
    act(() => first.result.current.setEnabled(true))
    first.unmount()

    const { result } = renderHook(() => useUnderTheHood())

    expect(result.current.enabled).toBe(true)
  })

  it('keeps two mounted hooks in sync without a reload', () => {
    const a = renderHook(() => useUnderTheHood())
    const b = renderHook(() => useUnderTheHood())

    act(() => a.result.current.setEnabled(true))
    expect(b.result.current.enabled).toBe(true)

    act(() => b.result.current.setEnabled(false))
    expect(a.result.current.enabled).toBe(false)
  })
})
