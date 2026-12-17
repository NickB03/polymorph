'use client'

import { useId } from 'react'

import { useUnderTheHood } from '@/hooks/use-under-the-hood'

import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

export function UnderTheHoodSwitch() {
  const { enabled, setEnabled } = useUnderTheHood()
  const id = useId()

  return (
    <div className="flex w-full items-center justify-between gap-2">
      <Label htmlFor={id} className="cursor-pointer font-normal">
        Under the hood
      </Label>
      <Switch id={id} checked={enabled} onCheckedChange={setEnabled} />
    </div>
  )
}
