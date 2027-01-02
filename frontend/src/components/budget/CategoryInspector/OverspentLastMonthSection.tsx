import { useCategoryHistoryReport } from '../../../api/reports'
import { useFormatters } from '../../../hooks/useFormatters'
import { addMonths, currentMonthStart } from '../../../utils/dates'
import { figureClass } from '../../../utils/figureTone'
import { Badge } from '../../ui'
import { HISTORY_MONTHS, overspentMonths } from './overspentMonths'

interface Props {
  categoryId: string
  budgetId: string
  /** The month on screen; the overspending is the month before's. */
  month: string
  /** Served (`overspent_last_month`), a positive amount. */
  amount: number
}

/** What this envelope was overspent by when last month ended, and how often
 *  that happens. The line under Available says the amount; this is its detail,
 *  and on a phone it is the only place that says it. */
export function OverspentLastMonthSection({ categoryId, budgetId, month, amount }: Props) {
  const { formatMoney, formatMonth } = useFormatters()
  const { data } = useCategoryHistoryReport(budgetId, categoryId, HISTORY_MONTHS)
  // The history is the months before today. Beside another month's figure it
  // would count months that month had not reached.
  const often = month === currentMonthStart() && data ? overspentMonths(data.months) : null
  return (
    <div className="inspector-section">
      <div className="inspector-section__title">
        Overspent in {formatMonth(addMonths(month, -1))}
      </div>
      <div className="inspector-overspent">
        <span className={`inspector-overspent__amount ${figureClass('balance', 'negative')}`}>
          {formatMoney(-amount)}
        </span>
        {often && often.overspent > 1 && (
          <Badge tone="warning">
            {often.overspent} of last {often.of} months
          </Badge>
        )}
      </div>
      <p className="inspector-overspent__from">Taken from {formatMonth(month)} Ready to Assign</p>
    </div>
  )
}
