'use client'

import { Wrench } from 'lucide-react'

import { useUnderTheHood } from '@/hooks/use-under-the-hood'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

import { UnderTheHoodSwitch } from './under-the-hood-switch'

/**
 * The "Under the hood" row shared by the user and guest menus. Every way of
 * using it (a click on the switch, its label or the row, Enter or Space on
 * the focused row) toggles the setting exactly once and keeps the menu open.
 */
export function UnderTheHoodMenuItem() {
  const { enabled, setEnabled } = useUnderTheHood()

  return (
    <DropdownMenuItem
      onSelect={event => {
        // Keep the menu open. Selecting the row (Enter, Space or a click
        // beside the switch) toggles the setting.
        event.preventDefault()
        setEnabled(!enabled)
      }}
    >
      <Wrench className="mr-2 h-4 w-4" />
      {/* why: the switch and its label toggle on their own, so their
          clicks must not also reach the row's onSelect (double toggle). */}
      <div className="flex-1" onClick={event => event.stopPropagation()}>
        <UnderTheHoodSwitch />
      </div>
    </DropdownMenuItem>
  )
}
