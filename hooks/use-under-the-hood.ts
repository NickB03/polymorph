'use client'

import { useSyncExternalStore } from 'react'

import { getCookie, setCookie } from '@/lib/utils/cookies'

export const UNDER_THE_HOOD_COOKIE = 'underTheHood'

// Fired on window whenever the setting changes, so every mounted user of the
// hook (user menu, messages, activity panel) re-reads the cookie at once.
const UNDER_THE_HOOD_CHANGE_EVENT = 'underTheHoodChanged'

function readUnderTheHood() {
  return getCookie(UNDER_THE_HOOD_COOKIE) === '1'
}

function subscribeToUnderTheHood(callback: () => void) {
  window.addEventListener(UNDER_THE_HOOD_CHANGE_EVENT, callback)
  return () => {
    window.removeEventListener(UNDER_THE_HOOD_CHANGE_EVENT, callback)
  }
}

function setUnderTheHood(on: boolean) {
  setCookie(UNDER_THE_HOOD_COOKIE, on ? '1' : '0', 365)
  window.dispatchEvent(new CustomEvent(UNDER_THE_HOOD_CHANGE_EVENT))
}

/**
 * The opt-in "Under the hood" setting, kept in a cookie. Off by default.
 * The server snapshot is always off, so server HTML and hydration match;
 * a saved "on" takes effect right after hydration.
 */
export function useUnderTheHood(): {
  enabled: boolean
  setEnabled: (on: boolean) => void
} {
  const enabled = useSyncExternalStore(
    subscribeToUnderTheHood,
    readUnderTheHood,
    () => false
  )
  return { enabled, setEnabled: setUnderTheHood }
}
