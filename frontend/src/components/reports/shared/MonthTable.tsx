import type { ReactNode } from 'react'
import { useFormatters } from '../../../hooks/useFormatters'
import type { DrillDownContext } from '../../../stores/reportStore'
import { monthWithin } from '../../../utils/dateWindow'
import { Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { DrillFigure } from './DrillFigure'

type DateRange = { startDate: string; endDate: string }

export interface MonthTableRow {
  key: string
  name: string
  sub?: ReactNode
  /** One figure per column of `months`. */
  monthly: readonly number[]
  total: number
  /** The transactions behind one of the row's figures. Left out where the
   *  rows cannot be asked for (income with no payee). */
  drill?: (label: string, range: DateRange) => DrillDownContext
}

interface Props {
  label: string
  /** What a row is: "Category", "Source". */
  heading: string
  months: readonly string[]
  monthLabel: (month: string) => string
  /** The days the figures cover. A month's column covers its part of them. */
  range: DateRange
  rows: readonly MonthTableRow[]
  /** Every row added up, as served. */
  all: Omit<MonthTableRow, 'key' | 'name'>
}

/** Amounts by name and month, with a total each way: Spending Trends and
 *  Income by Source. Every figure opens the transactions behind it. */
export function MonthTable({ label, heading, months, monthLabel, range, rows, all }: Props) {
  const { formatMoney } = useFormatters()

  function figure(row: Omit<MonthTableRow, 'key'>, amount: number, month?: string) {
    if (!row.drill) return formatMoney(amount)
    const when = month === undefined ? null : monthLabel(month)
    return (
      <DrillFigure
        amount={amount}
        of={`${row.name}, ${when ?? 'total'}`}
        drill={row.drill(
          when === null ? row.name : `${row.name} · ${when}`,
          month === undefined ? range : monthWithin(month, range)
        )}
      />
    )
  }

  const whole = { ...all, name: 'All' }
  return (
    <Table
      label={label}
      head={
        <>
          <TableHeaderCell>{heading}</TableHeaderCell>
          {months.map((m) => (
            <TableHeaderCell key={m} align="end">
              {monthLabel(m)}
            </TableHeaderCell>
          ))}
          <TableHeaderCell align="end">Total</TableHeaderCell>
        </>
      }
    >
      {rows.map((row) => (
        <TableRow key={row.key}>
          <TableCell nowrap sub={row.sub}>
            {row.name}
          </TableCell>
          {months.map((m, i) => (
            <TableCell key={m} align="end">
              {row.monthly[i] ? figure(row, row.monthly[i], m) : '—'}
            </TableCell>
          ))}
          <TableCell align="end" className="font-semibold">
            {figure(row, row.total)}
          </TableCell>
        </TableRow>
      ))}
      <TableRow total>
        <TableCell>All</TableCell>
        {months.map((m, i) => (
          <TableCell key={m} align="end">
            {figure(whole, all.monthly[i], m)}
          </TableCell>
        ))}
        <TableCell align="end">{figure(whole, all.total)}</TableCell>
      </TableRow>
    </Table>
  )
}
