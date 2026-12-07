import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import type { Wish } from '../../api/wishlist'
import { wishHref } from '../../utils/wishLink'
import { WishPicture } from './WishPicture'
import { Table, TableCell, TableGroupRow, TableHeaderCell, TableRow } from '../ui'
import { AtYourMark } from './AtYourMark'
import { cadenceText, coolingShort, eachLine, groupMeta, trendText } from './wishCopy'
import type { WishGroup } from './wishlistView'

interface Props {
  groups: WishGroup[]
  ownerName: (ownerId: string | null) => string
  money: (amount: number) => string
}

/** The item's name with its thumbnail, a link that opens it. Shared by the
 *  wanted table and the History tables, so every row opens its item alike. */
export function WishNameCell({ wish, vendorBelow = false }: { wish: Wish; vendorBelow?: boolean }) {
  return (
    <TableCell>
      <Link
        to={wishHref(wish.id)}
        replace
        className="relative flex min-w-0 items-center gap-sm font-semibold text-fg no-underline hover:underline"
      >
        <WishPicture wish={wish} size="thumb" />
        {/* One line: a name broken over three lines in a narrow column made
            the table hard to read across; a table wider than its room
            scrolls sideways instead. */}
        <span className="flex min-w-0 flex-col whitespace-nowrap">
          <span>
            {wish.name}
            {wish.is_priority && wish.status === 'wanted' && (
              <span className="sr-only"> (priority)</span>
            )}
          </span>
          {vendorBelow && wish.vendor && (
            <span className="text-xs font-normal text-fg-muted">{wish.vendor}</span>
          )}
        </span>
      </Link>
    </TableCell>
  )
}

const COLUMNS = 8

/** The wanted items as rows, to compare across: one table, each group under
 *  a heading row, so the columns line up all the way down. A priority's row
 *  wears the accent edge. */
export function WishTable({ groups, ownerName, money }: Props) {
  return (
    <Table
      label="Wanted"
      head={
        <>
          <TableHeaderCell>Item</TableHeaderCell>
          <TableHeaderCell>Vendor</TableHeaderCell>
          <TableHeaderCell>Whose</TableHeaderCell>
          <TableHeaderCell align="end">Price</TableHeaderCell>
          <TableHeaderCell>Waiting because</TableHeaderCell>
          <TableHeaderCell>Comes out of</TableHeaderCell>
          <TableHeaderCell>Cool-off</TableHeaderCell>
          <TableHeaderCell>Price check</TableHeaderCell>
        </>
      }
    >
      {groups.map((group) => (
        <Fragment key={group.key}>
          {group.name !== '' && (
            <TableGroupRow colSpan={COLUMNS}>
              {group.name}{' '}
              <span className="ms-xs font-normal text-fg-muted">
                {groupMeta(group.items.length, group.total, money)}
              </span>
            </TableGroupRow>
          )}
          {group.items.map((wish) => (
            <WishRow key={wish.id} wish={wish} ownerName={ownerName} money={money} />
          ))}
        </Fragment>
      ))}
    </Table>
  )
}

function WishRow({ wish, ownerName, money }: Omit<Props, 'groups'> & { wish: Wish }) {
  const trend = trendText(wish, money)
  const each = eachLine(wish, money)
  return (
    <TableRow marked={wish.is_priority}>
      <WishNameCell wish={wish} />
      <TableCell quiet className="whitespace-nowrap">
        {wish.vendor ?? '—'}
      </TableCell>
      <TableCell quiet className="whitespace-nowrap">
        {ownerName(wish.owner_user_id)}
      </TableCell>
      <TableCell align="end" className="whitespace-nowrap">
        {money(wish.total_now)}
        {each && <span className="block text-xs text-fg-secondary tabular-nums">{each}</span>}
        {trend && <span className="block text-xs text-fg-muted">{trend}</span>}
        {/* Under the price, like the trend: inline it crowds the amount. */}
        <AtYourMark wish={wish} money={money} className="mt-2xs flex w-fit ms-auto" />
      </TableCell>
      <TableCell quiet clip>
        {wish.wait_reason ?? ''}
      </TableCell>
      <TableCell quiet className="whitespace-nowrap">
        {wish.envelope?.name ?? '—'}
      </TableCell>
      <TableCell quiet className="whitespace-nowrap">
        {coolingShort(wish.cooling)}
      </TableCell>
      <TableCell quiet className="whitespace-nowrap">
        {cadenceText(wish.check_cadence)}
      </TableCell>
    </TableRow>
  )
}
