import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { deleteCookie, getCookie } from '@/lib/utils/cookies'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

import { UnderTheHoodMenuItem } from './under-the-hood-menu-item'

// Renders the real Radix DropdownMenu, open, so the row's own select
// handling (pointer, Enter, Space) runs, not a mock of it.
function renderOpenMenu() {
  render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <UnderTheHoodMenuItem />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const toggle = screen.getByRole('switch', { name: 'Under the hood' })
  const row = toggle.closest('[role="menuitem"]') as HTMLElement
  return { toggle, row }
}

// The event sequence a mouse click makes, so Radix's pointer handlers run too.
function pointerClick(element: Element) {
  fireEvent.pointerDown(element, { pointerType: 'mouse', button: 0 })
  fireEvent.mouseDown(element, { button: 0 })
  fireEvent.pointerUp(element, { pointerType: 'mouse', button: 0 })
  fireEvent.mouseUp(element, { button: 0 })
  fireEvent.click(element, { button: 0 })
}

// Counts writes of the setting. Two handlers that both set "on" would leave
// the same end state, so the end state alone can't show a double toggle.
let writes = 0
const countWrite = () => {
  writes += 1
}

function expectOnceOnAndMenuOpen(toggle: HTMLElement) {
  expect(writes).toBe(1)
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(getCookie('underTheHood')).toBe('1')
  expect(screen.getByRole('menu')).toBeInTheDocument()
}

describe('UnderTheHoodMenuItem in a real dropdown menu', () => {
  beforeEach(() => {
    writes = 0
    window.addEventListener('underTheHoodChanged', countWrite)
  })

  afterEach(() => {
    window.removeEventListener('underTheHoodChanged', countWrite)
    deleteCookie('underTheHood')
  })

  it('starts off', () => {
    const { toggle } = renderOpenMenu()

    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('toggles once for a click on the switch', () => {
    const { toggle } = renderOpenMenu()

    pointerClick(toggle)

    expectOnceOnAndMenuOpen(toggle)
  })

  it('toggles once for a click on the label', () => {
    const { toggle } = renderOpenMenu()

    pointerClick(screen.getByText('Under the hood'))

    expectOnceOnAndMenuOpen(toggle)
  })

  it('toggles once for a click on the row beside the switch', () => {
    const { toggle, row } = renderOpenMenu()

    pointerClick(row)

    expectOnceOnAndMenuOpen(toggle)
  })

  it('toggles once for Enter on the focused row', () => {
    const { toggle, row } = renderOpenMenu()

    act(() => row.focus())
    fireEvent.keyDown(row, { key: 'Enter' })

    expectOnceOnAndMenuOpen(toggle)
  })

  it('toggles once for Space on the focused row', () => {
    const { toggle, row } = renderOpenMenu()

    act(() => row.focus())
    fireEvent.keyDown(row, { key: ' ' })

    expectOnceOnAndMenuOpen(toggle)
  })

  it('toggles back off on a second select', () => {
    const { toggle, row } = renderOpenMenu()

    act(() => row.focus())
    fireEvent.keyDown(row, { key: 'Enter' })
    fireEvent.keyDown(row, { key: 'Enter' })

    expect(writes).toBe(2)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(getCookie('underTheHood')).toBe('0')
  })
})
