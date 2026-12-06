import type { ReactNode } from 'react'
import { Surface } from '../common/Surface'
import { cn } from '../ui'

interface Props {
  value: ReactNode
  label: ReactNode
  /** Placement only. */
  className?: string
}

/** One of the wishlist's figures: the number, and what it counts under it. */
export function FigureTile({ value, label, className }: Props) {
  return (
    <Surface className={cn('flex min-w-0 flex-col gap-2xs px-md py-sm', className)}>
      <span className="text-lg font-semibold text-fg tabular-nums">{value}</span>
      <span className="text-xs text-fg-secondary">{label}</span>
    </Surface>
  )
}
