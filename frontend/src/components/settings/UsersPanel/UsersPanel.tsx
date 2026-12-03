import { userLabel } from '../../../utils/userLabel'
import { useState } from 'react'
import { KeyRound, Pencil, ShieldCheck, ShieldOff, UserPlus, UserX, Wallet } from 'lucide-react'
import toast from 'react-hot-toast'
import { useCreateUser, useUpdateUser, useUsers, type ManagedUser } from '../../../api/users'
import { useCurrentUser } from '../../../api/auth'
import { useBudgets } from '../../../api/budgets'
import { useMembersOfBudgets } from '../../../api/budgetMembers'
import { apiErrorMessage } from '../../../api/client'
import { confirmAsync } from '../../../stores/confirmStore'
import { useAppStore } from '../../../stores/appStore'
import { Dialog } from '../../common/Dialog/Dialog'
import { BudgetAccessDialog } from './BudgetAccessDialog'
import {
  budgetsLine,
  budgetsOf,
  defaultNewPersonBudgets,
  ownedBudgets,
  type BudgetsLine,
} from './budgetAccess'
import './UsersPanel.css'

/**
 * Admin-only household user administration: create accounts, rename (every
 * account, your own and the bootstrap admin's included),
 * deactivate/reactivate, reset passwords, grant or remove admin rights, and
 * give people the budgets you own. No hard delete by design —
 * deleting a user would cascade into every budget they created; deactivation
 * revokes access (existing tokens die at the next lookup) without destroying
 * history. The env-bootstrapped admin's credential belongs to ADMIN_PASSWORD,
 * so its row offers no reset.
 */
export function UsersPanel() {
  const { data: users = [], isLoading } = useUsers()
  const { data: me } = useCurrentUser()
  const createUser = useCreateUser()
  const updateUser = useUpdateUser()
  const { data: budgets = [] } = useBudgets()
  const currentBudgetId = useAppStore((s) => s.currentBudgetId)
  const {
    byBudget,
    isLoading: membersLoading,
    isError: membersFailed,
  } = useMembersOfBudgets(budgets.map((b) => b.id))
  const owned = ownedBudgets(budgets)
  // The dialog starts from the member lists as they are when it opens; a list
  // still loading or failed would show a budget as unticked when it isn't.
  const accessReady = !membersLoading && !membersFailed

  const [newEmail, setNewEmail] = useState('')
  const [newName, setNewName] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [resetTarget, setResetTarget] = useState<ManagedUser | null>(null)
  const [renameTarget, setRenameTarget] = useState<ManagedUser | null>(null)
  const [accessTarget, setAccessTarget] = useState<ManagedUser | null>(null)
  // null until a box is touched: the default follows the budget you are in,
  // so it is derived on each render rather than copied into state.
  const [pickedBudgets, setPickedBudgets] = useState<string[] | null>(null)
  const canUse = pickedBudgets ?? defaultNewPersonBudgets(budgets, currentBudgetId)

  function toggleNewBudget(id: string) {
    setPickedBudgets(canUse.includes(id) ? canUse.filter((b) => b !== id) : [...canUse, id])
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    try {
      await createUser.mutateAsync({
        email: newEmail.trim(),
        password: newPassword,
        display_name: newName.trim() || null,
        budget_ids: canUse,
      })
      toast.success(`Added ${newEmail.trim()}`)
      setNewEmail('')
      setNewName('')
      setNewPassword('')
      setPickedBudgets(null)
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Could not create the user'))
    }
  }

  async function handleToggleActive(user: ManagedUser) {
    if (user.is_active) {
      const ok = await confirmAsync({
        title: `Deactivate ${userLabel(user)}?`,
        message:
          'They will be signed out and unable to log in until reactivated. ' +
          'Their budgets and history are kept.',
        confirmLabel: 'Deactivate',
        destructive: true,
      })
      if (!ok) return
    }
    try {
      await updateUser.mutateAsync({ id: user.id, is_active: !user.is_active })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Could not update the user'))
    }
  }

  async function handleToggleAdmin(user: ManagedUser) {
    const who = userLabel(user)
    const ok = await confirmAsync(
      user.is_admin
        ? {
            title: `Remove admin rights from ${who}?`,
            message:
              'They keep their login and their budgets, but can no longer manage users, ' +
              'change system settings or run backups.',
            confirmLabel: 'Remove admin',
            destructive: true,
          }
        : {
            title: `Make ${who} an admin?`,
            message:
              'Admins can add and deactivate users, reset passwords, change system ' +
              'settings and run backups.',
            confirmLabel: 'Make admin',
          }
    )
    if (!ok) return
    try {
      await updateUser.mutateAsync({ id: user.id, is_admin: !user.is_admin })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Could not update the user'))
    }
  }

  if (isLoading) return <div className="users-panel__loading">Loading…</div>

  return (
    <div className="users-panel">
      <div className="users-panel__list">
        {users.map((u) => (
          <div
            key={u.id}
            className={`users-panel__row ${u.is_active ? '' : 'users-panel__row--inactive'}`}
          >
            <div className="users-panel__identity">
              <span className="users-panel__name">
                {userLabel(u)}
                {u.is_admin && (
                  <span className="users-panel__chip" title="Administrator">
                    <ShieldCheck size={11} /> admin
                  </span>
                )}
                {!u.is_active && (
                  <span className="users-panel__chip users-panel__chip--inactive">deactivated</span>
                )}
                {u.id === me?.id && <span className="users-panel__chip">you</span>}
              </span>
              {u.display_name && <span className="users-panel__email">{u.email}</span>}
              {!membersLoading && (
                <PersonBudgets
                  user={u}
                  line={budgetsLine(budgetsOf(u.id, budgets, byBudget), {
                    isActive: u.is_active,
                    membersFailed,
                  })}
                />
              )}
            </div>
            <div className="users-panel__actions">
              {u.id !== me?.id && u.is_active && owned.length > 0 && (
                <button
                  className="users-panel__btn"
                  onClick={() => setAccessTarget(u)}
                  disabled={!accessReady}
                  title={
                    accessReady
                      ? `Choose the budgets ${userLabel(u)} can use`
                      : membersFailed
                        ? "Who is on each budget couldn't be read"
                        : 'Reading who is on each budget…'
                  }
                >
                  <Wallet size={13} />
                  Budget access
                </button>
              )}
              {/* Everyone, the bootstrap admin and yourself included: the name
                  is what the assistant calls a person and how it tells whose
                  envelopes are whose, and it is not part of any credential. */}
              <button
                className="users-panel__btn"
                onClick={() => setRenameTarget(u)}
                title={`Change what ${userLabel(u)} is called`}
              >
                <Pencil size={13} />
                Rename
              </button>
              {u.is_env_admin ? (
                <span
                  className="users-panel__env-note"
                  title="This credential is set by the ADMIN_PASSWORD environment variable and re-synced at every boot"
                >
                  managed by ADMIN_PASSWORD
                </span>
              ) : (
                <button
                  className="users-panel__btn"
                  onClick={() => setResetTarget(u)}
                  title={`Reset ${u.email}'s password`}
                >
                  <KeyRound size={13} />
                  Reset password
                </button>
              )}
              {/* Offered exactly where the server will accept it. */}
              {u.can_change_admin && (
                <button className="users-panel__btn" onClick={() => void handleToggleAdmin(u)}>
                  {u.is_admin ? <ShieldOff size={13} /> : <ShieldCheck size={13} />}
                  {u.is_admin ? 'Remove admin' : 'Make admin'}
                </button>
              )}
              {u.id !== me?.id && (
                <button
                  className={`users-panel__btn ${u.is_active ? 'users-panel__btn--danger' : ''}`}
                  onClick={() => void handleToggleActive(u)}
                >
                  <UserX size={13} />
                  {u.is_active ? 'Deactivate' : 'Reactivate'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <form className="users-panel__add" onSubmit={handleAdd}>
        <div className="users-panel__add-fields">
          <input
            className="settings-input"
            type="email"
            placeholder="email@example.com"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            required
            autoComplete="off"
          />
          <input
            className="settings-input"
            type="text"
            placeholder="Display name (optional)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <input
            className="settings-input"
            type="password"
            placeholder="Initial password (min 8)"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            minLength={8}
            required
            autoComplete="new-password"
          />
        </div>
        {owned.length > 0 && (
          <fieldset className="users-panel__can-use">
            <legend className="users-panel__can-use-legend">Can use</legend>
            {owned.map((b) => (
              <label key={b.id} className="users-panel__check">
                <input
                  type="checkbox"
                  checked={canUse.includes(b.id)}
                  onChange={() => toggleNewBudget(b.id)}
                />
                {b.name}
              </label>
            ))}
          </fieldset>
        )}
        <button
          type="submit"
          className="settings-btn settings-btn--primary users-panel__add-btn"
          disabled={createUser.isPending || !newEmail.trim() || newPassword.length < 8}
        >
          <UserPlus size={14} />
          {createUser.isPending ? 'Adding…' : 'Add user'}
        </button>
      </form>

      {renameTarget && (
        <RenameDialog
          user={renameTarget}
          onClose={() => setRenameTarget(null)}
          onSubmit={async (displayName) => {
            try {
              await updateUser.mutateAsync({ id: renameTarget.id, display_name: displayName })
              toast.success(displayName ? `Now called ${displayName}` : 'Name removed')
              setRenameTarget(null)
            } catch (err: unknown) {
              toast.error(apiErrorMessage(err, 'Could not change the name'))
            }
          }}
          pending={updateUser.isPending}
        />
      )}

      {accessTarget && (
        <BudgetAccessDialog
          user={accessTarget}
          budgets={budgets}
          membersByBudget={byBudget}
          onClose={() => setAccessTarget(null)}
        />
      )}

      {resetTarget && (
        <ResetPasswordDialog
          user={resetTarget}
          onClose={() => setResetTarget(null)}
          onSubmit={async (password) => {
            try {
              await updateUser.mutateAsync({ id: resetTarget.id, password })
              toast.success(`Password reset for ${resetTarget.email}`)
              setResetTarget(null)
            } catch (err: unknown) {
              toast.error(apiErrorMessage(err, 'Could not reset the password'))
            }
          }}
          pending={updateUser.isPending}
        />
      )}
    </div>
  )
}

/** The budgets a person can open, a warning that they have none, or that it
 *  is not known. Only budgets the signed-in admin can see are listed. */
function PersonBudgets({ user, line }: { user: ManagedUser; line: BudgetsLine }) {
  return (
    <span className="users-panel__budgets">
      <span className="users-panel__budgets-label">Budgets</span>
      {line.kind === 'unknown' && (
        <span className="users-panel__budgets-unknown">Couldn't be read. Try again later.</span>
      )}
      {line.kind === 'none' &&
        (line.warn ? (
          <span className="users-panel__budgets-none">
            None yet. {userLabel(user)} will see an empty budget list.
          </span>
        ) : (
          <span className="users-panel__budgets-unknown">None</span>
        ))}
      {line.kind === 'some' &&
        line.budgets.map((b) => (
          <span key={b.id} className="users-panel__budget">
            {b.role === 'owner' ? `${b.name} · owner` : b.name}
          </span>
        ))}
    </span>
  )
}

function RenameDialog({
  user,
  onClose,
  onSubmit,
  pending,
}: {
  user: ManagedUser
  onClose: () => void
  onSubmit: (displayName: string) => void
  pending: boolean
}) {
  const [name, setName] = useState(user.display_name ?? '')
  return (
    <Dialog
      title="Rename"
      onClose={onClose}
      historyKey="rename-user"
      footer={
        <div className="dialog-actions">
          <div className="dialog-actions__end">
            <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              form="rename-user-form"
              className="dialog-btn dialog-btn--primary"
              disabled={pending}
            >
              {pending ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      }
    >
      <form
        id="rename-user-form"
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit(name.trim())
        }}
      >
        <p className="users-panel__dialog-desc">
          What <strong>{user.email}</strong> is called. The assistant uses this name for them, and
          treats envelopes and groups with their first name in the title as theirs.
        </p>
        <label className="dialog-form__field">
          <span>Display name</span>
          <input
            type="text"
            placeholder="Leave empty to go by the email"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            autoFocus
            autoComplete="off"
          />
        </label>
      </form>
    </Dialog>
  )
}

function ResetPasswordDialog({
  user,
  onClose,
  onSubmit,
  pending,
}: {
  user: ManagedUser
  onClose: () => void
  onSubmit: (password: string) => void
  pending: boolean
}) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  return (
    <Dialog
      title="Reset password"
      onClose={onClose}
      historyKey="reset-password"
      footer={
        <div className="dialog-actions">
          {error && <span className="dialog-form__error">{error}</span>}
          <div className="dialog-actions__end">
            <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              form="reset-password-form"
              className="dialog-btn dialog-btn--primary"
              disabled={pending}
            >
              {pending ? 'Saving…' : 'Set password'}
            </button>
          </div>
        </div>
      }
    >
      {/* noValidate: the length is checked on submit and said in the footer,
          like every other dialog, not in the browser's own bubble. */}
      <form
        id="reset-password-form"
        className="dialog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (password.length < 8) {
            setError('Use at least 8 characters')
            return
          }
          setError(null)
          onSubmit(password)
        }}
      >
        <p className="users-panel__dialog-desc">
          Set a new password for <strong>{userLabel(user)}</strong>. Tell them out-of-band; they can
          change it themselves afterwards in Settings → Account.
        </p>
        <label className="dialog-form__field">
          <span>New password</span>
          <input
            type="password"
            placeholder="At least 8 characters"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              setError(null)
            }}
            minLength={8}
            autoFocus
            autoComplete="new-password"
          />
        </label>
      </form>
    </Dialog>
  )
}
