import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { deleteCookie, getCookie } from '@/lib/utils/cookies'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() })
}))

vi.mock('@/lib/actions/chat-actions', () => ({
  clearChats: vi.fn()
}))

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: {
      signOut: vi.fn()
    }
  })
}))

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
  DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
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

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => (
    <button>{children}</button>
  ),
  AlertDialogAction: ({ children }: { children: React.ReactNode }) => (
    <button>{children}</button>
  )
}))

vi.mock('./external-link-items', () => ({
  ExternalLinkItems: () => <div>External links</div>
}))

vi.mock('./theme-menu-items', () => ({
  ThemeMenuItems: () => <div>Theme menu</div>
}))

import UserMenu from './user-menu'

const user = {
  id: 'user-1',
  email: 'admin@example.com',
  user_metadata: { full_name: 'Admin User' }
} as const

describe('UserMenu', () => {
  afterEach(() => {
    deleteCookie('underTheHood')
  })

  it('uses a stable trigger id for SSR hydration', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    expect(document.getElementById('user-menu-trigger')).toBeInTheDocument()
  })

  it('shows the admin section for the admin user', () => {
    render(<UserMenu user={user as never} isAdmin />)

    expect(screen.getByText('Admin')).toBeInTheDocument()
  })

  it('hides the admin section for non-admin users', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    expect(screen.queryByText('Admin')).not.toBeInTheDocument()
  })

  it('shows the Under the hood switch, off by default', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    const toggle = screen.getByRole('switch', { name: 'Under the hood' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('turns Under the hood on once per click on the switch', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    const toggle = screen.getByRole('switch', { name: 'Under the hood' })
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(getCookie('underTheHood')).toBe('1')
  })

  it('turns Under the hood on once per click on its label', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    fireEvent.click(screen.getByText('Under the hood'))

    expect(
      screen.getByRole('switch', { name: 'Under the hood' })
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('toggles Under the hood when its menu row is selected', () => {
    render(<UserMenu user={user as never} isAdmin={false} />)

    const toggle = screen.getByRole('switch', { name: 'Under the hood' })
    const row = toggle.closest('[role="menuitem"]') as HTMLElement
    fireEvent.click(row)
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(row)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(getCookie('underTheHood')).toBe('0')
  })
})
