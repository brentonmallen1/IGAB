import { ChevronRight } from 'lucide-react'
import { signedMoney } from '../../../utils/money'
import { useFormatters } from '../../../hooks/useFormatters'
import { availableTone, figureClass, signTone } from '../../../utils/figureTone'
import type { BalanceTotals } from '../budgetTotals'

interface Props {
  totals: BalanceTotals
  /** The panels word the same figures for their own context ("Assigned This
   *  Month" / "Assigned in March"); the figures and their colours are one. */
  labels: { leftOver: string; assigned: string; activity: string }
  /** Makes the activity row a button that opens the transactions behind the
   *  figure. Given for one envelope; a sum over several has no single list. */
  onOpenActivity?: () => void
}

/**
 * Left over + assigned + activity = available, for a set of envelopes.
 *
 * The inspector drew this block twice — the Available Balance panel and the
 * month summary — with the same four rows and their own colouring, which
 * painted Assigned green (the grid's Assigned column is plain) and left
 * positive Activity plain (the grid paints it). Both now colour as the grid
 * does, through figureTone.
 */
export function BalanceBreakdownRows({ totals, labels, onOpenActivity }: Props) {
  const { formatMoney } = useFormatters()
  const activityFigure = (
    <span className={`tabular ${figureClass('flow', signTone(totals.activity))}`}>
      {formatMoney(totals.activity)}
    </span>
  )
  return (
    <>
      <div className="inspector-breakdown__row">
        <span>{labels.leftOver}</span>
        <span className="tabular">{formatMoney(totals.carriedOver)}</span>
      </div>
      <div className="inspector-breakdown__row">
        <span>{labels.assigned}</span>
        <span className="tabular">{signedMoney(totals.assigned, formatMoney)}</span>
      </div>
      {onOpenActivity ? (
        // The figure is the way into what made it. On a phone this is the
        // reachable way: the grid's own Activity figure is a small target,
        // and Dense rows do not draw it at all.
        <button
          type="button"
          className="inspector-breakdown__row inspector-breakdown__row--link"
          data-raw-control="row"
          onClick={onOpenActivity}
          aria-label={`${labels.activity}: view transactions`}
        >
          <span>{labels.activity}</span>
          <span className="inspector-breakdown__link-figure">
            {activityFigure}
            <ChevronRight size={14} aria-hidden />
          </span>
        </button>
      ) : (
        <div className="inspector-breakdown__row">
          <span>{labels.activity}</span>
          {activityFigure}
        </div>
      )}
      <div className="inspector-breakdown__total">
        <span>Available</span>
        <span className={`tabular ${figureClass('balance', availableTone(totals))}`}>
          {formatMoney(totals.available)}
        </span>
      </div>
    </>
  )
}
