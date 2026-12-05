import { ChevronDown, ChevronRight, CheckCircle, CircleDot } from 'lucide-react'
import type { ReactNode } from 'react'
import { IconButton } from '../../components/ui'
import { amountTone } from '../../utils/figureTone'

/**
 * The account header's figures, in the pieces AccountHeader places.
 *
 * Presentational and prop-driven on purpose — `formatMoney` arrives as a
 * prop rather than from `useFormatters`, so these render without a format
 * context, a store or a router. The page around them is a dozen hooks deep and
 * had no test of any kind, which is how the working balance came to be
 * rendered twice, at the same size, three lines apart, for a month.
 */
export interface AccountBalancesProps {
  balance: number
  clearedBalance: number
  unclearedBalance: number
  formatMoney: (amount: number) => string
}

/** The id `aria-controls` points at. Exported so the test names it once. */
export const DETAIL_ID = 'account-header-detail'

/**
 * Folded, the working balance beside the name — the one figure you navigate
 * by, kept when everything else folds away — with Cleared beside it, smaller,
 * because it is the figure you check against the bank.
 */
export function BalanceHeadline({
  balance,
  clearedBalance,
  formatMoney,
}: Omit<AccountBalancesProps, 'unclearedBalance'>) {
  return (
    <div className="account-page__balance-headline">
      <span className={`account-page__balance-value ${amountTone(balance)}`}>
        {formatMoney(balance)}
      </span>
      <span className="account-page__balance-label">Working balance</span>
      <span
        className={`account-page__balance-value account-page__balance-value--secondary ${amountTone(clearedBalance)}`}
      >
        {formatMoney(clearedBalance)}
      </span>
      <span className="account-page__balance-label">Cleared</span>
    </div>
  )
}

/** Shows or hides the equation. Only the chevron, so it is the same shape in
 *  both states and does not read as jumping. */
export function FoldToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? 'Show account details' : 'Hide account details'
  return (
    <IconButton
      label={label}
      icon={collapsed ? <ChevronRight /> : <ChevronDown />}
      size="sm"
      onClick={onToggle}
      aria-expanded={!collapsed}
      aria-controls={DETAIL_ID}
    />
  )
}

/**
 * Cleared + Uncleared = Working: the account's three figures, once.
 *
 * The desktop header draws it under the fold; the phone's Tools sheet draws
 * it at the top. One component, so the two cannot label or colour a figure
 * differently.
 */
export function BalanceEquation({
  balance,
  clearedBalance,
  unclearedBalance,
  formatMoney,
  id,
  hidden = false,
}: AccountBalancesProps & {
  id?: string
  /** Kept mounted but not drawn — the desktop fold's `aria-controls` target. */
  hidden?: boolean
}) {
  /* One figure, one spelling. This markup was written out four times. */
  const figure = (value: number, label: ReactNode, colour?: string, working?: boolean) => (
    <div
      className={`account-page__balance-item${working ? ' account-page__balance-item--working' : ''}`}
    >
      <span className={`account-page__balance-value ${colour ?? ''}`}>{formatMoney(value)}</span>
      <span className="account-page__balance-label">{label}</span>
    </div>
  )

  return (
    <div
      id={id}
      className={`account-page__balances ${hidden ? 'account-page__balances--collapsed' : ''}`}
    >
      {figure(
        clearedBalance,
        <>
          <CheckCircle size={10} />
          Cleared
        </>,
        amountTone(clearedBalance)
      )}
      <span className="account-page__balance-op">+</span>
      {figure(
        unclearedBalance,
        <>
          <CircleDot size={10} />
          Uncleared
        </>
      )}
      <span className="account-page__balance-op">=</span>
      {figure(balance, 'Working balance', amountTone(balance), true)}
    </div>
  )
}
