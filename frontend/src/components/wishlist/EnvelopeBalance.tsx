import type { ReactNode } from 'react'
import { useFormatters } from '../../hooks/useFormatters'
import { Facts } from '../ui'

interface Props {
  /** What the envelope holds this month; null with no envelope chosen, or
   *  while its balance loads. */
  available: number | null
  /** Anything more about it: a priority that comes out of it too. */
  children?: ReactNode
}

/**
 * Under the envelope picker, in the add form and in an item: what the
 * envelope holds, as a figure beside its label, and that nothing is moved.
 *
 * It does not name the envelope — the picker right above it does. Saying
 * "Clothing holds $0.00" again, in a bordered box, read as a second picker
 * with the same envelope in it.
 */
export function EnvelopeBalance({ available, children }: Props) {
  const { formatMoney } = useFormatters()
  return (
    <div className="flex flex-col gap-xs">
      {available !== null && (
        <Facts
          layout="list"
          items={[{ label: 'Available this month', value: formatMoney(available) }]}
        />
      )}
      {children}
      <p className="m-0 text-xs text-fg-muted">
        Only shows you the balance. Nothing is set aside or moved.
      </p>
    </div>
  )
}
