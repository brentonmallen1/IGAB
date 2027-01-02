import { useFormatters } from '../../../hooks/useFormatters'
import { useReportStore } from '../../../stores/reportStore'
import type { DispensableReport } from '../../../types'
import { Button, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { OverCell } from './OverviewTab'
import { changeCell, toneClass } from './dispensableView'

/** Each tagged envelope: what it was given, what went, what it holds now and
 *  how far past that it went. */
export function CategoriesTab({ data, tag }: { data: DispensableReport; tag: string }) {
  const { formatMoney, formatMoneyOrDash } = useFormatters()
  const setDrillDown = useReportStore((s) => s.setDrillDown)
  const whole = changeCell(data.current.total, data.previous?.total ?? null)

  return (
    <Table
      label="Categories"
      head={
        <>
          <TableHeaderCell>Category</TableHeaderCell>
          <TableHeaderCell align="end" className="phone:hidden">
            Assigned
          </TableHeaderCell>
          <TableHeaderCell align="end">Spent</TableHeaderCell>
          <TableHeaderCell align="end">Available</TableHeaderCell>
          <TableHeaderCell align="end">Over by</TableHeaderCell>
          <TableHeaderCell align="end" className="phone:hidden">
            Purchases
          </TableHeaderCell>
          <TableHeaderCell align="end" className="phone:hidden">
            Vs before
          </TableHeaderCell>
        </>
      }
    >
      {data.categories.map((c) => {
        const change = changeCell(c.total, c.previous_total)
        return (
          <TableRow key={c.category_id}>
            <TableCell>
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  setDrillDown({
                    kind: 'category',
                    label: `${c.name} · ${tag}`,
                    scope: 'leaf',
                    categoryIds: [c.category_id],
                    dispensable: true,
                    startDate: data.start_date,
                    endDate: data.end_date,
                  })
                }
              >
                {c.name}
              </Button>
              <span className="block text-xs text-fg-muted">{c.group_name}</span>
            </TableCell>
            <TableCell align="end" className="phone:hidden">
              {formatMoney(c.assigned)}
            </TableCell>
            <TableCell align="end">{formatMoney(c.total)}</TableCell>
            <TableCell align="end">{formatMoneyOrDash(c.left)}</TableCell>
            <OverCell over={c.over} money={formatMoney} />
            <TableCell align="end" className="phone:hidden">
              {c.purchases}
            </TableCell>
            <TableCell align="end" className={`phone:hidden ${toneClass(change.tone)}`}>
              {change.text}
            </TableCell>
          </TableRow>
        )
      })}
      <TableRow className="font-semibold">
        <TableCell>Total</TableCell>
        <TableCell align="end" className="phone:hidden">
          {formatMoney(data.assigned)}
        </TableCell>
        <TableCell align="end">{formatMoney(data.current.total)}</TableCell>
        <TableCell align="end">{formatMoney(data.left)}</TableCell>
        <OverCell over={data.over} money={formatMoney} />
        <TableCell align="end" className="phone:hidden">
          {/* Not the column's sum: a split across two categories is one
              purchase here and one in each of theirs. */}
          {data.current.purchases}
        </TableCell>
        <TableCell align="end" className={`phone:hidden ${toneClass(whole.tone)}`}>
          {whole.text}
        </TableCell>
      </TableRow>
    </Table>
  )
}
