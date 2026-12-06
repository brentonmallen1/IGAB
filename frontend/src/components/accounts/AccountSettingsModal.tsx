import { useEffect, useRef, useState } from 'react'
import { useAccounts, useUpdateAccount } from '../../api/accounts'
import { apiErrorMessage } from '../../api/client'
import { REFETCH_LABEL, useRefetchAccountWindow } from '../../hooks/useRefetchAccountWindow'
import {
  connectionLabel,
  useLinkSimpleFINAccount,
  useUnlinkSimpleFINAccount,
  useUpdateAccountSimpleFINSettings,
  useSimpleFINConnections,
  useSimpleFINRemoteAccounts,
} from '../../api/simplefin'
import { formatSyncAge } from '../simplefin/SyncStatusIcon'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { useFormatters } from '../../hooks/useFormatters'
import { AlertTriangle } from 'lucide-react'

import { useSyncHealth } from '../../api/syncLogs'
import { useAppStore } from '../../stores/appStore'
import { useAccountTypes } from '../../api/accountTypes'
import { BUILTIN_ACCOUNT_TYPES } from '../../constants/accountTypes'
import { AccountTypeInfoModal } from './AccountTypeInfoModal'
import { AccountTypeField } from './AccountTypeField'
import { CountsAsSavingsField } from './CountsAsSavingsField'
import { CountsTowardEmergencyFundField } from './CountsTowardEmergencyFundField'
import { savingsFlagsPayload, useSavingsFlags } from './useSavingsFlags'
import './AccountSettingsModal.css'
import { AccountNumbersSection } from './AccountNumbersSection'
import { CardEndingsSection } from './CardEndingsSection'
import { confirmAsync } from '../../stores/confirmStore'
import { closeAccountMessage } from './closeAccountMessage'
import { BUDGET_START_NOTE } from './budgetStartNote'
import { Button, CheckboxField, Field, Input, Select } from '../ui'

interface Props {
  accountId: string
  onClose: () => void
}

export function AccountSettingsModal({ accountId, onClose }: Props) {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  // Whether *this* account is the one whose bank link stopped resolving.
  const { data: syncHealth } = useSyncHealth(budgetId)
  const orphan = syncHealth?.orphaned_links.find((o) => o.account_id === account?.id)
  const { data: accounts } = useAccounts(budgetId, { includeClosed: true })
  const account = accounts?.find((a) => a.id === accountId)
  const { formatMoney } = useFormatters()

  const updateAccount = useUpdateAccount(budgetId ?? '')
  const { data: connections = [] } = useSimpleFINConnections(budgetId)
  // Listing a bank's accounts shows every one it offers, including ones never
  // brought into this budget, so the picker draws only from connections the
  // viewer connected or owns the budget of (served as `can_manage`).
  const manageable = connections.filter((c) => c.can_manage)
  const [pickedConnectionId, setPickedConnectionId] = useState<string | null>(null)
  const linkConnectionId = pickedConnectionId ?? manageable[0]?.id ?? null

  const [showLinkPicker, setShowLinkPicker] = useState(false)
  // Fetched from the moment the modal opens, not when the picker does: the
  // list is a live round trip to the SimpleFIN bridge, and a native select
  // whose options arrive while it is open closes itself — the picker used to
  // open empty, snap shut, and only show accounts on the second try.
  const {
    data: remoteAccounts = [],
    isFetching: remoteLoading,
    error: remoteError,
  } = useSimpleFINRemoteAccounts(account?.simplefin_account_id ? null : linkConnectionId)
  const link = useLinkSimpleFINAccount(accountId)
  const unlink = useUnlinkSimpleFINAccount(accountId)
  const refetch = useRefetchAccountWindow(accountId, budgetId)
  const updateSyncSettings = useUpdateAccountSimpleFINSettings(accountId)
  const [linkError, setLinkError] = useState<string | null>(null)

  const { data: typeRows } = useAccountTypes(budgetId)
  const typeOptions = typeRows ?? BUILTIN_ACCOUNT_TYPES

  const [name, setName] = useState(account?.name ?? '')
  const [accountType, setAccountType] = useState(account?.account_type ?? 'checking')
  const [onBudget, setOnBudget] = useState(account?.on_budget ?? true)
  const {
    countsAsSavings,
    countsTowardEmergencyFund,
    setCountsAsSavings,
    setCountsTowardEmergencyFund,
  } = useSavingsFlags({
    countsAsSavings: account?.counts_as_savings ?? true,
    countsTowardEmergencyFund: account?.counts_toward_emergency_fund ?? false,
  })
  const [note, setNote] = useState(account?.note ?? '')
  const [budgetStart, setBudgetStart] = useState(account?.budget_start_date ?? '')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [closeError, setCloseError] = useState<string | null>(null)
  const [showTypeInfo, setShowTypeInfo] = useState(false)

  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (account) {
      setName(account.name)
      setAccountType(account.account_type)
      setOnBudget(account.on_budget)
      setCountsAsSavings(account.counts_as_savings)
      setCountsTowardEmergencyFund(account.counts_toward_emergency_fund)
      setNote(account.note ?? '')
      setBudgetStart(account.budget_start_date ?? '')
    }
  }, [account, setCountsAsSavings, setCountsTowardEmergencyFund])

  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const classification = typeOptions.find((t) => t.key === accountType)?.classification

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setSaveError('Give the account a name')
      return
    }
    setSaveError(null)
    try {
      await updateAccount.mutateAsync({
        id: accountId,
        name: name.trim(),
        account_type: accountType,
        on_budget: onBudget,
        ...savingsFlagsPayload(
          { countsAsSavings, countsTowardEmergencyFund },
          { onBudget, classification }
        ),
        note: note.trim() || null,
        // Empty clears it: null means "treat all history as budgeted",
        // which is what an account that was never asked does.
        budget_start_date: budgetStart || null,
      })
      onClose()
    } catch {
      setSaveError('Failed to save — please try again')
    }
  }

  async function handleToggleClosed() {
    if (!account) return
    setCloseError(null)
    const action = account.is_closed ? 'reopen' : 'close'
    // Closing moves no money, and on an account still holding some that is
    // worth saying out loud — quietly hiding it would read as the balance, the
    // debt or the reserve vanishing. The rule lives in closeAccountMessage so
    // it can be read and tested without opening a modal; null means closing is
    // only tidying and there is nothing to warn about.
    const warning = closeAccountMessage(account, formatMoney)
    const ok = await confirmAsync({
      title: `${action === 'close' ? 'Close' : 'Reopen'} this account?`,
      confirmLabel: action === 'close' ? 'Close account' : 'Reopen account',
      ...(action === 'close' && warning ? { message: warning } : {}),
    })
    if (!ok) return
    try {
      await updateAccount.mutateAsync({ id: accountId, is_closed: !account.is_closed })
      onClose()
    } catch {
      setCloseError(`Failed to ${action} account — please try again`)
    }
  }

  async function handleLink(remoteId: string, connectionId: string) {
    const selected = remoteAccounts.find((ra) => ra.id === remoteId)
    setLinkError(null)
    try {
      await link.mutateAsync({ id: remoteId, name: selected?.name ?? null, connectionId })
      setShowLinkPicker(false)
    } catch {
      setLinkError('Failed to link — please try again')
    }
  }

  async function handleUnlink() {
    const ok = await confirmAsync({
      title: 'Unlink this account from SimpleFIN?',
      message: 'Synced transactions will remain.',
      confirmLabel: 'Unlink',
      destructive: true,
    })
    if (!ok) return
    await unlink.mutate()
  }

  if (!account) return null

  const isLinked = !!account.simplefin_account_id
  // The suggestion is an account of the feed the orphan was judged against.
  const orphanConnectionId = orphan?.connection_id ?? account.simplefin_connection_id

  return (
    <>
      <Dialog
        title="Account Settings"
        onClose={onClose}
        historyKey="account-settings"
        width="lg"
        footer={
          <div className="dialog-actions">
            <Button
              variant="danger"
              onClick={handleToggleClosed}
              disabled={updateAccount.isPending}
            >
              {account.is_closed ? 'Reopen Account' : 'Close Account'}
            </Button>
            {(saveError || closeError) && (
              <span className="dialog-form__error">{saveError ?? closeError}</span>
            )}
            <div className="dialog-actions__end">
              <Button onClick={onClose}>Cancel</Button>
              <Button
                busy={updateAccount.isPending}
                type="submit"
                form="acct-settings-form"
                variant="primary"
              >
                Save
              </Button>
            </div>
          </div>
        }
      >
        <form id="acct-settings-form" className="dialog-form" onSubmit={handleSave}>
          {/* What the account is, and the numbers that identify it, are the
              main column; how the budget counts it and the bank link are
              settings, beside them. */}
          <DialogColumns
            aside={
              <>
                <DialogSection
                  title="Budgeting"
                  description="Whether this account’s money is in your envelopes, and from when."
                >
                  <CheckboxField
                    label="On budget"
                    checked={onBudget}
                    onCheckedChange={(checked) => setOnBudget(checked)}
                  />
                  <CountsAsSavingsField
                    onBudget={onBudget}
                    classification={classification}
                    checked={countsAsSavings}
                    onChange={setCountsAsSavings}
                  />
                  <CountsTowardEmergencyFundField
                    onBudget={onBudget}
                    classification={classification}
                    countsAsSavings={countsAsSavings}
                    checked={countsTowardEmergencyFund}
                    onChange={setCountsTowardEmergencyFund}
                  />
                  {/* The answer to "my card came in with three months of history
                      and now everything is red". That spending predates the
                      budget: it is opening debt, not overspending to cover. The
                      hint sits outside the label so it is not part of the name. */}
                  <Field
                    label="Budget starts"
                    hint={
                      budgetStart
                        ? BUDGET_START_NOTE
                        : 'Leave empty to treat this account’s whole history as part of your budget. ' +
                          'Set a date when an account arrives with history from before you tracked it.'
                    }
                  >
                    <Input
                      type="date"
                      value={budgetStart}
                      onChange={(e) => setBudgetStart(e.target.value)}
                    />
                  </Field>
                </DialogSection>

                {connections.length > 0 && (
                  <DialogSection title="SimpleFIN sync">
                    {isLinked ? (
                      <div className="acct-modal__sf-linked">
                        {orphan && (
                          /* The bank reissued this account's id, so the link still
                             looks fine and imports nothing. One button, because the
                             alternative is matching bank strings by eye in a list
                             of twenty. */
                          <div className="acct-modal__sf-orphan">
                            <AlertTriangle size={13} />
                            <div>
                              <strong>This link no longer resolves.</strong> The bank stopped
                              offering <code>{account.simplefin_account_id}</code>, so nothing has
                              imported since.
                              {orphan.suggested_feed_id && orphanConnectionId && (
                                <>
                                  {' '}
                                  <Button
                                    busy={link.isPending}
                                    onClick={() =>
                                      handleLink(
                                        orphan.suggested_feed_id as string,
                                        orphanConnectionId
                                      )
                                    }
                                  >
                                    {`Relink to ${orphan.suggested_feed_name ?? orphan.suggested_feed_id}`}
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                        )}
                        <div className="acct-modal__sf-name">
                          <span className="acct-modal__sf-badge">Linked</span>
                          {account.simplefin_account_name ?? account.simplefin_account_id}
                        </div>
                        <div className="acct-modal__sf-meta">
                          {formatSyncAge(account.last_simplefin_sync_at ?? null)}
                        </div>
                        <CheckboxField
                          label="Sync enabled"
                          checked={account.simplefin_sync_enabled ?? true}
                          onCheckedChange={(checked) => updateSyncSettings.mutate(checked)}
                        />
                        {/* The recovery after a gap. A sync only asks the bank for
                            the days since it last served this account; after the
                            bank re-linked, or when the balance here is off from
                            the bank's, the missing days are behind that. Safe any
                            time: rows already here re-stamp or skip, and only
                            what is missing imports. */}
                        <Button
                          className="acct-modal__start"
                          onClick={refetch.run}
                          busy={refetch.isPending}
                        >
                          {REFETCH_LABEL}
                        </Button>
                        <p className="dialog-form__hint">
                          For after your bank re-linked this account, or when the balance here is
                          off from what the bank reports. Nothing already here is duplicated.
                        </p>
                        <Button
                          variant="danger"
                          className="acct-modal__start"
                          onClick={handleUnlink}
                          disabled={unlink.isPending}
                        >
                          Disconnect
                        </Button>
                      </div>
                    ) : (
                      <div className="acct-modal__sf-unlinked">
                        <span className="acct-modal__sf-none">Not linked to SimpleFIN</span>
                        {manageable.length === 0 ? (
                          <p className="dialog-form__hint">
                            Only the person who connected the bank, or an owner of this budget, can
                            link an account to it.
                          </p>
                        ) : !showLinkPicker ? (
                          <Button
                            className="acct-modal__start"
                            onClick={() => setShowLinkPicker(true)}
                          >
                            Link account…
                          </Button>
                        ) : (
                          <div className="acct-modal__sf-picker">
                            {manageable.length > 1 && (
                              <Select
                                aria-label="Bank connection"
                                value={linkConnectionId ?? ''}
                                disabled={link.isPending}
                                onChange={(e) => setPickedConnectionId(e.target.value)}
                              >
                                {manageable.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {connectionLabel(connections.indexOf(c))}
                                  </option>
                                ))}
                              </Select>
                            )}
                            <Select
                              key={linkConnectionId ?? ''}
                              aria-label="Bank account"
                              defaultValue=""
                              disabled={link.isPending || remoteLoading}
                              onChange={(e) =>
                                e.target.value &&
                                linkConnectionId &&
                                handleLink(e.target.value, linkConnectionId)
                              }
                            >
                              <option value="">
                                {link.isPending
                                  ? 'Linking…'
                                  : remoteLoading
                                    ? 'Loading accounts…'
                                    : 'Select account…'}
                              </option>
                              {remoteAccounts.map((ra) => (
                                <option key={ra.id} value={ra.id}>
                                  {ra.name ?? ra.id}
                                </option>
                              ))}
                            </Select>
                            <Button
                              onClick={() => {
                                setShowLinkPicker(false)
                                setLinkError(null)
                              }}
                            >
                              Cancel
                            </Button>
                            {(linkError || remoteError) && (
                              <span className="dialog-form__error acct-modal__sf-error">
                                {linkError ??
                                  apiErrorMessage(
                                    remoteError,
                                    'Could not list the bank’s accounts — try again in a moment'
                                  )}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </DialogSection>
                )}
              </>
            }
          >
            <DialogSection title="Account">
              <Field label="Name">
                <Input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <AccountTypeField
                value={accountType}
                options={typeOptions}
                onChange={(key) => {
                  setAccountType(key)
                  // A different type brings its own default for the flag, as on
                  // the New Account form. Saving is still the only thing that
                  // changes the account.
                  const picked = typeOptions.find((t) => t.key === key)
                  if (picked) setCountsAsSavings(picked.default_counts_as_savings)
                }}
                onHelp={() => setShowTypeInfo(true)}
              />
              <Field label="Note">
                <Input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional note…"
                />
              </Field>
            </DialogSection>

            <DialogSection
              title="Numbers and cards"
              description="For filling in a bank form, and for telling which account a receipt was paid from."
            >
              <AccountNumbersSection
                account={account}
                onSave={(patch) => updateAccount.mutateAsync({ id: accountId, ...patch })}
              />
              {budgetId && <CardEndingsSection budgetId={budgetId} accountId={accountId} />}
            </DialogSection>
          </DialogColumns>
        </form>
      </Dialog>
      {showTypeInfo && (
        <AccountTypeInfoModal
          types={typeRows}
          budgetId={budgetId}
          onClose={() => setShowTypeInfo(false)}
        />
      )}
    </>
  )
}
