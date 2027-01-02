import { useFormatters } from '../../hooks/useFormatters'
import { drillDownFooter, type WiderSet } from './drillDownTotals'
import { Button, Table, TableCell, TableHeaderCell, TableRow } from '../ui'

export interface DrillDownRow {
  id: string
  name: string
  subName?: string
  /** Signed, in the direction `amountLabel` names: positive means "spent"
   *  under a Spent column, negative the other way.
   *
   *  This used to render through `Math.abs`, so every caller negated its
   *  figure on the way in for a sign the table then discarded — and a month
   *  whose refunds beat its spending drew "we spent $40" for "we got $40
   *  back". */
  amount: number
  /** Null where the row has no percentage to state; the cell then reads
   *  `pctAbsent`. */
  pct?: number | null
  /** What this row's % cell says when `pct` is null, where it differs from
   *  the table's `pctAbsent`. */
  pctAbsent?: string
  extra?: string
}

interface Props {
  rows: DrillDownRow[]
  /** The set `rows` was sliced from, when the rows are only part of it.
   *
   *  Drawn beside the total, never as it — see `drillDownTotals.ts` for what
   *  went wrong when a wider figure was passed as the rows' own total. */
  wider?: WiderSet
  /** True when the rows' `pct` is each row's share of `wider.total`.
   *
   *  Only then does the wider row state the shown rows' share in that column.
   *  The column also carries Budget vs Actual's variance % and Volatility's
   *  coefficient of variation, and under "Overspent only" a positive 23.4%
   *  share sat beneath rows reading -25.0% and -40.0% — an aggregate variance
   *  nobody computed. Off unless declared, so a new caller cannot land there. */
  pctIsShare?: boolean
  /** What the % column says for a row whose `pct` is null — what an absent
   *  percentage means in this column, which only the caller knows. A variance
   *  against no plan is "no plan": Budget vs Actual printed "0.0%" there,
   *  which is also what a category that spent its plan to the cent prints.
   *  Unsaid, an absent figure reads "—". */
  pctAbsent?: string
  onRowClick?: (row: DrillDownRow) => void
  amountLabel?: string
  /** The % and extra columns' headers. They were always "%" and "Extra",
   *  which named nothing: Volatility's two columns are a swing and a σ, and
   *  a reader had to guess which was which. */
  pctLabel?: string
  extraLabel?: string
}

export function DrillDownTable({
  rows,
  wider,
  pctIsShare = false,
  pctAbsent = '—',
  onRowClick,
  amountLabel = 'Amount',
  pctLabel = '%',
  extraLabel = 'Extra',
}: Props) {
  const { formatMoney } = useFormatters()
  if (rows.length === 0) return null

  // Always the sum of the rows above it.
  const footer = drillDownFooter(rows, wider, formatMoney)
  const hasPct = rows.some((r) => r.pct !== undefined)
  const hasExtra = rows.some((r) => r.extra)

  return (
    <Table
      label="Breakdown by name"
      head={
        <>
          <TableHeaderCell>Name</TableHeaderCell>
          <TableHeaderCell align="end">{amountLabel}</TableHeaderCell>
          {hasPct && <TableHeaderCell align="end">{pctLabel}</TableHeaderCell>}
          {hasExtra && <TableHeaderCell align="end">{extraLabel}</TableHeaderCell>}
        </>
      }
    >
      {rows.map((row) => (
        <TableRow key={row.id}>
          <TableCell sub={row.subName}>
            {onRowClick ? (
              <Button
                variant="link"
                onClick={() => onRowClick(row)}
                aria-label={`Show the transactions behind ${row.name}`}
              >
                {row.name}
              </Button>
            ) : (
              row.name
            )}
          </TableCell>
          <TableCell align="end">{formatMoney(row.amount)}</TableCell>
          {hasPct && (
            <TableCell align="end" quiet>
              {row.pct === undefined
                ? ''
                : row.pct === null
                  ? (row.pctAbsent ?? pctAbsent)
                  : `${row.pct.toFixed(1)}%`}
            </TableCell>
          )}
          {hasExtra && (
            <TableCell align="end" quiet>
              {row.extra ?? ''}
            </TableCell>
          )}
        </TableRow>
      ))}
      <TableRow total>
        <TableCell>{footer.totalLabel}</TableCell>
        <TableCell align="end">{formatMoney(footer.shown)}</TableCell>
        {hasPct && <TableCell />}
        {hasExtra && <TableCell />}
      </TableRow>
      {/* The wider set the rows were taken from: context under the total, quiet
          so it cannot be misread as the figure the column adds up to. */}
      {footer.wider !== null && (
        <TableRow>
          <TableCell quiet>{footer.widerLabel}</TableCell>
          <TableCell align="end" quiet>
            {formatMoney(footer.wider)}
          </TableCell>
          {hasPct && (
            <TableCell align="end" quiet>
              {!pctIsShare || footer.share === null ? '' : `${footer.share.toFixed(1)}%`}
            </TableCell>
          )}
          {hasExtra && <TableCell />}
        </TableRow>
      )}
    </Table>
  )
}
