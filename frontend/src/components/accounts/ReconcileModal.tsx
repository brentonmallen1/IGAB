import { parseAmountInput } from '../../utils/money'
import { useState, useRef, useEffect } from 'react'
import { Landmark } from 'lucide-react'
import { Modal } from '../common/Modal/Modal'
// Modal rather than Dialog — this is one question, not a titled panel — so the
// shared field and button styles are imported here rather than through Dialog.
import '../common/Dialog/DialogForm.css'
import { useReconciliationStatus } from '../../api/reconciliation'
import { useUIStore } from '../../stores/uiStore'
import { useAppStore } from '../../stores/appStore'
import { WaitingReceiptsNote } from './WaitingReceiptsNote'
import { useFormatters } from '../../hooks/useFormatters'
import { HELD_FOR_REVIEW, useFinishReconcile } from './useFinishReconcile'
import './ReconcileModal.css'

interface Props {
  accountId: string
  accountName: string
  /** Opens this account's duplicate review. The reconcile cannot finish
   * while a pair is open, so the page ends it and shows the queue. */
  onReviewDuplicates: () => void
}

/**
 * The opening question of a reconciliation: does the bank agree with what
 * IGAB has cleared?
 *
 * **Yes finishes.** The balances agree, so there is nothing left to do but
 * lock the rows, and that is what Yes does. It used to hand over to
 * ReconcileStatusBar with the difference already at zero, whose one button
 * then asked "Finish reconciling" of somebody who had just said so.
 *
 * **No** asks what the bank says and hands that to the bar, which stays up
 * while the difference is worked off.
 */
export function ReconcileModal({ accountId, accountName, onReviewDuplicates }: Props) {
  const { formatMoney } = useFormatters()
  const { setReconcileStatementBalance, cancelReconciliation } = useUIStore()
  const budgetId = useAppStore((s) => s.currentBudgetId)

  const [showInput, setShowInput] = useState(false)
  const [inputValue, setInputValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const { data: status } = useReconciliationStatus(accountId)
  const clearedBalance = Number(status?.cleared_balance ?? 0)
  const inReview = status?.in_review_count ?? 0
  const {
    finish,
    isPending: finishing,
    error: finishError,
    setError: setFinishError,
  } = useFinishReconcile(budgetId, accountId)

  function handleYes() {
    // The server refuses while a pair is in review; say so without the round
    // trip. Yes stays enabled and names what it is waiting for, like every
    // dialog's primary.
    if (inReview > 0) {
      setFinishError(HELD_FOR_REVIEW)
      return
    }
    void finish(clearedBalance, null)
  }

  useEffect(() => {
    if (showInput) inputRef.current?.focus()
  }, [showInput])

  function handleContinue(e: React.FormEvent) {
    e.preventDefault()
    if (!showInput) return
    // Stripping to [0-9.-] first turned "1.234,56" into "1.234.56".
    // parseAmountInput knows both separator conventions; the sign is
    // recovered separately because a statement balance may be negative.
    const negative = inputValue.trim().startsWith('-')
    const magnitude = parseAmountInput(inputValue.replace('-', ''))
    const balance = negative ? -magnitude : magnitude
    if (!inputValue.trim() || isNaN(balance)) {
      // It used to do nothing at all here, and Continue simply did not work.
      setError('Enter the balance your bank shows')
      return
    }
    setError(null)
    setReconcileStatementBalance(balance)
  }

  return (
    <Modal onClose={cancelReconciliation} className="reconcile-modal-overlay">
      <div
        className="reconcile-modal"
        role="dialog"
        aria-modal
        aria-labelledby="reconcile-modal-title"
      >
        <span className="reconcile-modal__eyebrow">
          <Landmark size={13} />
          Reconciling {accountName}
        </span>

        <h2 id="reconcile-modal-title" className="reconcile-modal__question">
          Does your bank balance match
        </h2>
        <p className="reconcile-modal__amount">{formatMoney(clearedBalance)}</p>

        {status && (status.uncleared_count > 0 || status.pending_count > 0) && (
          <p className="reconcile-modal__context">
            {[
              status.uncleared_count > 0 ? `${status.uncleared_count} uncleared` : null,
              status.pending_count > 0 ? `${status.pending_count} pending` : null,
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            not counted in this balance
          </p>
        )}

        {/* The opposite of the line above: rows counted TWICE. A sync wrote
            the bank's copy beside the person's own cleared row and asked
            whether they are the same purchase; until that is answered the
            figure above is too large, and the server will not finish. */}
        {inReview > 0 && (
          <p className="reconcile-modal__context reconcile-modal__in-review">
            {inReview === 1
              ? '1 possible duplicate is waiting in review, so this balance counts it twice.'
              : `${inReview} possible duplicates are waiting in review, so this balance counts them twice.`}{' '}
            <button type="button" className="reconcile-modal__review" onClick={onReviewDuplicates}>
              {inReview === 1 ? 'Review it' : 'Review them'}
            </button>
          </p>
        )}

        {budgetId && (
          <WaitingReceiptsNote
            budgetId={budgetId}
            accountId={accountId}
            accountName={accountName}
          />
        )}

        <form className="dialog-form reconcile-modal__form" onSubmit={handleContinue}>
          {showInput && (
            <div className="dialog-form__field reconcile-modal__field">
              <label htmlFor="reconcile-balance-input">What does your bank say?</label>
              <input
                id="reconcile-balance-input"
                ref={inputRef}
                type="text"
                inputMode="decimal"
                className="reconcile-modal__input"
                placeholder="0.00"
                value={inputValue}
                onChange={(e) => {
                  setInputValue(e.target.value)
                  setError(null)
                }}
              />
              {error && <p className="dialog-form__error">{error}</p>}
            </div>
          )}

          {finishError && !showInput && (
            <p className="dialog-form__error" role="alert">
              {finishError}
            </p>
          )}

          <div className="reconcile-modal__actions">
            <button
              type="button"
              className="dialog-btn dialog-btn--secondary reconcile-modal__btn"
              onClick={cancelReconciliation}
            >
              Cancel
            </button>
            {showInput ? (
              <button type="submit" className="dialog-btn dialog-btn--primary reconcile-modal__btn">
                Continue
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="dialog-btn dialog-btn--secondary reconcile-modal__btn"
                  onClick={() => setShowInput(true)}
                >
                  No
                </button>
                <button
                  type="button"
                  className="dialog-btn dialog-btn--primary reconcile-modal__btn"
                  onClick={handleYes}
                  // Until the balance has loaded there is nothing to agree to:
                  // the figure above reads 0 and Yes would reconcile to it.
                  disabled={finishing || !status}
                >
                  {finishing ? 'Finishing…' : 'Yes'}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </Modal>
  )
}
