import { useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { useEndingPreview, useLetGo, type Wish, type WishlistLimits } from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { useUndoToast } from '../../utils/toastUndo'
import { Dialog } from '../common/Dialog/Dialog'
import { Banner, Button, Field, Textarea } from '../ui'
import { letGoOutcome, letGoSubtitle } from './wishCopy'

interface Props {
  budgetId: string
  wish: Wish
  limits: WishlistLimits
  onClose: () => void
  /** Let go: the item has moved to Let go. */
  onDone: () => void
}

/**
 * "Let it go": why, if they want to say, and what it adds to what was not
 * spent — the figure as the server will count it (`GET …/ending`).
 */
export function LetGoDialog({ budgetId, wish, limits, onClose, onDone }: Props) {
  const { formatMoney } = useFormatters()
  const notify = useUndoToast()
  const letGo = useLetGo(budgetId)
  const [reason, setReason] = useState('')
  const [submitError, setSubmitError] = useState<string | null>(null)
  const preview = useEndingPreview(budgetId, wish.id, 'let_go', null)
  const outcome = preview.data ? letGoOutcome(wish.total_now, preview.data, formatMoney) : null

  const submit = () => {
    setSubmitError(null)
    letGo.mutate(
      { id: wish.id, reason: reason.trim() || null },
      {
        onSuccess: () => {
          notify(`Let ${wish.name} go`, 'latest')
          onDone()
        },
        onError: (e) => setSubmitError(apiErrorMessage(e, 'Could not let it go')),
      }
    )
  }

  return (
    <Dialog
      title={`Let ${wish.name} go`}
      description={letGoSubtitle(wish, preview.data?.ending.days ?? null, formatMoney)}
      onClose={onClose}
      historyKey="wish-let-go"
      width="md"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-sm">
          {submitError && (
            <p role="alert" className="m-0 me-auto text-sm text-negative">
              {submitError}
            </p>
          )}
          <Button onClick={onClose}>Keep waiting</Button>
          <Button variant="primary" busy={letGo.isPending} onClick={submit}>
            Let it go
          </Button>
        </div>
      }
    >
      <Field
        label="What changed your mind? · optional"
        hint="Kept with it in Let go and in the Wishlist report, so you can look back on what you decided and why."
      >
        <Textarea
          rows={3}
          autoFocus
          value={reason}
          maxLength={limits.max_let_go_reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {outcome && (
        <Banner tone="positive" title={outcome.title} live>
          {outcome.body}
        </Banner>
      )}
      <p className="m-0 text-xs text-fg-muted">
        Changed your mind again? Put it back from Let go; it starts over as if just added, cool-off
        and all.
      </p>
    </Dialog>
  )
}
