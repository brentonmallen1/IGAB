import { useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { useEndingPreview, useMarkBought, type Wish } from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { parseAmountExpressionInput, toAmountInput } from '../../utils/amountExpression'
import { today, yesterday } from '../../utils/dates'
import { useUndoToast } from '../../utils/toastUndo'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Dialog } from '../common/Dialog/Dialog'
import { Banner, Button, DateChip, Field, ToggleChip } from '../ui'
import { boughtOutcome, boughtSubtitle } from './wishCopy'

interface Props {
  budgetId: string
  wish: Wish
  onClose: () => void
  /** Marked: the item has moved to Bought. */
  onDone: () => void
}

/**
 * "I bought it": when, and what was paid. As the day is chosen the box says
 * what it will count as — waited out or early, and the year's tally with it
 * — from the server's own rule (`GET …/ending`), the one that records it.
 * Nothing reaches the register or the budget.
 */
export function BoughtDialog({ budgetId, wish, onClose, onDone }: Props) {
  const { formatDayMonth } = useFormatters()
  const notify = useUndoToast()
  const mark = useMarkBought(budgetId)
  const [on, setOn] = useState(today())
  const [paid, setPaid] = useState(toAmountInput(wish.price_seen?.price ?? wish.price))
  const [paidError, setPaidError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const preview = useEndingPreview(budgetId, wish.id, 'bought', on)
  const outcome = preview.data ? boughtOutcome(preview.data, formatDayMonth) : null
  const dayError = preview.error ? apiErrorMessage(preview.error, 'That day cannot be used') : null

  const isToday = on === today()
  const isYesterday = on === yesterday()

  const submit = () => {
    setSubmitError(null)
    let amount: number | null = null
    if (paid.trim()) {
      amount = parseAmountExpressionInput(paid)
      if (Number.isNaN(amount)) return setPaidError('Enter what you paid, like 119.00')
    }
    setPaidError(undefined)
    mark.mutate(
      { id: wish.id, on, paid: amount },
      {
        onSuccess: () => {
          notify(`Marked ${wish.name} bought`, 'latest')
          onDone()
        },
        onError: (e) => setSubmitError(apiErrorMessage(e, 'Could not mark it bought')),
      }
    )
  }

  return (
    <Dialog
      title={`You bought ${wish.name}`}
      description={boughtSubtitle(wish, formatDayMonth)}
      onClose={onClose}
      historyKey="wish-bought"
      width="md"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-sm">
          {submitError && (
            <p role="alert" className="m-0 me-auto text-sm text-negative">
              {submitError}
            </p>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={mark.isPending} onClick={submit}>
            Mark as bought
          </Button>
        </div>
      }
    >
      <Field label="When" group error={dayError ?? undefined}>
        <div className="flex flex-wrap gap-xs">
          <ToggleChip pressed={isToday} onClick={() => setOn(today())}>
            Today
          </ToggleChip>
          <ToggleChip pressed={isYesterday} onClick={() => setOn(yesterday())}>
            Yesterday
          </ToggleChip>
          <DateChip
            value={on}
            onChange={setOn}
            pressed={!isToday && !isYesterday}
            aria-label="Another day"
          >
            {isToday || isYesterday ? 'Another day' : formatDayMonth(on)}
          </DateChip>
        </div>
      </Field>
      <Field
        label="Paid · optional"
        hint="The last price it showed. Change it if you paid something else."
        error={paidError}
      >
        <AmountInput value={paid} onValueChange={setPaid} placeholder="0.00" />
      </Field>
      {outcome && !dayError && (
        <Banner tone={outcome.waited ? 'positive' : 'neutral'} title={outcome.title} live>
          {outcome.body}
        </Banner>
      )}
      <p className="m-0 text-xs text-fg-muted">
        This only records it on the wishlist. Nothing is added to your register or changed in your
        budget.
      </p>
    </Dialog>
  )
}
