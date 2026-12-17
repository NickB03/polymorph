import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { deleteCookie, getCookie } from '@/lib/utils/cookies'

vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  // Forwards clicks to onSelect, as Radix does for pointer and Enter/Space.
  DropdownMenuItem: ({
    children,
    onSelect
  }: {
    children: React.ReactNode
    onSelect?: (event: Event) => void
  }) => (
    <div role="menuitem" onClick={event => onSelect?.(event.nativeEvent)}>
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))

vi.mock('./external-link-items', () => ({
  ExternalLinkItems: () => <div>External links</div>
}))

vi.mock('./theme-menu-items', () => ({
  ThemeMenuItems: () => <div>Theme menu</div>
}))

import GuestMenu from './guest-menu'

describe('GuestMenu', () => {
  afterEach(() => {
    deleteCookie('underTheHood')
  })

  it('uses a stable trigger id for SSR hydration', () => {
    render(<GuestMenu />)

    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute(
      'id',
      'guest-menu-trigger'
    )
  })

  it('shows the Under the hood switch, off by default', () => {
    render(<GuestMenu />)

    const toggle = screen.getByRole('switch', { name: 'Under the hood' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('turns Under the hood on once per click on the switch', () => {
    render(<GuestMenu />)

    const toggle = screen.getByRole('switch', { name: 'Under the hood' })
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(getCookie('underTheHood')).toBe('1')
  })
})
