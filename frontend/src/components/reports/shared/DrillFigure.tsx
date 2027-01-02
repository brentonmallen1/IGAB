import { useFormatters } from '../../../hooks/useFormatters'
import { useReportStore, type DrillDownContext } from '../../../stores/reportStore'
import { Button } from '../../ui'

/** An amount that opens the transactions it adds up. Its name says whose
 *  figure it is: read out alone, "$1,530.00" is not one. */
export function DrillFigure({
  amount,
  of,
  drill,
}: {
  amount: number
  /** What the figure is, for a screen reader: "Groceries, Aug 26". */
  of: string
  drill: DrillDownContext
}) {
  const { formatMoney } = useFormatters()
  const setDrillDown = useReportStore((s) => s.setDrillDown)
  const money = formatMoney(amount)
  return (
    <Button
      variant="figure"
      aria-label={`${of}: ${money}. Show the rows`}
      onClick={() => setDrillDown(drill)}
    >
      {money}
    </Button>
  )
}
