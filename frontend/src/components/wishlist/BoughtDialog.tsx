import { useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import {
  useEndingPreview,
  useMarkBought,
  type LinkedTransaction,
  type Wish,
} from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { parseAmountExpressionInput, toAmountInput } from '../../utils/amountExpression'
import { today, yesterday } from '../../utils/dates'
import { useUndoToast } from '../../utils/toastUndo'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogSection } from '../common/Dialog/DialogLayout'
import { Banner, Button, DateChip, Field, QuantityInput, ToggleChip } from '../ui'
import { RegisterLinkPicker } from './RegisterLinkPicker'
import { boughtOutcome, boughtSubtitle, partialPurchaseText } from './wishCopy'

interface Props {
  budgetId: string
  wish: Wish
  onClose: () => void
  /** Marked: the item, or the purchase split off it, is in Bought. */
  onDone: () => void
}

/**
 * "I bought it": how many, when, which register transaction it was if they
 * want to say, and what was paid. As the day is chosen the box says what it
 * will count as — waited out or early, and the year's tally with it — from
 * the server's own rule (`GET …/ending`), the one that records it.
 *
 * Fewer than all is a partial purchase: those go to Bought and the rest stay
 * wanted. Paid starts at what that many cost now, or the linked transaction's
 * amount, until the person types their own. Nothing reaches the register.
 */
export function BoughtDialog({ budgetId, wish, onClose, onDone }: Props) {
  const { formatDayMonth } = useFormatters()
  const notify = useUndoToast()
  const mark = useMarkBought(budgetId)
  const [on, setOn] = useState(today())
  const [quantity, setQuantity] = useState(wish.quantity)
  const [link, setLink] = useState<LinkedTransaction | null>(null)
  // Null until typed: then paid follows the count and the link.
  const [typedPaid, setTypedPaid] = useState<string | null>(null)
  const [paidError, setPaidError] = useState<string | undefined>()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const preview = useEndingPreview(budgetId, wish.id, 'bought', on, quantity)
  const outcome = preview.data ? boughtOutcome(preview.data, formatDayMonth) : null
  const dayError = preview.error ? apiErrorMessage(preview.error, 'That day cannot be used') : null

  const offered = link
    ? toAmountInput(Math.abs(link.amount))
    : preview.data
      ? toAmountInput(preview.data.price_of_these)
      : ''
  const paid = typedPaid ?? offered
  const several = wish.quantity > 1
  const partial = quantity < wish.quantity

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
      { id: wish.id, on, paid: amount, quantity, transaction_id: link?.id ?? null },
      {
        onSuccess: () => {
          notify(
            partial
              ? `Marked ${quantity} of ${wish.quantity} ${wish.name} bought`
              : `Marked ${wish.name} bought`,
            'latest'
          )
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
            {partial ? `Bought ${quantity} of ${wish.quantity}` : 'Mark as bought'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-start gap-x-xl gap-y-md">
        {several && (
          <Field label={`How many · of ${wish.quantity}`} group>
            <div className="flex items-center gap-sm">
              <QuantityInput
                value={quantity}
                onChange={setQuantity}
                max={wish.quantity}
                label="How many did you buy"
              />
              <Button
                size="sm"
                variant="ghost"
                disabled={quantity === wish.quantity}
                onClick={() => setQuantity(wish.quantity)}
              >
                All {wish.quantity}
              </Button>
            </div>
          </Field>
        )}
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
      </div>
      <DialogSection title="From the register · optional">
        <RegisterLinkPicker
          budgetId={budgetId}
          wishId={wish.id}
          on={on}
          quantity={quantity}
          value={link}
          onChange={(next) => {
            // A picked transaction says what was paid, over anything typed.
            setLink(next)
            setTypedPaid(null)
          }}
        />
      </DialogSection>
      <Field
        label="Paid, all together · optional"
        hint={
          link
            ? 'From the linked transaction. Change it if that covered other things too.'
            : 'What they cost now. Change it if you paid something else.'
        }
        error={paidError}
      >
        <AmountInput value={paid} onValueChange={setTypedPaid} placeholder="0.00" />
      </Field>
      {outcome && !dayError && (
        <Banner tone={outcome.waited ? 'positive' : 'neutral'} title={outcome.title} live>
          {outcome.body}
          {partial && <> {partialPurchaseText(quantity, wish.quantity)}</>}
        </Banner>
      )}
      <p className="m-0 text-xs text-fg-muted">
        {link
          ? 'The transaction itself is not changed: only this purchase points at it.'
          : 'This only records it on the wishlist. Nothing is added to your register or changed in your budget.'}
      </p>
    </Dialog>
  )
}
