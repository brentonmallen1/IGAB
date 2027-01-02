import { useCategoryHistoryReport } from '../../../api/reports'
import { alarmOnly, figureClass, signTone } from '../../../utils/figureTone'
import { useFormatters } from '../../../hooks/useFormatters'
import { HISTORY_MONTHS } from './overspentMonths'

interface Props {
  categoryId: string
  budgetId: string
}

/** The last six months of this envelope, as the Category History report
 *  serves them — the same endpoint, so the two cannot disagree. */
export function HistorySection({ categoryId, budgetId }: Props) {
  const { formatMoney, formatMoneyOrDash, formatMonth } = useFormatters()
  const { data } = useCategoryHistoryReport(budgetId, categoryId, HISTORY_MONTHS)
  if (!data || data.months.length === 0) return null
  return (
    <div className="inspector-section">
      <div className="inspector-section__title">Recent history</div>
      <table className="inspector-history">
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">Assigned</th>
            <th scope="col">Spent</th>
            <th scope="col">Left</th>
          </tr>
        </thead>
        <tbody>
          {[...data.months].reverse().map((m) => (
            <tr key={m.month}>
              <td>{formatMonth(m.month)}</td>
              <td>{formatMoney(m.assigned)}</td>
              <td>{formatMoney(Math.abs(Math.min(m.activity, 0)))}</td>
              {/* Null for an income category, which holds no money — an em
                  dash rather than a lifetime carryover dressed as a balance. */}
              <td className={figureClass('balance', alarmOnly(signTone(m.available ?? 0)))}>
                {formatMoneyOrDash(m.available)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
