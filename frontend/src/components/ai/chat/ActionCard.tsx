import { Check, X } from 'lucide-react'
import { useDecideAction, type ChatAction } from '../../../api/aiChat'
import { apiErrorMessage } from '../../../api/client'
import { useFormatters } from '../../../hooks/useFormatters'
import { useUndoToast } from '../../../utils/toastUndo'
import { actionWording, awaitsDecision } from './actionWording'
import './ActionCard.css'

/**
 * A change the assistant proposed, with the two buttons that decide it.
 *
 * Nothing has happened while this shows Confirm. Confirm applies exactly what
 * the card says — the amounts were fixed when it was proposed — through the
 * same move the grid makes, and leaves an Undo on the toast like any other
 * change to the budget.
 */
export function ActionCard({ budgetId, action }: { budgetId: string; action: ChatAction }) {
  const { formatMoney, formatMonth } = useFormatters()
  const decide = useDecideAction(budgetId)
  const notify = useUndoToast()

  // What the server last said about it. The answer this card sits in may
  // still be arriving, so the transcript cannot be the one to refresh it.
  const current = decide.data ?? action
  const words = actionWording(current, { money: formatMoney, month: formatMonth })

  const send = (verdict: 'confirm' | 'cancel') =>
    decide.mutate(
      { id: action.id, verdict },
      {
        onSuccess: (decided) => {
          if (decided.status === 'applied') {
            notify(words.title, decided.batch_id ? { batch: decided.batch_id } : null)
          }
        },
      }
    )

  return (
    <div className={`chat-action chat-action--${words.tone}`} role="group" aria-label={words.title}>
      <div className="chat-action__what">
        <span className="chat-action__title">{words.title}</span>
        <span className="chat-action__detail">{words.detail}</span>
      </div>

      {awaitsDecision(current) ? (
        <div className="chat-action__buttons">
          <button
            type="button"
            className="chat-action__confirm"
            onClick={() => send('confirm')}
            disabled={decide.isPending}
          >
            <Check size={13} aria-hidden />
            {decide.isPending && decide.variables?.verdict === 'confirm' ? 'Applying…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="chat-action__cancel"
            onClick={() => send('cancel')}
            disabled={decide.isPending}
          >
            <X size={13} aria-hidden />
            Cancel
          </button>
        </div>
      ) : (
        <p className="chat-action__outcome">{words.outcome}</p>
      )}

      {/* The budget said no and nothing was written: the card is still live. */}
      {decide.isError && (
        <p className="chat-action__error" role="alert">
          {apiErrorMessage(decide.error, 'That could not be done. Nothing changed.')}
        </p>
      )}
    </div>
  )
}
