import { Check, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useDecideAction, type ChatAction } from '../../../api/aiChat'
import { apiErrorMessage } from '../../../api/client'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useUIStore } from '../../../stores/uiStore'
import { wishHref } from '../../../utils/wishLink'
import { useUndoToast } from '../../../utils/toastUndo'
import { actionWording, awaitsDecision } from './actionWording'
import './ActionCard.css'
import { Button } from '../../ui'

/**
 * A change the assistant proposed, with the two buttons that decide it.
 *
 * Nothing has happened while this shows Confirm. Confirm applies exactly what
 * the card says — the amounts were fixed when it was proposed — through the
 * same move the grid makes, and leaves an Undo on the toast like any other
 * change to the budget.
 */
function isConflict(error: unknown): boolean {
  return (error as { response?: { status?: number } } | null)?.response?.status === 409
}

export function ActionCard({ budgetId, action }: { budgetId: string; action: ChatAction }) {
  const { formatMoney, formatMonth } = useFormatters()
  const notify = useUndoToast()
  const isMobile = useIsMobile()
  const setChatOpen = useUIStore((s) => s.setChatPanelOpen)
  const formats = { money: formatMoney, month: formatMonth }
  const decide = useDecideAction(budgetId, (applied) =>
    notify(
      actionWording(applied, formats).title,
      applied.batch_id ? { batch: applied.batch_id } : null
    )
  )

  // What the server last said about it. The answer this card sits in may
  // still be arriving, so the transcript cannot be the one to refresh it.
  const current = decide.data ?? action
  const words = actionWording(current, formats)
  // Someone else got there first — two people share this chat. What it was
  // decided as arrives with the refreshed conversation; until then the one
  // thing known is that these buttons no longer do anything.
  const decidedElsewhere = decide.isError && isConflict(decide.error)
  const open = awaitsDecision(current) && !decidedElsewhere
  // The wish this became, once it is one. On a phone the chat is a sheet
  // over the page, so following the link puts the sheet away; on a desktop
  // it sits beside the wishlist and stays.
  const wishId = current.status === 'applied' ? current.wish_id : null

  const send = (verdict: 'confirm' | 'cancel') => decide.mutate({ id: action.id, verdict })

  return (
    <div className={`chat-action chat-action--${words.tone}`} role="group" aria-label={words.title}>
      <div className="chat-action__what">
        <span className="chat-action__title">{words.title}</span>
        <span className="chat-action__detail">{words.detail}</span>
        {/* A wish's description, written from the chat: read before it is
            confirmed, since it becomes the wish's notes. */}
        {current.description && (
          <span className="chat-action__description">{current.description}</span>
        )}
      </div>

      {open ? (
        <div className="chat-action__buttons">
          <Button
            variant="primary"
            size="sm"
            className="chat-action__button"
            onClick={() => send('confirm')}
            busy={decide.isPending && decide.variables?.verdict === 'confirm'}
            disabled={decide.isPending && decide.variables?.verdict !== 'confirm'}
          >
            {!(decide.isPending && decide.variables?.verdict === 'confirm') && (
              <Check aria-hidden />
            )}
            Confirm
          </Button>
          <Button
            size="sm"
            className="chat-action__button"
            onClick={() => send('cancel')}
            busy={decide.isPending && decide.variables?.verdict === 'cancel'}
            disabled={decide.isPending && decide.variables?.verdict !== 'cancel'}
          >
            {!(decide.isPending && decide.variables?.verdict === 'cancel') && <X aria-hidden />}
            Cancel
          </Button>
        </div>
      ) : (
        <p className="chat-action__outcome">
          {decidedElsewhere ? 'Already decided by someone else.' : words.outcome}
          {wishId && (
            <Link
              to={wishHref(wishId)}
              className="chat-action__link"
              onClick={() => isMobile && setChatOpen(false)}
            >
              See it in the wishlist
            </Link>
          )}
        </p>
      )}

      {/* The budget said no and nothing was written: the card is still live,
          and only then is there an error worth showing beside it. */}
      {open && decide.isError && (
        <p className="chat-action__error" role="alert">
          {apiErrorMessage(decide.error, 'That could not be done. Nothing changed.')}
        </p>
      )}
    </div>
  )
}
