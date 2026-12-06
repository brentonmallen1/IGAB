import { useSavingsContributors, type SavingsContributor } from '../../api/reports'
import { useFormatters } from '../../hooks/useFormatters'
import { systemTagName } from '../settings/TagsPanel/systemTagHelp'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { GuideTabLink } from '../guide/GuideTabLink'
import { ReportErrorState } from './ReportErrorState'
import { sharePhrase } from './drillDownTotals'
import { pct } from './charts/savingsRateView'
import {
  foldIncomeSources,
  INVISIBLE_SAVING,
  rateFormula,
  SAVED_DEFINITION,
} from './savingsRateBreakdown'
import { DEBT_PAYMENTS, SAVED, savingsRateLabel } from '../../utils/flowLabels'
import { DetailFigure, DetailFigures, DetailRow, DetailRows } from './ReportDetail'
import './SavingsRateDialog.css'

const SAVINGS_TAG = systemTagName('savings')
interface Props {
  budgetId: string
  /** The window of the card that opened this — its totals are that card's. */
  startDate: string
  endDate: string
  /** The rate the opening card shows, served by its own endpoint. Not
   *  recomputed here: the dialog explains the card's figure, it does not
   *  offer a second one. */
  rate: number | null
  /** The Savings Rate tab's "Include debt payments". */
  withDebt: boolean
  onClose: () => void
}

/**
 * What a savings rate was made of — opened from the Overview's Savings Rate
 * card and the Savings Rate tab's summary card. Mounted only while open, so
 * the contributors are fetched only when someone asks.
 */
export function SavingsRateDialog({
  budgetId,
  startDate,
  endDate,
  rate,
  withDebt,
  onClose,
}: Props) {
  const title = savingsRateLabel(withDebt)
  const { data, isLoading, isError, error, refetch } = useSavingsContributors(
    budgetId,
    startDate,
    endDate
  )

  return (
    <Dialog title={title} onClose={onClose} historyKey="savings-rate-contributors" width="lg">
      {isLoading ? (
        <p className="dialog__body dialog__body--muted">Loading…</p>
      ) : isError ? (
        <ReportErrorState error={error} onRetry={() => refetch()} />
      ) : data ? (
        <Contributors data={data} rate={rate} withDebt={withDebt} />
      ) : null}
    </Dialog>
  )
}

function Contributors({
  data,
  rate,
  withDebt,
}: {
  data: NonNullable<ReturnType<typeof useSavingsContributors>['data']>
  rate: number | null
  withDebt: boolean
}) {
  const { formatMoney } = useFormatters()
  const noIncome = data.income <= 0
  const income = foldIncomeSources(data.income_sources, data.income)
  const debtSection = (
    <ContributorSection
      title="Where the debt payments went"
      contributors={data.debt_contributors}
      whole={data.debt_principal}
      shareLabel="of debt payments"
      empty="No debt payments in this period."
      note={withDebt ? null : 'Not part of this rate.'}
    />
  )

  return (
    // The rate and where the money went are what was asked for; what the
    // rate cannot see is reference, on the side panel.
    <DialogColumns
      aside={
        <DialogSection title="What does not count">
          <p className="dialog__body">
            Growth or loss inside a tracked account — market movement, dividends — is not saving,
            and neither is moving money between two of your budget accounts. Spending is not part of
            the rate at all.
          </p>
          <p className="dialog__body">{INVISIBLE_SAVING}</p>
          <p className="dialog__body">
            To count money as saved, transfer it to a tracked (off-budget) account that counts as
            savings — no tag needed. For money that goes somewhere IGAB does not track, tag its
            category {SAVINGS_TAG} and count it “when it leaves the budget”: what leaves the
            category counts. To keep savings in an envelope, count it “while it’s in the budget”:
            what the envelope holds counts, and spending from it lowers your savings. Buying or
            selling something tracked that does not count as savings — a car, a house — is spending
            or income instead.
          </p>
          <p className="dialog__body">
            <GuideTabLink tab="money" />{' '}
            <GuideTabLink tab="aside" anchor="savings-modes">
              How Savings envelopes count
            </GuideTabLink>
          </p>
        </DialogSection>
      }
    >
      {noIncome ? (
        <p className="dialog__body">No income recorded, so there is no rate to explain.</p>
      ) : (
        <div className="savings-rate-dialog__rate">
          <span className="savings-rate-dialog__value">{pct(rate)}</span>
          <span className="savings-rate-dialog__formula">{rateFormula(withDebt)}</span>
        </div>
      )}

      <DetailFigures>
        <DetailFigure label="Income" value={formatMoney(data.income)} />
        <DetailFigure label={SAVED} value={formatMoney(data.savings)} />
        {data.savings_held !== 0 && (
          <>
            <DetailFigure label="Moved to savings" value={formatMoney(data.savings_moved)} />
            <DetailFigure label="Held in envelopes" value={formatMoney(data.savings_held)} />
          </>
        )}
        <DetailFigure label={DEBT_PAYMENTS} value={formatMoney(data.debt_principal)} />
      </DetailFigures>

      <ContributorSection
        title="Where the savings went"
        contributors={data.savings_contributors}
        whole={data.savings}
        shareLabel="of savings"
        empty="Nothing moved into savings in this period."
        note={SAVED_DEFINITION}
      />
      {withDebt && debtSection}

      <DialogSection title="Top income sources">
        {income.shown.length > 0 ? (
          <DetailRows>
            {income.shown.map((s) => (
              <DetailRow
                key={s.payee_id ?? 'none'}
                name={s.payee_name}
                amount={formatMoney(s.total)}
                amountNote={sharePhrase(s.total, data.income, 'of income')}
              />
            ))}
            {income.rest && (
              <DetailRow
                name={`${income.rest.count} other ${income.rest.count === 1 ? 'source' : 'sources'}`}
                amount={formatMoney(income.rest.total)}
                amountNote={sharePhrase(income.rest.total, data.income, 'of income')}
              />
            )}
          </DetailRows>
        ) : (
          <p className="dialog__body dialog__body--muted">No income in this period.</p>
        )}
      </DialogSection>

      {!withDebt && debtSection}
    </DialogColumns>
  )
}

function ContributorSection({
  title,
  contributors,
  whole,
  shareLabel,
  empty,
  note,
}: {
  title: string
  contributors: SavingsContributor[]
  whole: number
  shareLabel: string
  empty: string
  note: string | null
}) {
  const { formatMoney } = useFormatters()
  return (
    <DialogSection title={title}>
      {note && <p className="dialog__body dialog__body--muted">{note}</p>}
      {contributors.length > 0 ? (
        <DetailRows>
          {contributors.map((c) => (
            <DetailRow
              key={`${c.kind}:${c.id}:${c.reason}`}
              name={c.name}
              nameNote={c.reason_label}
              amount={formatMoney(c.total)}
              amountNote={sharePhrase(c.total, whole, shareLabel)}
            />
          ))}
        </DetailRows>
      ) : (
        <p className="dialog__body dialog__body--muted">{empty}</p>
      )}
    </DialogSection>
  )
}
