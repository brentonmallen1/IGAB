import type { ReactNode } from 'react'
import { usePeriodHeading } from './usePeriodHeading'

/**
 * The days a report's figures cover: the first line of its body, so a
 * screenshot or an exported picture carries its dates too. Nothing while
 * there is no range to state.
 */
export function ReportPeriod({
  start,
  end,
  children,
}: {
  start?: string | null
  end?: string | null
  /** What else the line says, after the dates. */
  children?: ReactNode
}) {
  const heading = usePeriodHeading()
  if (!start || !end) return null
  return (
    <p className="m-0 text-sm text-fg-secondary">
      {heading(start, end)}
      {children}
    </p>
  )
}
