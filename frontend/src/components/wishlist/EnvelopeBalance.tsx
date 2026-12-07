import type { WishPriorityShare } from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { Badge, Facts, type Fact } from '../ui'

interface Props {
  /** What the envelope holds this month; null with no envelope chosen, or
   *  while its balance loads. */
  available: number | null
  /** A priority that comes out of the same envelope (served
   *  `priority_share`), and whose it is: "Household", "Jane Doe". */
  share?: { of: WishPriorityShare; owner: string } | null
}

/**
 * Under the envelope picker, in the add form and in an item: what the
 * envelope holds, and a priority that shares it, each as a label and a
 * value.
 *
 * It does not name the envelope — the picker right above it does. Saying
 * "Clothing holds $0.00" again, in a bordered box, read as a second picker
 * with the same envelope in it. Nor does it explain in sentences: "Tent
 * ($389) is the household's priority and comes out of Entertainment too.
 * Buying this first would leave $355 toward it." was three facts to dig out
 * of a paragraph.
 */
export function EnvelopeBalance({ available, share }: Props) {
  const { formatMoney } = useFormatters()
  if (available === null) return null
  const facts: Fact[] = [{ label: 'Available this month', value: formatMoney(available) }]
  if (share) {
    const { of, owner } = share
    facts.push({
      label: 'Shared with',
      value: (
        <span className="inline-flex flex-wrap items-center justify-end gap-xs">
          <span>
            {of.name} · {formatMoney(of.price)}
          </span>
          <Badge tone="accent">{owner}’s priority</Badge>
        </span>
      ),
    })
    facts.push(
      of.left_after >= 0
        ? { label: 'Left for it after this', value: formatMoney(of.left_after) }
        : { label: 'Short for it after this', value: formatMoney(-of.left_after) }
    )
  }
  return <Facts layout="list" items={facts} />
}
