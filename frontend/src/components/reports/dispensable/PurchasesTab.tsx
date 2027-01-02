import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useFormatters } from '../../../hooks/useFormatters'
import type { DispensableReport } from '../../../types'
import { transactionHref } from '../../../utils/transactionHref'
import {
  Button,
  SearchInput,
  SegmentedControl,
  Select,
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
} from '../../ui'
import {
  LIST_FIRST,
  LIST_MORE,
  NO_PAYEE,
  purchaseCategories,
  purchaseRows,
  type PurchaseOrder,
} from './dispensableView'

const ORDERS = [
  { value: 'largest' as const, label: 'Largest' },
  { value: 'newest' as const, label: 'Newest' },
]

/** Every purchase in the range, each opening its transaction. Largest first,
 *  the running share says how few of them make up most of the total. */
export function PurchasesTab({ data }: { data: DispensableReport }) {
  const { formatMoney, formatDate } = useFormatters()
  const [search, setSearch] = useState('')
  const [chosenCategory, setCategoryId] = useState('')
  const [order, setOrder] = useState<PurchaseOrder>('largest')
  const [shown, setShown] = useState(LIST_FIRST)
  const categories = purchaseCategories(data)
  // A new period may have nothing in the chosen category. Its option is gone,
  // so the box would read "All categories" over an empty list.
  const categoryId = categories.some((c) => c.category_id === chosenCategory) ? chosenCategory : ''
  const rows = purchaseRows(data.purchases, { search, categoryId, order })
  const ranked = order === 'largest'

  return (
    <div className="flex flex-col gap-md">
      <div className="flex flex-wrap items-center gap-sm">
        <SearchInput
          className="desktop:w-1/3 phone:w-full"
          aria-label="Find a purchase"
          placeholder="Payee, memo or category"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onClear={() => setSearch('')}
        />
        <Select
          className="desktop:w-1/4 phone:flex-1"
          aria-label="Category"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.category_id} value={c.category_id}>
              {c.name}
            </option>
          ))}
        </Select>
        <SegmentedControl
          className="ms-auto"
          label="Order"
          value={order}
          onValueChange={setOrder}
          options={ORDERS}
        />
      </div>
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {data.purchases.length === 0 ? 'No purchases in this range.' : 'No purchase matches.'}
        </p>
      ) : (
        <Table
          label="Purchases"
          head={
            <>
              <TableHeaderCell>Payee</TableHeaderCell>
              <TableHeaderCell className="phone:hidden">Category</TableHeaderCell>
              <TableHeaderCell>Date</TableHeaderCell>
              <TableHeaderCell align="end">Amount</TableHeaderCell>
              {ranked && (
                <TableHeaderCell align="end" className="phone:hidden">
                  Running share
                </TableHeaderCell>
              )}
            </>
          }
        >
          {rows.slice(0, shown).map((p) => (
            <TableRow key={p.transaction_id}>
              <TableCell sub={p.memo}>
                <Button variant="link" asChild>
                  <Link to={transactionHref({ id: p.transaction_id, account_id: p.account_id })}>
                    {p.payee_name ?? NO_PAYEE}
                  </Link>
                </Button>
              </TableCell>
              <TableCell quiet className="phone:hidden">
                {p.category_names.join(', ')}
              </TableCell>
              <TableCell quiet className="whitespace-nowrap">
                {formatDate(p.date)}
              </TableCell>
              <TableCell align="end">{formatMoney(p.amount)}</TableCell>
              {ranked && (
                <TableCell align="end" quiet className="phone:hidden">
                  {Math.round(p.runningShare)}%
                </TableCell>
              )}
            </TableRow>
          ))}
        </Table>
      )}
      <ShowMore total={rows.length} shown={shown} onMore={() => setShown((n) => n + LIST_MORE)} />
    </div>
  )
}

/** The rest of a long list, a stretch at a time. */
export function ShowMore({
  total,
  shown,
  onMore,
}: {
  total: number
  shown: number
  onMore: () => void
}) {
  if (total <= shown) return null
  return (
    <div className="flex justify-center">
      <Button onClick={onMore}>Show {Math.min(total - shown, LIST_MORE)} more</Button>
    </div>
  )
}
