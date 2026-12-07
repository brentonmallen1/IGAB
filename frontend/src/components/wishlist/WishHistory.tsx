import { ArrowUpRight, Undo2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { transactionHref } from '../../utils/transactionHref'
import { wishHref } from '../../utils/wishLink'
import { WishPicture } from './WishPicture'
import type { Wish, WishlistFigures } from '../../api/wishlist'
import { Surface } from '../common/Surface'
import { IconButton, Table, TableCell, TableHeaderCell, TableRow } from '../ui'
import { FigureTile } from './FigureTile'
import { WishNameCell } from './WishTable'
import {
  boughtCountLine,
  boughtFigure,
  coolOffSetting,
  daysToBuyLabel,
  eachLine,
  letGoAfterText,
  letGoCountFigure,
  letGoDuringFigure,
  notSpentFigure,
  waitedText,
} from './wishCopy'

export const WISHLIST_REPORT_HREF = '/reports?tab=wishlist'

interface Props {
  segment: 'bought' | 'let_go'
  /** This segment's items, as shown (filtered, most recent first). */
  items: Wish[]
  /** Whether any item ended this way at all, before the search. */
  anyEver: boolean
  figures: WishlistFigures
  /** "This year · Jan 1 – Dec 6": the window the figures count. */
  windowLabel: string
  coolingDays: number
  ownerName: (ownerId: string | null) => string
  money: (amount: number) => string
  formatDate: (iso: string) => string
  onPutBack: (wish: Wish) => void
  /** The item being put back right now. */
  puttingBack: string | null
  /** A phone: one compact row per item rather than a table read across. */
  compact?: boolean
}

/**
 * The two ways an item ends, as the History board draws them: what the wait
 * did (the served figures), then a table of the items. Let-go items can be
 * put back on the list from here.
 */
export function WishHistory(props: Props) {
  const { segment, figures, windowLabel } = props
  return (
    <div className="flex flex-col gap-md">
      <span className="text-sm text-fg-muted">{windowLabel}</span>
      {segment === 'bought' ? (
        <BoughtFigures figures={figures} coolingDays={props.coolingDays} />
      ) : (
        <LetGoFigures figures={figures} money={props.money} />
      )}
      {props.items.length > 0 ? (
        props.compact ? (
          <PhoneHistoryList {...props} />
        ) : segment === 'bought' ? (
          <BoughtTable {...props} />
        ) : (
          <LetGoTable {...props} />
        )
      ) : (
        <Surface className="px-lg py-md">
          <p className="m-0 text-sm text-fg-secondary">{emptyText(segment, props.anyEver)}</p>
        </Surface>
      )}
    </div>
  )
}

function emptyText(segment: Props['segment'], anyEver: boolean): string {
  if (anyEver) return 'Nothing here matches the search.'
  return segment === 'bought'
    ? 'Nothing bought from the list yet. When you buy something you waited for, mark it bought and it is counted here.'
    : 'Nothing let go yet. Letting go of something you no longer want counts what you did not spend.'
}

function BoughtFigures({
  figures,
  coolingDays,
}: {
  figures: WishlistFigures
  coolingDays: number
}) {
  const bought = boughtFigure(figures, { inWindow: false })
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-sm @md:grid-cols-3">
        <FigureTile value={bought.value} label={bought.label} />
        <Surface className="flex flex-col gap-xs px-md py-sm @md:col-span-2">
          <span className="text-xs text-fg-secondary">Days from adding to buying</span>
          {figures.average_days === null ? (
            <span className="text-sm text-fg-secondary">Nothing bought yet</span>
          ) : (
            <div className="flex flex-wrap items-end gap-x-lg gap-y-xs">
              {figures.shortest && (
                <Days
                  value={figures.shortest.days}
                  label={daysToBuyLabel('shortest', figures.shortest.name)}
                />
              )}
              <Days value={figures.average_days} label="average" />
              {figures.longest && (
                <Days
                  value={figures.longest.days}
                  label={daysToBuyLabel('longest', figures.longest.name)}
                />
              )}
              <span className="ms-auto text-xs text-fg-muted">{coolOffSetting(coolingDays)}</span>
            </div>
          )}
        </Surface>
      </div>
    </div>
  )
}

function Days({ value, label }: { value: number; label: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="text-lg font-semibold text-fg tabular-nums">{value}</span>
      <span className="text-xs text-fg-muted">{label}</span>
    </span>
  )
}

function LetGoFigures({ figures, money }: { figures: WishlistFigures; money: Props['money'] }) {
  const notSpent = notSpentFigure(figures, money)
  const count = letGoCountFigure(figures)
  const during = letGoDuringFigure(figures)
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-sm @sm:grid-cols-3">
        <FigureTile value={notSpent.value} label="not spent" />
        <FigureTile value={count.value} label={count.label} />
        <FigureTile value={during.value} label={during.label} />
      </div>
    </div>
  )
}

function BoughtTable({ items, ownerName, money, formatDate }: Props) {
  return (
    <Table
      label="Bought"
      head={
        <>
          <TableHeaderCell>Item</TableHeaderCell>
          <TableHeaderCell>Whose</TableHeaderCell>
          <TableHeaderCell align="end">Paid</TableHeaderCell>
          <TableHeaderCell>Bought</TableHeaderCell>
          <TableHeaderCell>Waited</TableHeaderCell>
        </>
      }
    >
      {items.map((wish) => (
        <TableRow key={wish.id}>
          <WishNameCell wish={wish} vendorBelow />
          <TableCell quiet className="whitespace-nowrap">
            {ownerName(wish.owner_user_id)}
          </TableCell>
          <TableCell align="end" className="whitespace-nowrap">
            {wish.paid === null ? (
              <span className="text-fg-muted">Not said</span>
            ) : (
              money(wish.paid)
            )}
            {boughtCountLine(wish) && (
              <span className="block text-xs text-fg-secondary">{boughtCountLine(wish)}</span>
            )}
            <RegisterLink wish={wish} />
          </TableCell>
          <TableCell quiet className="whitespace-nowrap">
            {wish.bought_on ? formatDate(wish.bought_on) : '—'}
          </TableCell>
          <TableCell quiet className="whitespace-nowrap">
            {waitedText(wish.ending)}
          </TableCell>
        </TableRow>
      ))}
    </Table>
  )
}

function LetGoTable({ items, ownerName, money, formatDate, onPutBack, puttingBack }: Props) {
  return (
    <Table
      label="Let go"
      head={
        <>
          <TableHeaderCell>Item</TableHeaderCell>
          <TableHeaderCell>Whose</TableHeaderCell>
          <TableHeaderCell align="end">Price then</TableHeaderCell>
          <TableHeaderCell>Let go</TableHeaderCell>
          <TableHeaderCell>Why</TableHeaderCell>
          <TableHeaderCell>
            <span className="sr-only">Put back</span>
          </TableHeaderCell>
        </>
      }
    >
      {items.map((wish) => {
        const after = letGoAfterText(wish.ending)
        return (
          <TableRow key={wish.id}>
            <WishNameCell wish={wish} vendorBelow />
            <TableCell quiet className="whitespace-nowrap">
              {ownerName(wish.owner_user_id)}
            </TableCell>
            <TableCell align="end" className="whitespace-nowrap">
              {money(wish.total_now)}
              {wish.quantity > 1 && (
                <span className="block text-xs text-fg-secondary tabular-nums">
                  {eachLine(wish, money)}
                </span>
              )}
            </TableCell>
            <TableCell quiet className="whitespace-nowrap">
              {wish.let_go_on ? formatDate(wish.let_go_on) : '—'}
              {after && <span className="block text-xs text-fg-muted">{after}</span>}
            </TableCell>
            <TableCell quiet>{wish.let_go_reason ?? ''}</TableCell>
            <TableCell align="end">
              <IconButton
                size="sm"
                variant="secondary"
                icon={<Undo2 aria-hidden />}
                label={`Put it back: ${wish.name}`}
                busy={puttingBack === wish.id}
                onClick={() => onPutBack(wish)}
              />
            </TableCell>
          </TableRow>
        )
      })}
    </Table>
  )
}

/** Bought or let-go items on a phone, the wanted list's compact rows: the
 *  name and how it ended, the amount, and Put it back beside a let-go one. */
function PhoneHistoryList({ segment, items, money, formatDate, onPutBack, puttingBack }: Props) {
  return (
    <ul
      aria-label={segment === 'bought' ? 'Bought' : 'Let go'}
      className="m-0 flex list-none flex-col p-0"
    >
      {items.map((wish) => {
        const on = segment === 'bought' ? wish.bought_on : wish.let_go_on
        const how = segment === 'bought' ? waitedText(wish.ending) : letGoAfterText(wish.ending)
        const count = segment === 'bought' ? boughtCountLine(wish) : null
        const amount = segment === 'bought' ? wish.paid : wish.total_now
        return (
          <li key={wish.id} className="flex items-center gap-sm border-b border-edge py-sm">
            <Link
              to={wishHref(wish.id)}
              replace
              className="relative flex min-h-tap min-w-0 flex-1 items-center gap-sm text-fg no-underline"
            >
              <WishPicture wish={wish} size="row" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{wish.name}</span>
                <span className="truncate text-sm text-fg-secondary">
                  {[on ? formatDate(on) : null, count, how].filter(Boolean).join(' · ')}
                </span>
                {segment === 'let_go' && wish.let_go_reason && (
                  <span className="text-sm text-fg-secondary">{wish.let_go_reason}</span>
                )}
              </span>
            </Link>
            <span className="flex shrink-0 flex-col items-end gap-xs">
              <span className="tabular-nums">
                {amount === null ? <span className="text-fg-muted">Not said</span> : money(amount)}
              </span>
              {segment === 'bought' && <RegisterLink wish={wish} />}
              {segment === 'let_go' && (
                <IconButton
                  size="sm"
                  variant="secondary"
                  icon={<Undo2 aria-hidden />}
                  label={`Put it back: ${wish.name}`}
                  busy={puttingBack === wish.id}
                  onClick={() => onPutBack(wish)}
                />
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** "In the register ↗" on a purchase linked to its transaction. */
function RegisterLink({ wish }: { wish: Wish }) {
  if (!wish.transaction) return null
  return (
    <Link
      to={transactionHref(wish.transaction)}
      className="mt-2xs inline-flex items-center gap-2xs text-xs"
    >
      In the register
      <ArrowUpRight aria-hidden className="size-icon" />
    </Link>
  )
}
