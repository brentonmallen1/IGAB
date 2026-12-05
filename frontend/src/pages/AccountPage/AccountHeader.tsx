import type { ReactNode } from 'react'
import { PageHeader } from '../../components/ui'
import {
  BalanceEquation,
  BalanceHeadline,
  DETAIL_ID,
  FoldToggle,
  type AccountBalancesProps,
} from './AccountBalances'

export interface AccountHeaderProps extends AccountBalancesProps {
  name: string
  collapsed: boolean
  onToggle: () => void
  /** The status pills; shown open, folded away. */
  pills: ReactNode
  /** The page's buttons. */
  actions: ReactNode
  /** Lines under the equation (pending, bank drift); shown open. */
  details?: ReactNode
}

/**
 * The register's header on a desktop: the shared PageHeader, with the
 * account's figures in it.
 *
 * Two rules it exists to hold:
 *
 *  1. The working balance is stated ONCE. Which spelling you get is the fold —
 *     folded it is the headline beside the name, open it is the `=` term of
 *     the equation under the title row. Branches of one conditional, not two
 *     rules that have to be kept in step.
 *
 *  2. The fold control does not move. It is the last thing on the title row
 *     in BOTH states: after the balance folded, after the pills open. It used
 *     to lead the figures, which put it on row one folded and row two open —
 *     a control that changes rows when you use it reads as a glitch.
 *
 * This used to be its own band wrapped around a PageHeader, with the name at
 * display size and the balance row beside it. At half width that row could
 * neither wrap nor shrink: the chevron dropped under the name and the buttons
 * were pushed into the figures. In PageHeader the actions take their own row
 * below 640px of header, and the title row wraps.
 */
export function AccountHeader({
  name,
  collapsed,
  onToggle,
  pills,
  actions,
  details,
  balance,
  clearedBalance,
  unclearedBalance,
  formatMoney,
}: AccountHeaderProps) {
  return (
    <PageHeader
      title={name}
      back
      meta={
        <>
          {collapsed ? (
            <BalanceHeadline
              balance={balance}
              clearedBalance={clearedBalance}
              formatMoney={formatMoney}
            />
          ) : (
            pills
          )}
          <FoldToggle collapsed={collapsed} onToggle={onToggle} />
        </>
      }
      actions={actions}
    >
      {/* Mounted in both states so `aria-controls` always resolves — hidden
          by class, never unmounted. */}
      <BalanceEquation
        id={DETAIL_ID}
        hidden={collapsed}
        balance={balance}
        clearedBalance={clearedBalance}
        unclearedBalance={unclearedBalance}
        formatMoney={formatMoney}
      />
      {!collapsed && details}
    </PageHeader>
  )
}
