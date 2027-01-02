import { useState } from 'react'
import { useFormatters } from '../../../hooks/useFormatters'
import { useReportStore } from '../../../stores/reportStore'
import type { DispensableReport } from '../../../types'
import {
  Button,
  Meter,
  SegmentedControl,
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
} from '../../ui'
import { ShowMore } from './PurchasesTab'
import {
  changeCell,
  LIST_FIRST,
  LIST_MORE,
  NO_PAYEE,
  payeeRows,
  shareOf,
  toneClass,
  type PayeeOrder,
} from './dispensableView'

const ORDERS = [
  { value: 'spent' as const, label: 'Most spent' },
  { value: 'often' as const, label: 'Most often' },
]

/** Where the money went: every payee, its usual purchase and its share. */
export function PayeesTab({ data, tag }: { data: DispensableReport; tag: string }) {
  const { formatMoney, formatMoneyOrDash } = useFormatters()
  const setDrillDown = useReportStore((s) => s.setDrillDown)
  const [order, setOrder] = useState<PayeeOrder>('spent')
  const [shown, setShown] = useState(LIST_FIRST)
  const rows = payeeRows(data.payees, order)

  if (rows.length === 0)
    return <p className="m-0 text-sm text-fg-muted">Nothing spent in this range.</p>

  return (
    <div className="flex flex-col gap-md">
      <SegmentedControl
        className="ms-auto"
        label="Order"
        value={order}
        onValueChange={setOrder}
        options={ORDERS}
      />
      <Table
        label="Payees"
        head={
          <>
            <TableHeaderCell>Payee</TableHeaderCell>
            <TableHeaderCell align="end">Purchases</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Average
            </TableHeaderCell>
            <TableHeaderCell align="end">Spent</TableHeaderCell>
            <TableHeaderCell className="w-1/4 phone:hidden">Share</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Vs before
            </TableHeaderCell>
          </>
        }
      >
        {rows.slice(0, shown).map((p) => {
          const { payee_id: id } = p
          const name = p.name ?? NO_PAYEE
          const share = shareOf(p.total, data.current.total)
          const percent = `${Math.round(share * 100)}%`
          const change = changeCell(p.total, p.previous_total)
          return (
            <TableRow key={id ?? 'none'}>
              <TableCell>
                {id === null ? (
                  <span className="text-fg-muted">{name}</span>
                ) : (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() =>
                      setDrillDown({
                        kind: 'payee',
                        label: `${name} · ${tag}`,
                        scope: 'leaf',
                        payeeIds: [id],
                        dispensable: true,
                        startDate: data.start_date,
                        endDate: data.end_date,
                      })
                    }
                  >
                    {name}
                  </Button>
                )}
              </TableCell>
              <TableCell align="end">{p.purchases}</TableCell>
              <TableCell align="end" className="phone:hidden">
                {formatMoneyOrDash(p.average_purchase)}
              </TableCell>
              <TableCell align="end">{formatMoney(p.total)}</TableCell>
              <TableCell className="phone:hidden">
                <span className="flex items-center gap-sm">
                  <Meter
                    className="min-w-xl flex-1"
                    value={share}
                    label={`${name}, share of spending`}
                    valueText={percent}
                  />
                  <span className="min-w-xl text-end text-fg-secondary tabular-nums">
                    {percent}
                  </span>
                </span>
              </TableCell>
              <TableCell align="end" className={`phone:hidden ${toneClass(change.tone)}`}>
                {change.text}
              </TableCell>
            </TableRow>
          )
        })}
      </Table>
      <ShowMore total={rows.length} shown={shown} onMore={() => setShown((n) => n + LIST_MORE)} />
    </div>
  )
}
