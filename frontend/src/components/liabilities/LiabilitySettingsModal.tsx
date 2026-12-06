import { parseAmountInput } from '../../utils/money'
import type { MinimumPaymentKind } from '../../api/liabilities'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { useAccounts } from '../../api/accounts'
import { useAccountTypes } from '../../api/accountTypes'
import { liabilityTypeLabel } from '../../utils/liabilityTypeLabel'
import { isCardAccount } from '../../utils/accountKinds'
import {
  useCreateLiability,
  useDeleteLiability,
  useUpdateLiability,
  type Liability,
  type LiabilityType,
  type PaymentComponentInput,
  type PaymentDueKind,
} from '../../api/liabilities'
import { PaymentComposition } from './PaymentComposition'
import { invalidComponentIndexes, usableComponents } from './compositionRows'
import { useFormatters } from '../../hooks/useFormatters'
import './LiabilitySettingsModal.css'
import { confirmAsync } from '../../stores/confirmStore'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { Button, CheckboxField, Field, Input, SegmentedControl, Select } from '../ui'

const LIABILITY_TYPES: { value: LiabilityType; label: string }[] = [
  { value: 'mortgage', label: 'Mortgage' },
  { value: 'auto', label: 'Auto loan' },
  { value: 'student', label: 'Student loan' },
  { value: 'personal', label: 'Personal loan' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'medical', label: 'Medical' },
  { value: 'other', label: 'Other' },
]

/** The form lives in the scroll region; its submit button lives in the pinned
 *  footer, and `form=` is what joins them. */
const FORM_ID = 'liability-settings-form'

interface Props {
  budgetId: string
  liability: Liability | null // null = create
  onClose: () => void
  onDeleted?: () => void
}

/**
 * Create/edit a liability. The mode switch makes the managed-vs-unmanaged
 * exclusivity obvious: a liability tracks EITHER a real account's ledger OR a
 * manually entered balance — never both.
 */
export function LiabilitySettingsModal({ budgetId, liability, onClose, onDeleted }: Props) {
  const { data: accounts = [] } = useAccounts(budgetId)
  const { data: accountTypes } = useAccountTypes(budgetId)
  const createLiability = useCreateLiability(budgetId)
  const updateLiability = useUpdateLiability(budgetId)
  const deleteLiability = useDeleteLiability(budgetId)

  const [name, setName] = useState(liability?.name ?? '')
  // Only meaningful for an unmanaged liability. A managed one reads its kind
  // from the linked account, and liability.liability_type is that resolved
  // account-type key — not one of these options.
  const [liabilityType, setLiabilityType] = useState<LiabilityType>(
    (liability?.mode === 'unmanaged' ? liability.liability_type : null) ?? 'personal'
  )
  // Not a choice any more. Every liability-classified account is given its
  // companion when it is created (accounts.py `ensure_for_account`), so the
  // set the old "An account in this budget" picker drew from — liability
  // accounts not already backing a liability — was empty in every budget that
  // has ever existed. It offered nothing and then refused to save without a
  // selection. A liability created HERE is one the budget has no account for.
  const mode: 'managed' | 'unmanaged' = liability?.mode ?? 'unmanaged'
  const accountId = liability?.linked_account_id ?? ''
  const [balance, setBalance] = useState(
    liability && liability.mode === 'unmanaged' ? String(liability.current_balance) : ''
  )
  const [unlinking, setUnlinking] = useState(false)
  // Nullable since the terms became optional: String(null) would have shown a
  // literal "null" in the field a companion row is created to have filled in.
  const [rate, setRate] = useState(
    liability?.interest_rate != null ? String(liability.interest_rate) : ''
  )
  const [minimumPayment, setMinimumPayment] = useState(
    liability?.minimum_payment != null ? String(liability.minimum_payment) : ''
  )
  // A card's minimum is usually a rule, not a number. Default stays 'fixed' —
  // every liability entered before this existed is one, and nothing about it
  // changes.
  const [minimumKind, setMinimumKind] = useState<MinimumPaymentKind>(
    liability?.minimum_payment_kind ?? 'fixed'
  )
  const [minimumPercent, setMinimumPercent] = useState(
    liability?.minimum_payment_percent != null ? String(liability.minimum_payment_percent) : ''
  )
  const [minimumFloor, setMinimumFloor] = useState(
    liability?.minimum_payment_floor != null ? String(liability.minimum_payment_floor) : ''
  )
  const [minimumPlusInterest, setMinimumPlusInterest] = useState(
    liability?.minimum_payment_plus_interest ?? false
  )
  const [originationDate, setOriginationDate] = useState(liability?.origination_date ?? '')
  const [originalPrincipal, setOriginalPrincipal] = useState(
    liability?.original_principal != null ? String(liability.original_principal) : ''
  )
  const [termMonths, setTermMonths] = useState(
    liability?.term_months != null ? String(liability.term_months) : ''
  )
  // What the bill carries beside P&I. Seeded from the served composition so
  // editing shows what is on file; empty is the ordinary case.
  const [components, setComponents] = useState<PaymentComponentInput[]>(() =>
    (liability?.payment_components ?? []).map((c) => ({
      kind: c.kind,
      label: c.label,
      amount: String(c.amount),
    }))
  )
  const { formatMoney } = useFormatters()
  const [promoEnabled, setPromoEnabled] = useState(liability?.promo_end_date != null)
  const [promoEndDate, setPromoEndDate] = useState(liability?.promo_end_date ?? '')
  const [promoDeferred, setPromoDeferred] = useState(liability?.promo_deferred_interest ?? false)
  // The bill's due date is a RULE, not the date one statement happened to
  // show: an issuer billing every 31 days walks its due date through the
  // calendar, so "the 17th" is right for one cycle and wrong from the next.
  const [dueKind, setDueKind] = useState<PaymentDueKind>(
    liability?.payment_due_kind ?? 'day_of_month'
  )
  const [dueDay, setDueDay] = useState(
    liability?.payment_due_day != null ? String(liability.payment_due_day) : ''
  )
  const [dueCycleDays, setDueCycleDays] = useState(
    liability?.payment_due_cycle_days != null ? String(liability.payment_due_cycle_days) : ''
  )
  const [dueAnchor, setDueAnchor] = useState(liability?.payment_due_anchor ?? '')
  const [creditLimit, setCreditLimit] = useState(
    liability?.credit_limit != null ? String(liability.credit_limit) : ''
  )
  const [error, setError] = useState<string | null>(null)
  // The loan's history is optional and blank for most debts, so it starts
  // folded — unless something is already on file, which is then shown.
  const hasLoanDetails = !!originationDate || !!originalPrincipal || !!termMonths || promoEnabled
  const [showLoanDetails, setShowLoanDetails] = useState(hasLoanDetails)

  // A companion liability belongs to its account: the account is where it
  // lives, not a setting on it. Type is already read-only for that reason;
  // the account itself gets the same treatment — the modal opens from the
  // account's own page, and the old picker offered Checking and Savings.
  const isCompanion = liability !== null && liability.mode === 'managed'
  const ownAccount = accounts.find((a) => a.id === liability?.linked_account_id)
  // A card, by the accountKinds rule for a managed liability (accountId is
  // seeded from the link, so this tracks the form) or by the stored kind for
  // an unmanaged one. Cards get a bill due day; loans don't.
  const linkedAccount = accounts.find((a) => a.id === accountId)
  const isCard =
    mode === 'managed'
      ? linkedAccount !== undefined && isCardAccount(linkedAccount)
      : liabilityType === 'credit_card'

  const isPending =
    createLiability.isPending || updateLiability.isPending || deleteLiability.isPending

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError('Give this liability a name')
    // parseAmountInput, not parseFloat: a rate is typed by a person and so
    // carries the same separator conventions money does — "5,5" is 5.5.
    //
    // Blank is allowed, and has to be: the columns became nullable, a
    // companion is created with none, and `terms_complete` exists to describe
    // exactly this state. Requiring them here meant a debt you knew the
    // balance of but not the rate could not be recorded at all — and a
    // companion could not be given its balance without also inventing an APR
    // and a minimum payment. An unreadable figure still surfaces; only an
    // empty one is accepted.
    const hasRate = rate.trim() !== ''
    const rateNum = parseAmountInput(rate)
    if (hasRate && (isNaN(rateNum) || rateNum < 0)) {
      return setError('Enter a non-negative interest rate, or leave it blank')
    }
    // Never `|| 0` on a parsed amount: an unreadable figure has to surface,
    // and a silent zero here means "the debt never retires" in every
    // projection downstream.
    const paymentNum = parseAmountInput(minimumPayment)
    const percentNum = parseAmountInput(minimumPercent)
    const floorNum = parseAmountInput(minimumFloor)
    const hasPayment = minimumPayment.trim() !== ''
    if (minimumKind === 'fixed') {
      if (hasPayment && (isNaN(paymentNum) || paymentNum < 0)) {
        return setError('Enter the minimum monthly payment, or leave it blank')
      }
    } else {
      if (isNaN(percentNum) || percentNum <= 0) {
        return setError('Enter the percentage of the balance this card asks for')
      }
      // Not a nicety: without a floor the balance asymptotes and the debt
      // never clears, so every projection would be a curve to nowhere.
      if (isNaN(floorNum) || floorNum <= 0) {
        return setError('Enter the minimum dollar amount — without it the debt never pays off')
      }
    }
    const balanceNum = parseAmountInput(balance)
    if (mode === 'unmanaged' && (isNaN(balanceNum) || balanceNum < 0)) {
      return setError('Enter the current balance owed')
    }
    setError(null)

    if (promoEnabled && !promoEndDate) {
      return setError('Enter the promo end date (or turn promotional financing off)')
    }
    if (invalidComponentIndexes(components).length > 0) {
      // Never booked as zero — an unparseable amount here would silently
      // understate the bill this feature exists to state correctly.
      return setError('One of the payment parts is not a valid amount')
    }
    // The bounds themselves are the server's (domain/payment_due.py) and it
    // refuses in words this dialog renders — restating them here is the third
    // copy of one rule. What is checked is that a cycle has both its halves
    // before a round-trip: the two fields appear together and a half-filled
    // one is a typo, not a decision.
    const dueDayNum = dueDay ? parseInt(dueDay, 10) : null
    const dueCycleNum = dueCycleDays ? parseInt(dueCycleDays, 10) : null
    if (isCard && dueKind === 'cycle_days') {
      if (dueCycleNum === null || isNaN(dueCycleNum)) {
        return setError('Enter how many days are in this card\u2019s billing cycle')
      }
      if (!dueAnchor) {
        return setError('Enter the last due date you saw — the cycle is counted from it')
      }
    }

    const shared = {
      name: name.trim(),
      // Dropped server-side for a managed liability; omitted here so the two
      // never disagree about what was asked for.
      ...(mode === 'unmanaged' ? { liability_type: liabilityType } : {}),
      interest_rate: hasRate ? rateNum : null,
      minimum_payment_kind: minimumKind,
      minimum_payment: minimumKind === 'fixed' && hasPayment ? paymentNum : null,
      minimum_payment_percent: minimumKind === 'fixed' ? null : percentNum,
      minimum_payment_floor: minimumKind === 'fixed' ? null : floorNum,
      minimum_payment_plus_interest: minimumKind === 'fixed' ? false : minimumPlusInterest,
      origination_date: originationDate || null,
      original_principal: originalPrincipal ? parseAmountInput(originalPrincipal) : null,
      term_months: termMonths ? parseInt(termMonths, 10) : null,
      promo_end_date: promoEnabled ? promoEndDate : null,
      promo_deferred_interest: promoEnabled ? promoDeferred : false,
      // Null for a loan on purpose: retyping a card to a loan clears the rule
      // rather than leaving a stale one behind. Each kind sends only its own
      // fields, so switching between them cannot leave the other half of a
      // rule the dialog is no longer showing.
      payment_due_kind: isCard ? dueKind : 'day_of_month',
      payment_due_day: isCard && dueKind === 'day_of_month' ? dueDayNum : null,
      payment_due_cycle_days: isCard && dueKind === 'cycle_days' ? dueCycleNum : null,
      payment_due_anchor: isCard && dueKind === 'cycle_days' ? dueAnchor : null,
      // The limit is a card fact; a loan has none, and retyping clears it.
      credit_limit: isCard && creditLimit ? parseAmountInput(creditLimit) : null,
      // Always sent, so clearing the last row clears the composition. A
      // percentage rule has no fixed P&I for them to sit beside, so it
      // carries none.
      payment_components: minimumKind === 'fixed' ? usableComponents(components) : [],
    }

    try {
      if (liability) {
        await updateLiability.mutateAsync({
          liabilityId: liability.id,
          ...shared,
          // A companion's account is not sent at all: it cannot change here.
          ...(isCompanion
            ? {}
            : mode === 'managed'
              ? { linked_account_id: accountId }
              : { linked_account_id: null, manual_balance: balanceNum }),
        })
      } else {
        await createLiability.mutateAsync({
          ...shared,
          ...(mode === 'managed'
            ? { linked_account_id: accountId }
            : { manual_balance: balanceNum }),
        })
      }
      toast.success(liability ? 'Liability updated' : `Now tracking ${name.trim()}`)
      onClose()
    } catch (err: unknown) {
      setError(detailOf(err, 'Save failed'))
    }
  }

  /** The server's own words when it refuses, or a fallback. A rejected
   *  mutation used to go unhandled here, so the 409 that guards a companion
   *  arrived as nothing at all: the dialog closed and the liability stayed. */
  function detailOf(err: unknown, fallback: string) {
    const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
    return typeof detail === 'string' ? detail : fallback
  }

  async function handleDelete() {
    if (!liability) return
    const ok = await confirmAsync({
      title: `Stop tracking "${liability.name}"?`,
      message: "This won't touch any accounts or transactions.",
      confirmLabel: 'Stop tracking',
      destructive: true,
    })
    if (!ok) return
    try {
      await deleteLiability.mutateAsync(liability.id)
    } catch (err: unknown) {
      return setError(detailOf(err, 'Could not remove this liability'))
    }
    toast.success('Liability removed')
    onClose()
    onDeleted?.()
  }

  /** Cut a companion loose from its account and freeze what it owes.
   *
   *  `PATCH linked_account_id: null` has always worked; the modal simply
   *  refused to send it, so the only route from managed to manual was
   *  deleting the account. The balance is carried across because the ledger
   *  stops answering the moment the link goes. */
  async function handleUnlink() {
    if (!liability) return
    const ok = await confirmAsync({
      title: `Manage "${liability.name}" by hand?`,
      message:
        `Its balance stops following ${ownAccount?.name ?? 'the account'} and stays at ` +
        `${formatMoney(liability.current_balance)} until you change it. The account and its ` +
        `transactions are untouched.`,
      confirmLabel: 'Manage by hand',
    })
    if (!ok) return
    setUnlinking(true)
    try {
      await updateLiability.mutateAsync({
        liabilityId: liability.id,
        linked_account_id: null,
        manual_balance: liability.current_balance,
      })
      toast.success('Now managed by hand')
      onClose()
    } catch (err: unknown) {
      setError(detailOf(err, 'Could not unlink this liability'))
    } finally {
      setUnlinking(false)
    }
  }

  return (
    <Dialog
      title={liability ? 'Liability settings' : 'Track a liability'}
      onClose={onClose}
      historyKey="liability-settings"
      width="lg"
      footer={
        <div className="dialog-actions">
          {liability && (
            <Button variant="danger" onClick={handleDelete} disabled={isPending}>
              Delete
            </Button>
          )}
          {error && <span className="dialog-form__error">{error}</span>}
          <div className="dialog-actions__end">
            <Button onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            {/* The footer is pinned outside the form, so the submit button
                reaches it by id rather than by containment. */}
            <Button busy={isPending} type="submit" form={FORM_ID} variant="primary">
              {liability ? 'Save' : 'Start tracking'}
            </Button>
          </div>
        </div>
      }
    >
      <form id={FORM_ID} className="dialog-form" onSubmit={handleSubmit}>
        {/* What is owed and what it costs each month are the main column;
            when the bill falls due and the loan's history are settings,
            beside them. */}
        <DialogColumns
          aside={
            <>
              {/* A due date is a rule, not the date one statement showed — the
                  same shape as the minimum payment, and it gets the same
                  segmented treatment rather than a third of a row. A card on a
                  fixed-length cycle walks its due date through the calendar,
                  and recording that as a day of the month is right once and
                  wrong from then on. */}
              {isCard && (
                <DialogSection
                  title="Bill due"
                  description={
                    <>
                      Shown on the card page, and in the budget&rsquo;s credit-card strip when the
                      bill is close and the card still owes something. A reminder — no projection
                      reads it.
                    </>
                  }
                >
                  <SegmentedControl
                    fill
                    label="Bill due"
                    value={dueKind}
                    onValueChange={setDueKind}
                    options={[
                      { value: 'day_of_month', label: 'A day of the month' },
                      { value: 'cycle_days', label: 'A number of days' },
                    ]}
                  />
                  {dueKind === 'day_of_month' ? (
                    <Input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="31"
                      value={dueDay}
                      onChange={(e) => setDueDay(e.target.value)}
                      placeholder="17"
                      aria-label="Bill due day of the month"
                    />
                  ) : (
                    <div className="liability-modal__rule">
                      <Field label="Days in the cycle">
                        <Input
                          type="number"
                          inputMode="numeric"
                          min="7"
                          max="120"
                          value={dueCycleDays}
                          onChange={(e) => setDueCycleDays(e.target.value)}
                          placeholder="31"
                        />
                      </Field>
                      <Field label="Last due date">
                        <Input
                          type="date"
                          value={dueAnchor}
                          onChange={(e) => setDueAnchor(e.target.value)}
                        />
                      </Field>
                    </div>
                  )}
                </DialogSection>
              )}

              {/* Optional, and blank for most debts: folded to its title until
                  asked for, open from the start when something is on file. */}
              <DialogSection
                title="Loan details"
                description="Enables progress & term insights"
                actions={
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={showLoanDetails}
                    onClick={() => setShowLoanDetails((open) => !open)}
                  >
                    {showLoanDetails ? 'Hide' : hasLoanDetails ? 'Show' : 'Set up'}
                  </Button>
                }
              >
                {showLoanDetails && (
                  <>
                    <div className="dialog-form__row liability-modal__terms">
                      <Field label="Origination date">
                        <Input
                          type="date"
                          value={originationDate}
                          onChange={(e) => setOriginationDate(e.target.value)}
                        />
                      </Field>
                      <Field label="Original principal">
                        <Input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          value={originalPrincipal}
                          onChange={(e) => setOriginalPrincipal(e.target.value)}
                        />
                      </Field>
                      <Field label="Term (months)">
                        <Input
                          type="number"
                          inputMode="numeric"
                          min="1"
                          step="1"
                          value={termMonths}
                          onChange={(e) => setTermMonths(e.target.value)}
                          placeholder="360"
                        />
                      </Field>
                    </div>

                    <CheckboxField
                      label="Promotional financing"
                      hint="0% interest until a deadline — the rate above applies after it"
                      checked={promoEnabled}
                      onCheckedChange={(checked) => setPromoEnabled(checked)}
                    />
                    {promoEnabled && (
                      <div className="dialog-form__row liability-modal__terms">
                        <Field label="Promo ends">
                          <Input
                            type="date"
                            value={promoEndDate}
                            onChange={(e) => setPromoEndDate(e.target.value)}
                          />
                        </Field>
                        <CheckboxField
                          className="liability-modal__promo-toggle--sub"
                          label="Deferred interest"
                          hint="Missing the deadline charges interest retroactively"
                          checked={promoDeferred}
                          onCheckedChange={(checked) => setPromoDeferred(checked)}
                        />
                      </div>
                    )}
                  </>
                )}
              </DialogSection>
            </>
          }
        >
          <DialogSection title="The debt">
            <Field label="Name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                placeholder="Car loan"
              />
            </Field>

            <div className="dialog-form__row">
              {mode === 'unmanaged' ? (
                <Field label="Type">
                  <Select
                    value={liabilityType}
                    onChange={(e) => setLiabilityType(e.target.value as LiabilityType)}
                  >
                    {LIABILITY_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field label="Type">
                  <Input
                    type="text"
                    value={liabilityTypeLabel(liability?.liability_type, accountTypes)}
                    readOnly
                    title="Set by the linked account's type — change it on the account"
                  />
                </Field>
              )}
              <Field label="Interest rate (% / yr)">
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.001"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="6.25"
                />
              </Field>
              {isCard && (
                <Field label="Credit limit">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    value={creditLimit}
                    onChange={(e) => setCreditLimit(e.target.value)}
                    placeholder="6000"
                    title="Utilization (balance ÷ limit) is shown on the card page and watched by the Guide"
                  />
                </Field>
              )}
            </div>

            {isCompanion ? (
              <div className="dialog-form__field">
                <span>Account</span>
                <Input
                  type="text"
                  aria-label="Account"
                  value={ownAccount?.name ?? 'A closed or deleted account'}
                  readOnly
                  title="Set by the account this liability lives in — its balance and payments come from that ledger"
                />
                <small className="dialog-form__hint">
                  The balance follows this account's register.{' '}
                  <Button
                    variant="link"
                    size="sm"
                    onClick={handleUnlink}
                    busy={unlinking}
                    disabled={isPending}
                  >
                    Manage it by hand instead
                  </Button>
                </small>
              </div>
            ) : (
              <Field
                label="Current balance owed"
                hint={
                  <>
                    A debt with no account in this budget — update the balance as you pay it down. A
                    loan or card you DO have an account for gets its liability with the account, and
                    reads its balance from that register.
                  </>
                }
              >
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  placeholder="9480.00"
                />
              </Field>
            )}
          </DialogSection>

          <DialogSection title="Minimum payment">
            {/* The one sentence that decides whether every payoff figure on
                this liability is right. Entering the whole mortgage bill here
                projects a payoff years early, and the app used to say nothing
                until the number was so wrong it could not have amortized the
                original loan at all. */}
            <p className="dialog-form__hint">
              {isCard
                ? "What the issuer asks for each month. It's the minimum, not what you intend to pay — the paydown page is where you plan more."
                : 'Principal and interest only. If your servicer also collects tax, insurance or PMI, leave those out here and add them below — every payoff figure is computed from P&I.'}
            </p>
            <SegmentedControl
              fill
              label="Minimum payment"
              value={minimumKind}
              onValueChange={setMinimumKind}
              options={[
                { value: 'fixed', label: 'A fixed amount' },
                { value: 'percent_of_balance', label: 'A percentage of the balance' },
              ]}
            />
            {minimumKind === 'fixed' ? (
              <Input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={minimumPayment}
                onChange={(e) => setMinimumPayment(e.target.value)}
                placeholder="275.00"
                aria-label="Minimum payment amount"
              />
            ) : (
              <div className="liability-modal__rule">
                <Field label="Percent of balance">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    value={minimumPercent}
                    onChange={(e) => setMinimumPercent(e.target.value)}
                    placeholder="2"
                  />
                </Field>
                <Field label="But at least">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.01"
                    value={minimumFloor}
                    onChange={(e) => setMinimumFloor(e.target.value)}
                    placeholder="35.00"
                  />
                </Field>
                <CheckboxField
                  className="liability-modal__rule-check"
                  label="plus this month’s interest"
                  checked={minimumPlusInterest}
                  onCheckedChange={(checked) => setMinimumPlusInterest(checked)}
                />
              </div>
            )}
          </DialogSection>

          {/* Only beside a fixed P&I figure: there is nothing for these to be
              "the rest of" when the payment is a percentage of the balance. */}
          {minimumKind === 'fixed' && !isCard && (
            <DialogSection title="The rest of the bill">
              <PaymentComposition
                rows={components}
                onChange={setComponents}
                principalAndInterest={minimumPayment}
                formatMoney={formatMoney}
              />
            </DialogSection>
          )}
        </DialogColumns>
      </form>
    </Dialog>
  )
}
