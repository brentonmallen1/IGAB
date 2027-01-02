import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useReportStore } from '../../../stores/reportStore'
import type { DispensableReport } from '../../../types'
import { reportMonthLabel } from '../../../utils/reportMonths'
import { Button, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { AssignedSpentChart } from '../shared/AssignedSpentChart'
import { periods, type Period } from './dispensableView'

/** The range month by month (by year when it is long), as a chart and as a
 *  table of the same figures, which adds up to the ones at the top of the
 *  page. */
export function OverviewTab({ data, tag }: { data: DispensableReport; tag: string }) {
  const { formatMoney, formatMonthShort } = useFormatters()
  const chartHeight = useChartHeight(240)
  const setDrillDown = useReportStore((s) => s.setDrillDown)

  const rows = periods(data)
  const byYear = rows[0]?.kind === 'year'
  const label = (p: Period) =>
    p.kind === 'month'
      ? reportMonthLabel(p.key, p.partial, formatMonthShort)
      : `${p.key}${p.partial ? ' so far' : ''}`
  const title = byYear ? 'Year by year' : 'Month by month'

  return (
    <div className="flex flex-col gap-md">
      <h3 className="m-0 text-base font-semibold text-fg">{title}</h3>
      {rows.length > 1 && (
        <AssignedSpentChart
          rows={rows.map((p) => ({
            key: p.key,
            label: label(p),
            partial: p.partial,
            assigned: p.assigned,
            spent: p.total,
            over: p.over,
            available: p.left,
          }))}
          height={chartHeight}
          tickFormatter={byYear ? undefined : formatMonthShort}
        />
      )}
      <Table
        label={title}
        head={
          <>
            <TableHeaderCell>{byYear ? 'Year' : 'Month'}</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Assigned
            </TableHeaderCell>
            <TableHeaderCell align="end">Spent</TableHeaderCell>
            <TableHeaderCell align="end">Available</TableHeaderCell>
            <TableHeaderCell align="end">Over by</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Purchases
            </TableHeaderCell>
          </>
        }
      >
        {[...rows].reverse().map((p) => (
          <TableRow key={p.key}>
            <TableCell className="whitespace-nowrap">
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  setDrillDown({
                    kind: 'month',
                    label: `${label(p)} · ${tag}`,
                    scope: 'leaf',
                    dispensable: true,
                    startDate: p.start,
                    endDate: p.end,
                  })
                }
              >
                {label(p)}
              </Button>
              {p.estimated && <span className="ms-xs text-xs text-fg-muted">estimated</span>}
            </TableCell>
            <TableCell align="end" className="phone:hidden">
              {formatMoney(p.assigned)}
            </TableCell>
            <TableCell align="end">{formatMoney(p.total)}</TableCell>
            <TableCell align="end">{formatMoney(p.left)}</TableCell>
            <OverCell over={p.over} money={formatMoney} />
            <TableCell align="end" className="phone:hidden">
              {p.purchases}
            </TableCell>
          </TableRow>
        ))}
        {rows.length > 1 && (
          <TableRow className="font-semibold">
            <TableCell>Total</TableCell>
            <TableCell align="end" className="phone:hidden">
              {formatMoney(data.assigned)}
            </TableCell>
            <TableCell align="end">{formatMoney(data.current.total)}</TableCell>
            <TableCell align="end">{formatMoney(data.left)}</TableCell>
            <OverCell over={data.over} money={formatMoney} />
            <TableCell align="end" className="phone:hidden">
              {data.current.purchases}
            </TableCell>
          </TableRow>
        )}
      </Table>
    </div>
  )
}

/** What the envelopes went short by, in red; a dash when they did not. */
export function OverCell({ over, money }: { over: number; money: (n: number) => string }) {
  return (
    <TableCell align="end" className={over > 0 ? 'text-negative' : 'text-fg-muted'}>
      {over > 0 ? money(over) : '—'}
    </TableCell>
  )
}
