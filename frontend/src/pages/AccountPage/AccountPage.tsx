import { useCallback, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Copy, Pencil, Upload } from 'lucide-react'
import toast from 'react-hot-toast'
import { useShallow } from 'zustand/react/shallow'
import { CsvImportDialog } from '../../components/imports/CsvImportDialog/CsvImportDialog'
import { TransactionTable } from '../../components/transactions/TransactionTable/TransactionTable'
import { registerPayAction } from '../../components/transactions/TransactionTable/payButton'
import { registerToggles } from '../../components/transactions/TransactionTable/registerToggles'
import { ReconcileModal } from '../../components/accounts/ReconcileModal'
import { ReconcileStatusBar } from '../../components/accounts/ReconcileStatusBar'
import { MoreMenu } from '../../components/common/MoreMenu/MoreMenu'
import { PendingReviewBanner } from '../../components/accounts/PendingReviewBanner'
import { REVIEW_SEARCH } from '../../components/accounts/pendingReview'
import { AccountSettingsModal } from '../../components/accounts/AccountSettingsModal'
import { CardPaymentModal } from '../../components/accounts/CardPaymentModal'
import { LiabilityTermsHeader } from '../../components/liabilities/LiabilityTermsHeader'
import { LiabilitySettingsModal } from '../../components/liabilities/LiabilitySettingsModal'
import { MatchReviewModal } from '../../components/simplefin/MatchReviewModal'
import { FindDuplicatesDialog } from '../../components/accounts/FindDuplicatesDialog'
import {
  keepAllSeparateQuestion,
  scanSince,
  scopePhrase,
  type DuplicateScanScope,
} from '../../components/accounts/duplicateScan'
import { today } from '../../utils/dates'
import { useUndoToast } from '../../utils/toastUndo'
import { confirmAsync } from '../../stores/confirmStore'
import { useAccounts, useScanDuplicates } from '../../api/accounts'
import { useLiabilities } from '../../api/liabilities'
import { usePendingReviewCountForAccount } from '../../api/transactions'
import { usePendingMatchesForAccount, useRejectAllMatches } from '../../api/simplefin'
import { useAppStore } from '../../stores/appStore'
import { useSyncAccount } from '../../hooks/useSyncAccount'
import { useSyncFaults } from '../../hooks/useSyncFaults'
import { SIMPLEFIN_SETTINGS_HREF } from '../SettingsPage/settingsSections'
import { useUIStore } from '../../stores/uiStore'
import { useFormatters } from '../../hooks/useFormatters'
import { resolveHeaderCollapsed } from './headerCollapse'
import { AccountHeader } from './AccountHeader'
import { AccountStatusPills, BankDriftLine, PendingLine } from './AccountFacts'
import { AccountPhoneHeader } from './AccountPhoneHeader'
import { AccountToolsSheet } from './AccountToolsSheet'
import { AccountNoticesSheet } from './AccountNoticesSheet'
import { LINK_NOTICE_ACTION, accountNotices, duplicatesPhrase } from './accountNotices'
import { bankDriftNotice } from './bankDriftNotice'
import './AccountPage.css'
import { Banner, Button, IconButton, PageHeader } from '../../components/ui'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { useRefetchAccountWindow } from '../../hooks/useRefetchAccountWindow'
import { reconcileAvailability } from '../../utils/reconcileAvailability'

export function AccountPage() {
  const { formatMoney, formatDate, formatDateTime } = useFormatters()
  const isMobile = useIsMobile()
  const { accountId } = useParams<{ accountId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const highlightId = searchParams.get('highlight')
  const budgetId = useAppStore((s) => s.currentBudgetId)

  const clearHighlight = useCallback(() => {
    if (highlightId) {
      setSearchParams(
        (prev) => {
          prev.delete('highlight')
          return prev
        },
        { replace: true }
      )
    }
  }, [highlightId, setSearchParams])
  const { data: accounts } = useAccounts(budgetId)

  const account = accounts?.find((a) => a.id === accountId)
  const {
    isReconciling,
    reconcileAccountId,
    reconcileStatementBalance,
    startReconciliation,
    cancelReconciliation,
    setTransactionSearch,
  } = useUIStore()
  const sync = useSyncAccount(budgetId)
  const syncFaults = useSyncFaults(budgetId)
  const navigate = useNavigate()
  const refetchWindow = useRefetchAccountWindow(accountId, budgetId)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const activeModal = useUIStore((s) => s.activeModal)
  const openModal = useUIStore((s) => s.openModal)
  const closeModal = useUIStore((s) => s.closeModal)
  const { data: liabilities = [] } = useLiabilities(budgetId)
  // This account's, not the budget's: the banner sits on one register.
  const { data: pendingMatches = [] } = usePendingMatchesForAccount(accountId ?? null)
  // The banner's own query (react-query shares it): the phone's notice pill
  // counts what the desktop banner counts.
  const { data: reviewCounts } = usePendingReviewCountForAccount(accountId ?? null)
  const [showMatchModal, setShowMatchModal] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [noticesOpen, setNoticesOpen] = useState(false)
  const scanDuplicates = useScanDuplicates()
  const [showScanDialog, setShowScanDialog] = useState(false)
  const scanScope = useUIStore((s) => s.duplicateScanScope)
  const setScanScope = useUIStore((s) => s.setDuplicateScanScope)
  // The scan lived at the bottom of the Edit account dialog, where nobody
  // found it; the page said nothing about duplicates until some were pending.
  // It asks how far to look first (FindDuplicatesDialog): unasked, it paired
  // the account's whole history with itself.
  const handleScanDuplicates = async (scope: DuplicateScanScope) => {
    if (!accountId) return
    setScanScope(scope)
    try {
      const { created } = await scanDuplicates.mutateAsync({
        accountId,
        since: scanSince(scope.lookbackDays, today()),
        includeReconciled: scope.includeReconciled,
      })
      setShowScanDialog(false)
      if (created === 0) {
        toast.success(`No new possible duplicates ${scopePhrase(scope)}`)
      } else {
        setShowMatchModal(true)
      }
    } catch {
      toast.error('The duplicate scan failed')
    }
  }
  // The way out of a queue that is all false alarms: every open pair kept
  // separate in one change, with the Undo on the toast reopening exactly
  // those. Answering them one at a time was the only way before, and an
  // unanswered pair holds the account's reconciliation back.
  const rejectAllMatches = useRejectAllMatches(accountId ?? null)
  const notifyUndoable = useUndoToast(accountId)
  const handleKeepAllSeparate = async () => {
    const question = keepAllSeparateQuestion(pendingMatches.length)
    if (question && !(await confirmAsync(question))) return
    try {
      const { rejected, batch_id } = await rejectAllMatches.mutateAsync()
      setShowMatchModal(false)
      notifyUndoable(
        rejected === 1 ? 'Kept 1 pair separate' : `Kept ${rejected} pairs separate`,
        batch_id ? { batch: batch_id } : null
      )
    } catch {
      toast.error('Could not keep these separate')
    }
  }
  const [showCsvImport, setShowCsvImport] = useState(false)
  const registerToggleState = useUIStore(
    useShallow((s) => ({
      showSplitLines: s.showSplitLines,
      setShowSplitLines: s.setShowSplitLines,
      showRunningBalance: s.showRunningBalance,
      setShowRunningBalance: s.setShowRunningBalance,
    }))
  )
  const storedHeaderCollapsed = useUIStore((s) => s.accountHeaderCollapsed)
  const setHeaderCollapsed = useUIStore((s) => s.setAccountHeaderCollapsed)

  // The modal asks the opening question; once a statement balance is set the
  // floating bar takes over and tracks the difference live.
  const isReconcilingHere = isReconciling && reconcileAccountId === accountId
  const showReconcileModal = isReconcilingHere && reconcileStatementBalance === null
  const showReconcileBar = isReconcilingHere && reconcileStatementBalance !== null
  // One rule, two inputs — see headerCollapse.ts. Derived rather than
  // stored, so finishing a reconcile restores whatever the person had chosen
  // without anything having to remember it. Desktop only: a phone has no fold.
  const headerCollapsed = resolveHeaderCollapsed(storedHeaderCollapsed, isReconcilingHere)

  async function handleSync() {
    if (!account) return
    setSyncMsg(null)
    // The same line, and the same toast, as the sidebar's and the Accounts
    // page's sync: one hook (useSyncAccount).
    setSyncMsg(await sync.run(account))
  }

  if (!budgetId || !accountId) {
    return <div className="account-page__not-found">No account selected.</div>
  }

  if (!account) {
    return (
      <div className="account-page">
        <div className="account-page__not-found">Loading account…</div>
      </div>
    )
  }

  const isConnected = Boolean(account.simplefin_account_id && account.simplefin_sync_enabled)
  const payAction = registerPayAction(accounts ?? [], accountId)
  const showUnreconciled = () => setTransactionSearch('is: unreconciled')
  // One answer for the header button, the phone button and the Tools row.
  const reconcile = reconcileAvailability(account)

  // The bank's own figure, written every sync. Said only when it disagrees
  // with the cleared balance — agreement is the normal state and needs no
  // line. Every figure here is served, including WHY the two differ and
  // whether the sync calls it a fault: the sync decides both on the same
  // rule, and a page that decided for itself would be free to disagree with
  // the sync badge.
  //
  // The wording is the fix. One sentence used to serve all three causes, and
  // it named the one that means missing rows — so a ledger running AHEAD of a
  // lagging feed (ticking a hold cleared that the bank's site already shows
  // posted) told the user to refetch 90 days and find nothing. See
  // ./bankDriftNotice.ts.
  const driftNotice =
    account.simplefin_balance !== null && account.bank_drift !== null
      ? bankDriftNotice(
          {
            reported: account.simplefin_balance,
            drift: account.bank_drift,
            unexplained: account.bank_drift_unexplained ?? account.bank_drift,
            unposted: account.bank_unposted_cleared ?? 0,
            inReview: account.bank_in_review ?? 0,
            reason: account.bank_drift_reason ?? 'unexplained',
            isFault: account.bank_drift_is_fault,
            asOf: account.simplefin_balance_date
              ? formatDateTime(account.simplefin_balance_date)
              : null,
            reconciled: account.last_reconciled_at !== null,
            persists: account.bank_drift_persists,
          },
          formatMoney
        )
      : null

  // What the bank line's refetch button runs — the same action the settings
  // dialog offers, shown here only when the sentence says rows never came.
  const bankRefetch =
    isConnected && refetchWindow.available
      ? { run: refetchWindow.run, isPending: refetchWindow.isPending }
      : null

  // What the phone's notice pill stands for. While reconciling the review
  // banner steps aside; so does its notice.
  const notices = accountNotices({
    review: isReconcilingHere ? null : reviewCounts,
    duplicates: pendingMatches.length,
    drift: driftNotice,
    syncFault: syncFaults.get(accountId) ?? null,
  })
  // A link fault's fix, for the phone's sheet and the desktop banner alike.
  const openBankSettings = () => navigate(SIMPLEFIN_SETTINGS_HREF)
  const editAccount = () => openModal('account', accountId)
  const linkNotice = notices.find((n) => n.kind === 'signin' || n.kind === 'link')

  // A debt account has APR and a minimum payment whether or not anyone has
  // entered them, so the page has a place for them either way. Cards get the
  // same header loans do — one pattern, no "add your APR" banner. On a phone
  // it moves into Tools: it never folded, and it was the card page's tallest
  // band.
  const terms =
    account.classification === 'liability' ? (
      <LiabilityTermsHeader budgetId={budgetId} accountId={accountId} isLoan={!account.on_budget} />
    ) : null

  return (
    <div className="account-page">
      {isMobile ? (
        <>
          {/* The name and the back chevron, portalled into the app bar. No
              meta: on a phone the pills live in Tools, so PageHeader draws no
              band of its own here. */}
          <PageHeader title={account.name} back />
          <AccountPhoneHeader
            balance={account.balance}
            clearedBalance={account.cleared_balance}
            formatMoney={formatMoney}
            notices={notices}
            // A debt account's main action is its payment; Reconcile moves
            // into Tools there. Everywhere else Reconcile is the button.
            primary={
              payAction
                ? {
                    label: payAction.shortLabel,
                    onClick: () => openModal('card-payment', accountId),
                  }
                : {
                    label: 'Reconcile',
                    onClick: () => startReconciliation(accountId),
                    disabled: isReconcilingHere || !reconcile.available,
                  }
            }
            onOpenTools={() => setToolsOpen(true)}
            onOpenNotices={() => setNoticesOpen(true)}
          />
          <AccountToolsSheet
            open={toolsOpen}
            onClose={() => setToolsOpen(false)}
            account={account}
            isConnected={isConnected}
            formatMoney={formatMoney}
            formatDate={formatDate}
            drift={driftNotice}
            refetch={bankRefetch}
            terms={terms}
            onShowUnreconciled={showUnreconciled}
            onSync={isConnected ? () => void handleSync() : null}
            syncing={sync.isPending}
            onImport={() => setShowCsvImport(true)}
            onScanDuplicates={() => setShowScanDialog(true)}
            scanning={scanDuplicates.isPending}
            onEdit={() => openModal('account', accountId)}
            onReconcile={
              payAction && !isReconcilingHere && reconcile.available
                ? () => startReconciliation(accountId)
                : null
            }
            toggles={registerToggles(registerToggleState, false)}
          />
          <AccountNoticesSheet
            open={noticesOpen}
            onClose={() => setNoticesOpen(false)}
            notices={notices}
            onReviewDuplicates={() => setShowMatchModal(true)}
            onViewReview={() => setTransactionSearch(REVIEW_SEARCH)}
            onOpenBankSettings={openBankSettings}
            onEditAccount={editAccount}
          />
        </>
      ) : (
        <AccountHeader
          name={account.name}
          balance={account.balance}
          clearedBalance={account.cleared_balance}
          unclearedBalance={account.uncleared_balance}
          formatMoney={formatMoney}
          collapsed={headerCollapsed}
          onToggle={() => setHeaderCollapsed(!headerCollapsed)}
          pills={
            <AccountStatusPills
              account={account}
              isConnected={isConnected}
              formatDate={formatDate}
              onShowUnreconciled={showUnreconciled}
            />
          }
          details={
            <>
              <PendingLine
                amount={account.pending_balance}
                formatted={formatMoney(account.pending_balance)}
              />
              <BankDriftLine notice={driftNotice} refetch={bankRefetch} />
            </>
          }
          actions={
            <>
              {syncMsg && <span className="account-page__sync-msg">{syncMsg}</span>}
              <IconButton
                variant="secondary"
                label="Edit account"
                icon={<Pencil />}
                onClick={() => openModal('account', accountId)}
              />
              {/* The file a bank exports IS this account's transactions, so
                  the import belongs here rather than on a page that has to
                  ask which account you meant. */}
              <IconButton
                variant="secondary"
                label="Import transactions from CSV"
                icon={<Upload />}
                onClick={() => setShowCsvImport(true)}
              />
              <IconButton
                variant="secondary"
                label="Find possible duplicates"
                icon={<Copy />}
                busy={scanDuplicates.isPending}
                onClick={() => setShowScanDialog(true)}
              />
              {isConnected && (
                <Button onClick={handleSync} busy={sync.isPending}>
                  {sync.isPending ? 'Syncing…' : 'Sync'}
                </Button>
              )}
              <Button
                variant="primary"
                onClick={() => startReconciliation(accountId)}
                disabled={isReconcilingHere || !reconcile.available}
                title={
                  isReconcilingHere
                    ? 'Reconciling now: finish or cancel below'
                    : reconcile.available
                      ? undefined
                      : reconcile.reason
                }
              >
                Reconcile
              </Button>
            </>
          }
        />
      )}

      {showReconcileModal && (
        <ReconcileModal
          accountId={accountId}
          accountName={account.name}
          onReviewDuplicates={() => {
            // Settle first, then reconcile: the question the modal asks is
            // about a balance the open pairs make too large.
            cancelReconciliation()
            setShowMatchModal(true)
          }}
        />
      )}

      {showCsvImport && (
        <CsvImportDialog
          budgetId={budgetId}
          accountId={accountId}
          accountName={account.name}
          onClose={() => setShowCsvImport(false)}
        />
      )}

      {showReconcileBar && (
        <ReconcileStatusBar
          budgetId={budgetId}
          accountId={accountId}
          onReviewDuplicates={() => setShowMatchModal(true)}
        />
      )}

      {/* Everything the page wants to say before the register, as one stack
          with one rhythm — terms, a review count, possible duplicates. On a
          phone all three live behind the header row instead (the notice pill
          and Tools), so nothing stacks above the register there. */}
      {!isMobile && (
        <div className="account-page__notices">
          {terms}
          <div className="account-page__banners">
            {linkNotice && (
              <Banner
                tone="warning"
                title={linkNotice.title}
                actions={
                  <Button
                    size="sm"
                    onClick={linkNotice.kind === 'signin' ? openBankSettings : editAccount}
                  >
                    {LINK_NOTICE_ACTION[linkNotice.kind === 'signin' ? 'signin' : 'link']}
                  </Button>
                }
              >
                {linkNotice.detail}
              </Banner>
            )}
            {/* Before the review count: merging a pair can take a row off
                that list, so this one is answered first. */}
            {pendingMatches.length > 0 && (
              <Banner
                tone="warning"
                solid
                actions={
                  <>
                    <Button variant="barPrimary" size="sm" onClick={() => setShowMatchModal(true)}>
                      Review
                    </Button>
                    {/* Not a way to hide the banner: an open pair holds the
                      reconciliation back, so the only honest dismissal is an
                      answer. This gives all of them the same one, behind a
                      second click because it is easy to press by mistake. */}
                    <MoreMenu
                      label="More answers"
                      variant="bar"
                      size="sm"
                      busy={rejectAllMatches.isPending}
                      items={[
                        {
                          id: 'keep-all',
                          label:
                            pendingMatches.length === 1 ? 'Not a duplicate' : 'None are duplicates',
                        },
                      ]}
                      onSelect={() => void handleKeepAllSeparate()}
                    />
                  </>
                }
              >
                {duplicatesPhrase(pendingMatches.length)} found — may match a manually entered
                transaction.
              </Banner>
            )}

            {!isReconcilingHere && (
              <PendingReviewBanner
                budgetId={budgetId}
                accountId={accountId}
                onView={setTransactionSearch}
              />
            )}
          </div>
        </div>
      )}

      {showMatchModal && pendingMatches.length > 0 && (
        <MatchReviewModal
          matches={pendingMatches}
          budgetId={budgetId}
          onClose={() => setShowMatchModal(false)}
          onKeepAllSeparate={() => void handleKeepAllSeparate()}
          keepingAllSeparate={rejectAllMatches.isPending}
        />
      )}

      {showScanDialog && (
        <FindDuplicatesDialog
          accountName={account.name}
          initial={scanScope}
          onScan={(scope) => void handleScanDuplicates(scope)}
          onClose={() => setShowScanDialog(false)}
          isPending={scanDuplicates.isPending}
        />
      )}

      <div className="account-page__body">
        <TransactionTable
          accountId={accountId}
          budgetId={budgetId}
          highlightId={highlightId}
          onInteraction={clearHighlight}
        />
      </div>

      {activeModal?.kind === 'account' && activeModal.editingId && (
        <AccountSettingsModal accountId={activeModal.editingId} onClose={closeModal} />
      )}

      {activeModal?.kind === 'card-payment' && activeModal.editingId && (
        <CardPaymentModal
          budgetId={budgetId}
          accountId={activeModal.editingId}
          onClose={closeModal}
        />
      )}

      {activeModal?.kind === 'liability' && activeModal.editingId && (
        <LiabilitySettingsModal
          budgetId={budgetId}
          liability={liabilities.find((l) => l.id === activeModal.editingId) ?? null}
          onClose={closeModal}
        />
      )}
    </div>
  )
}
