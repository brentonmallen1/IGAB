import type { ReactNode } from 'react'
import type { SavingsEnvelope, SavingsSaved, SavingsSection, SavingsTarget } from '../../../types'
import { accountTypeLabel } from '../../../constants/accountTypes'
import { BADGE_LABELS, badgeStatus } from '../../budget/targetTooltip'
import { useFormatters } from '../../../hooks/useFormatters'
import { Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { SET_ASIDE } from '../../../utils/savingsModes'

/**
 * The Savings report's three sections. Every figure is served
 * (`services/savings_report.py`): which envelope sits where, the totals and
 * the target verdicts. Nothing here adds a section to another.
 */

interface SectionFrameProps {
  id: string
  title: string
  total: number
  lede: ReactNode
  children: ReactNode
}

function SectionFrame({ id, title, total, lede, children }: SectionFrameProps) {
  const { formatMoney } = useFormatters()
  return (
    <section className="savings-section" aria-labelledby={id}>
      <header className="savings-section__head">
        <h3 id={id} className="savings-section__title">
          {title}
        </h3>
        <span className="savings-section__total tabular">{formatMoney(total)}</span>
      </header>
      <p className="savings-section__lede">{lede}</p>
      {children}
    </section>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="savings-section__empty">{children}</p>
}

/** The Budget page's pill, in its words (`badgeStatus`). */
function statusLabel(target: SavingsTarget): string {
  return BADGE_LABELS[badgeStatus(target.status)]
}

function TargetCell({ target }: { target: SavingsTarget | null }) {
  const { formatMoney, formatDate } = useFormatters()
  if (!target) return <span className="savings-section__muted">No target</span>
  const pct =
    target.progress === null ? null : Math.round(Math.min(1, Math.max(0, target.progress)) * 100)
  return (
    <div className="savings-target">
      <span>
        {pct !== null ? `${pct}% of ` : ''}
        {formatMoney(target.amount)}
        {target.target_date ? ` by ${formatDate(target.target_date)}` : ''} · {statusLabel(target)}
      </span>
      {pct !== null && (
        <div
          className="savings-target__bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-label={`${pct}% of target`}
        >
          <div className="savings-target__fill" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

function EnvelopeTable({
  caption,
  envelopes,
  withTarget,
}: {
  caption: string
  envelopes: SavingsEnvelope[]
  withTarget: boolean
}) {
  const { formatMoney } = useFormatters()
  return (
    <Table
      label={caption}
      head={
        <>
          <TableHeaderCell>Envelope</TableHeaderCell>
          <TableHeaderCell align="end">Available</TableHeaderCell>
          {withTarget ? (
            <TableHeaderCell>Target</TableHeaderCell>
          ) : (
            <TableHeaderCell align="end">Assigned</TableHeaderCell>
          )}
        </>
      }
    >
      {envelopes.map((e) => (
        <TableRow key={e.category_id}>
          <TableCell sub={e.group_name}>{e.category_name}</TableCell>
          <TableCell align="end">{formatMoney(e.current_balance)}</TableCell>
          {withTarget ? (
            <TableCell>
              <TargetCell target={e.target} />
            </TableCell>
          ) : (
            <TableCell align="end">{formatMoney(e.total_inflow)}</TableCell>
          )}
        </TableRow>
      ))}
    </Table>
  )
}

export function SavedSection({ saved }: { saved: SavingsSaved }) {
  const { formatMoney } = useFormatters()
  const empty = saved.envelopes.length === 0 && saved.accounts.length === 0
  return (
    <SectionFrame
      id="savings-saved"
      title={SET_ASIDE}
      total={saved.total}
      lede={
        <>
          Savings and Emergency fund envelopes that count while money is in the budget, plus
          off-budget accounts that count as savings. Moving money from one to the other doesn&apos;t
          change this total.
        </>
      }
    >
      {empty ? (
        <Empty>
          Nothing set aside here yet. Set a Savings envelope to count{' '}
          <strong>while it’s in the budget</strong>, tag an envelope <strong>Emergency fund</strong>
          , or mark an off-budget account <strong>Counts as savings</strong>.
        </Empty>
      ) : (
        <>
          {saved.envelopes.length > 0 && (
            <EnvelopeTable
              caption={`${SET_ASIDE} envelopes`}
              envelopes={saved.envelopes}
              withTarget
            />
          )}
          {saved.accounts.length > 0 && (
            <Table
              label="Off-budget savings accounts"
              head={
                <>
                  <TableHeaderCell>Account</TableHeaderCell>
                  <TableHeaderCell align="end">Balance</TableHeaderCell>
                </>
              }
            >
              {saved.accounts.map((a) => (
                <TableRow key={a.account_id}>
                  <TableCell sub={accountTypeLabel(a.account_type)}>{a.name}</TableCell>
                  <TableCell align="end">{formatMoney(a.current_balance)}</TableCell>
                </TableRow>
              ))}
            </Table>
          )}
          <p className="savings-section__split tabular">
            Envelopes {formatMoney(saved.envelopes_total)} · Accounts{' '}
            {formatMoney(saved.accounts_total)}
          </p>
        </>
      )}
    </SectionFrame>
  )
}

export function OnTheWaySection({ section }: { section: SavingsSection }) {
  return (
    <SectionFrame
      id="savings-on-the-way"
      title="On the way to savings"
      total={section.total}
      lede={
        <>
          What Savings envelopes that count when money leaves the budget still hold. It counts as
          saved when it leaves, so it isn&apos;t added to {SET_ASIDE}.
        </>
      }
    >
      {section.envelopes.length === 0 ? (
        <Empty>No Savings envelopes that count when money leaves the budget.</Empty>
      ) : (
        <EnvelopeTable
          caption="Envelopes on the way to savings"
          envelopes={section.envelopes}
          withTarget={false}
        />
      )}
    </SectionFrame>
  )
}

export function SinkingFundsSection({ section }: { section: SavingsSection }) {
  return (
    <SectionFrame
      id="savings-sinking-funds"
      title="Sinking funds"
      total={section.total}
      lede={
        <>
          Envelopes tagged Long-term expense: money spoken for by a planned bill. Never added to{' '}
          {SET_ASIDE}.
        </>
      }
    >
      {section.envelopes.length === 0 ? (
        <Empty>
          No sinking funds. Tag an envelope <strong>Long-term expense</strong>, ideally with a
          target, and it shows here.
        </Empty>
      ) : (
        <EnvelopeTable caption="Sinking funds" envelopes={section.envelopes} withTarget />
      )}
    </SectionFrame>
  )
}
