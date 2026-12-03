import { useState } from 'react'
import toast from 'react-hot-toast'
import {
  AccessChangeError,
  useChangeBudgetAccess,
  type BudgetMember,
} from '../../../api/budgetMembers'
import { apiErrorMessage } from '../../../api/client'
import type { ManagedUser } from '../../../api/users'
import type { Budget } from '../../../types'
import { userLabel } from '../../../utils/userLabel'
import { Dialog } from '../../common/Dialog/Dialog'
import { accessChanges, accessRows, partialSaveMessage } from './budgetAccess'

/**
 * Which of your budgets one person can use. Save sends only what changed,
 * through the same member endpoints the Sharing dialog uses; Cancel sends
 * nothing.
 */
export function BudgetAccessDialog({
  user,
  budgets,
  membersByBudget,
  onClose,
}: {
  user: ManagedUser
  budgets: Budget[]
  membersByBudget: Record<string, BudgetMember[]>
  onClose: () => void
}) {
  const [{ rows, ticked: before }] = useState(() => accessRows(user.id, budgets, membersByBudget))
  const [ticked, setTicked] = useState(before)
  const change = useChangeBudgetAccess()
  const who = userLabel(user)

  function toggle(id: string) {
    setTicked((t) => (t.includes(id) ? t.filter((b) => b !== id) : [...t, id]))
  }

  async function save() {
    const { add, remove } = accessChanges(rows, before, ticked)
    if (add.length === 0 && remove.length === 0) {
      onClose()
      return
    }
    try {
      await change.mutateAsync({ userId: user.id, add, remove })
      toast.success(`Saved ${who}'s budgets`)
      onClose()
    } catch (err: unknown) {
      if (!(err instanceof AccessChangeError)) {
        toast.error(apiErrorMessage(err, 'Could not change their budgets'))
        return
      }
      const reason = apiErrorMessage(err.reason, 'the request failed')
      if (err.done.length === 0) {
        // Nothing went through, so what the dialog started from still holds
        // and Save can simply be tried again.
        toast.error(partialSaveMessage(rows, [], err.failed, reason))
        return
      }
      // Some of it went through: the boxes no longer match the server, and a
      // second Save would re-send what already happened. Close, say what was
      // done; reopening reads the refetched lists.
      toast.error(partialSaveMessage(rows, err.done, err.failed, reason))
      onClose()
    }
  }

  return (
    <Dialog
      title={`Budgets ${who} can use`}
      onClose={onClose}
      historyKey="budget-access"
      footer={
        <div className="dialog-actions">
          <div className="dialog-actions__end">
            <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="dialog-btn dialog-btn--primary"
              onClick={() => void save()}
              disabled={change.isPending}
            >
              {change.isPending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      }
    >
      <div className="dialog-form">
        <div className="users-panel__access-list">
          {rows.map((r) => (
            <label key={r.id} className="users-panel__check">
              <input
                type="checkbox"
                checked={r.isOwner || ticked.includes(r.id)}
                disabled={r.isOwner}
                onChange={() => toggle(r.id)}
              />
              {r.name}
              {r.isOwner && <span className="users-panel__access-owner">owner</span>}
            </label>
          ))}
        </div>
        <p className="users-panel__dialog-desc">
          They can do everything day to day; renaming, sharing and deleting stay with the owner.
          Only budgets you own are listed.
        </p>
      </div>
    </Dialog>
  )
}
