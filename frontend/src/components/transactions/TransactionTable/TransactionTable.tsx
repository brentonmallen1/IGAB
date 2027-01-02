import { Button, Checkbox } from '../../ui'
import { useMemo, useRef, useEffect, useLayoutEffect, useState, useCallback, memo } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronUp, ChevronDown, Info, Link2, GitMerge, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import {
  useInfiniteRegister,
  usePayees,
  useBulkUpdateCleared,
  useBulkCategorize,
  useBulkDeleteTransactions,
  useCreateTransaction,
  useBulkApprove,
  useMergeTransactions,
  usePendingReviewCountForAccount,
  usePendingReviewCount,
  useSplitLinesFor,
} from '../../../api/transactions'
import { useCheckAttachments } from '../../../api/attachments'
import { useAIJobForTransaction } from '../../../api/aiJobs'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { useAccounts } from '../../../api/accounts'
import { useUIStore, type TransactionSortColumn } from '../../../stores/uiStore'
import { useTransactionEditStore } from '../../../stores/transactionEditStore'
import { TransactionRow } from '../TransactionRow/TransactionRow'
import { TransactionEditor } from '../TransactionEditor/TransactionEditor'
import { SplitTransactionEditor } from '../SplitTransactionEditor/SplitTransactionEditor'
import { SplitLineRows } from './SplitLineRows'
import { ScheduledTransactionEditor } from '../../scheduled/ScheduledTransactionEditor'
import {
  useScheduledTransactionsByAccount,
  useEnterScheduledTransaction,
  useSkipScheduledTransaction,
} from '../../../api/scheduledTransactions'
import { SelectionActionBar } from '../SelectionActionBar/SelectionActionBar'
import { MakeTransferDialog } from '../MakeTransferDialog/MakeTransferDialog'
import { mayBecomeTransfer } from '../transferConversion'
import { mayOfferMerge } from '../mergeEligibility'
import { apiErrorMessage } from '../../../api/client'
import { MergePreviewModal } from '../MergePreviewModal/MergePreviewModal'
import { MatchReviewModal } from '../../simplefin/MatchReviewModal'
import { SearchFilterChips } from '../SearchFilterChips/SearchFilterChips'
import { RegisterToolbar } from './RegisterToolbar'
import { registerToggles } from './registerToggles'
import { AttachmentsDrawer } from './AttachmentsDrawer'
import { ScheduledRow } from '../../scheduled/ScheduledRow/ScheduledRow'
import { Collapsible } from '../../common/Collapsible/Collapsible'
import { parseTransactionSearch } from '../../../utils/searchParser'

/** Stable empty map: a fresh `new Map()` per render would defeat the memo. */
const EMPTY_ACCOUNT_MAP = new Map<string, string>()
import { useUndoToast } from '../../../utils/toastUndo'
import { usePendingMatchesForRegister, useRejectMatch } from '../../../api/simplefin'
import { buildRowItems, indexMatches, type RowItem } from './matchPairs'
import { useShortcut } from '../../../hooks/useShortcut'
import { SHORTCUTS } from '../../../keyboard/shortcuts'
import { today } from '../../../utils/dates'
import { sumAmounts } from '../../../utils/money'
import { transactionDisplayPayee } from '../../../utils/transferDisplay'
import type { ClearedStatus, MergeKeep, ScheduledTransaction, Transaction } from '../../../types'
import { filingCategoryOptions } from '../../../utils/categoryPickers'
import { withHints } from '../../../utils/categoryHints'
import { useCategoryAvailable } from '../../../hooks/useCategoryAvailable'
import { selectionMonth } from './selectionMonth'
import { categoryDisplay, categoryNames } from '../../../utils/categoryLabels'
import { useCategoryLabels } from '../../../hooks/useCategoryLabels'
import { countsAsPendingReview, inReviewSection, nextHeldForReview } from './reviewSection'
import {
  compareByDateDesc,
  compareByRegisterOrder,
  ledgerNeedsMore,
  nextTransactionSort,
  registerView,
  withinLedgerFrontier,
} from './registerOrder'
import { registerPayAction } from './payButton'
import { selectAllStep } from './selectAll'
import { isWholeRow, mayActOnAsRow, mayActOnInBulk } from './bulkActionable'
import { hasBankRecord } from '../../../utils/bankRecord'
import {
  sectionOpen,
  shouldDropSearch,
  shouldPageForHighlight,
  shouldScrollToHighlight,
  shouldSelectOnArrival,
  upcomingOpen,
} from './highlightReveal'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useDeselectOnOutsidePointer } from '../../../hooks/useDeselectOnOutsidePointer'
import { keepsSelection } from '../../../utils/keepsSelection'
import './TransactionTable.css'
import { Surface } from '../../common/Surface'
import { accountNameMap, openAccounts } from '../../../utils/accountLists'

interface Props {
  /** null renders the all-accounts register for the whole budget */
  accountId: string | null
  budgetId: string
  highlightId?: string | null
  onInteraction?: () => void
}

type SortColumn = 'date' | 'account' | 'payee' | 'category' | 'memo' | 'amount'

const HEADER_COLS: { key: SortColumn; label: string }[] = [
  { key: 'date', label: 'Date' },
  { key: 'payee', label: 'Payee' },
  { key: 'category', label: 'Category' },
  { key: 'memo', label: 'Memo' },
]

const ALL_ACCOUNTS_HEADER_COLS: { key: SortColumn; label: string }[] = [
  { key: 'date', label: 'Date' },
  { key: 'account', label: 'Account' },
  { key: 'payee', label: 'Payee' },
  { key: 'category', label: 'Category' },
  { key: 'memo', label: 'Memo' },
]

interface SortableHeaderProps {
  col: SortColumn
  label: string
  /** May be 'state' — the default order, which no header owns, so none of
   *  them draws a chevron for it. */
  currentCol: TransactionSortColumn
  currentDir: 'asc' | 'desc'
  onSort: (col: SortColumn) => void
}

const SortableHeader = memo(function SortableHeader({
  col,
  label,
  currentCol,
  currentDir,
  onSort,
}: SortableHeaderProps) {
  const isActive = currentCol === col
  return (
    <button
      data-raw-control="sort"
      className={`txn-col txn-col--${col} txn-sort-header ${isActive ? 'txn-sort-header--active' : ''}`}
      onClick={() => onSort(col)}
      title={isActive ? `Sort by ${label} — click again for the default order` : undefined}
    >
      {label}
      {isActive && (currentDir === 'asc' ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
    </button>
  )
})

export function TransactionTable({ accountId, budgetId, highlightId, onInteraction }: Props) {
  const allAccounts = accountId === null
  const { data: payees = [] } = usePayees(budgetId)
  const { data: categories = [] } = useCategories(budgetId)
  const { data: categoryGroups = [] } = useCategoryGroups(budgetId)
  // Two lists from one fetch, because the register asks two different
  // questions of it. Naming a row's account, and deciding whether that account
  // is on budget, are facts about rows that already exist — and a register
  // window reaches back past an account's closing, so both must know about
  // closed accounts. Offering an account to *pick* is a different question,
  // and there the open list is right.
  //
  // This was one list, fetched without closed accounts, and the all-accounts
  // register drew "—" in the account column for every row on a closed one —
  // including transfer legs naming a closed counterpart. A YNAB import that
  // closed its dormant accounts on the way in produced a register full of
  // them.
  const { data: everyAccount = [] } = useAccounts(budgetId, { includeClosed: true })
  const accounts = useMemo(() => openAccounts(everyAccount), [everyAccount])
  const payAction = useMemo(() => registerPayAction(accounts, accountId), [accounts, accountId])
  const bulkSetCleared = useBulkUpdateCleared(budgetId)
  const bulkCategorize = useBulkCategorize(budgetId)
  const bulkDelete = useBulkDeleteTransactions(budgetId)
  const notify = useUndoToast(accountId)
  const bulkApprove = useBulkApprove(budgetId)
  const mergeTxns = useMergeTransactions(budgetId)
  const isMobile = useIsMobile()
  const [showMergeModal, setShowMergeModal] = useState(false)
  const [matchModalInitialId, setMatchModalInitialId] = useState<string | null>(null)
  const [showAttachmentPanel, setShowAttachmentPanel] = useState(false)
  const [attachmentTxnId, setAttachmentTxnId] = useState<string | null>(null)

  const {
    selectedTransactionIds,
    collapsedSections,
    transactionSortColumn,
    transactionSortDirection,
    transactionSearchQuery,
    showSplitLines,
    setShowSplitLines,
    showRunningBalance,
    setShowRunningBalance,
    toggleTransactionSelection,
    selectAllTransactions,
    clearTransactionSelection,
    toggleSection,
    phoneUpcomingOpen,
    setPhoneUpcomingOpen,
    setTransactionSort,
    setTransactionSearch,
    activeModal,
    openModal,
    closeModal,
  } = useUIStore(
    useShallow((s) => ({
      selectedTransactionIds: s.selectedTransactionIds,
      collapsedSections: s.collapsedSections,
      transactionSortColumn: s.transactionSortColumn,
      transactionSortDirection: s.transactionSortDirection,
      transactionSearchQuery: s.transactionSearchQuery,
      showSplitLines: s.showSplitLines,
      setShowSplitLines: s.setShowSplitLines,
      showRunningBalance: s.showRunningBalance,
      setShowRunningBalance: s.setShowRunningBalance,
      toggleTransactionSelection: s.toggleTransactionSelection,
      selectAllTransactions: s.selectAllTransactions,
      clearTransactionSelection: s.clearTransactionSelection,
      toggleSection: s.toggleSection,
      phoneUpcomingOpen: s.phoneUpcomingOpen,
      setPhoneUpcomingOpen: s.setPhoneUpcomingOpen,
      setTransactionSort: s.setTransactionSort,
      setTransactionSearch: s.setTransactionSearch,
      activeModal: s.activeModal,
      openModal: s.openModal,
      closeModal: s.closeModal,
    }))
  )

  // Selection is register-scoped state living in a global store — leaving
  // the page must end selection mode. A stale selection surviving navigation
  // made the next visit's first tap a deselect instead of an edit ("tap
  // twice to open a transaction" on mobile).
  useEffect(() => {
    return () => useUIStore.getState().clearTransactionSelection()
  }, [])
  // A click anywhere that does not act on the selection ends it, as on the
  // budget — see utils/keepsSelection.
  useDeselectOnOutsidePointer(selectedTransactionIds.size > 0, clearTransactionSelection)

  useEffect(() => {
    if (selectedTransactionIds.size !== 1) {
      setShowAttachmentPanel(false)
      setAttachmentTxnId(null)
    } else {
      const id = Array.from(selectedTransactionIds)[0]
      if (showAttachmentPanel && id !== attachmentTxnId) {
        setAttachmentTxnId(id)
      }
    }
  }, [selectedTransactionIds, showAttachmentPanel, attachmentTxnId])
  const { data: pendingMatches = [] } = usePendingMatchesForRegister(budgetId, accountId)
  const rejectMatch = useRejectMatch()
  const createTxn = useCreateTransaction(budgetId)
  const [makeRepeatingTxn, setMakeRepeatingTxn] = useState<Transaction | null>(null)
  const [editingScheduledTxn, setEditingScheduledTxn] = useState<ScheduledTransaction | null>(null)
  const { data: upcomingScheduled = [] } = useScheduledTransactionsByAccount(budgetId, accountId)
  const enterScheduled = useEnterScheduledTransaction(budgetId)
  const skipScheduled = useSkipScheduledTransaction(budgetId)

  const { splitEditing, startSplitEditing, stopSplitEditing } = useTransactionEditStore()

  const payeeMap = useMemo(() => new Map(payees.map((p) => [p.id, p.name])), [payees])
  // Naming, not choosing: archived categories included, so a row filed in an
  // envelope archived since still reads its name. The pickers below keep
  // `categories`. The parser resolves typed names from the same set.
  const categoryLabels = useCategoryLabels(budgetId)
  const categoryMap = useMemo(() => categoryNames(categoryLabels), [categoryLabels])
  const accountMap = useMemo(() => accountNameMap(everyAccount), [everyAccount])
  // Stable palette slot per account (position in the accounts list), so an
  // account keeps its identity color across sections, pages, and themes
  const accountColorMap = useMemo(
    () => new Map(accounts.map((a, i) => [a.id, `var(--chart-${(i % 8) + 1})`])),
    [accounts]
  )

  const filters = useMemo(
    // account: tokens resolve only in the all-accounts register — per-account
    // pages have no account dimension to filter on
    () =>
      parseTransactionSearch(
        transactionSearchQuery,
        categoryMap,
        payeeMap,
        allAccounts ? accountMap : undefined
      ),
    [transactionSearchQuery, categoryMap, payeeMap, allAccounts, accountMap]
  )

  // The running balance is one account's: across accounts it is not a
  // balance of anything, so the all-accounts register never asks for it.
  const ledger = showRunningBalance && !allAccounts
  const view = registerView(ledger, transactionSortColumn, transactionSortDirection)
  const {
    data: txnPages,
    dataUpdatedAt: rowsUpdatedAt,
    isLoading,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
  } = useInfiniteRegister(budgetId, accountId, filters, { ledger })

  const transactions = useMemo(
    () => txnPages?.pages.flatMap((page) => page.transactions) ?? [],
    [txnPages]
  )
  const runningBalances = useMemo(
    () => Object.assign({}, ...(txnPages?.pages.map((page) => page.running_balances) ?? [])),
    [txnPages]
  ) as Record<string, number>
  const transactionMap = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions])
  const transactionIds = useMemo(() => transactions.map((t) => t.id), [transactions])
  const { data: attachmentMap = {} } = useCheckAttachments(transactionIds)
  // One request for every split on the loaded pages, only while the toggle is on.
  const splitParentIds = useMemo(
    () => transactions.filter((t) => t.is_split).map((t) => t.id),
    [transactions]
  )
  const { data: splitLines } = useSplitLinesFor(
    budgetId,
    splitParentIds,
    showSplitLines,
    rowsUpdatedAt
  )

  // Only when the transaction editor is the dialog that is open — activeModal
  // carries one editingId for whichever kind holds the slot.
  const editingTransactionId = activeModal?.kind === 'transaction' ? activeModal.editingId : null
  const editingTxn = useMemo(
    () => transactions.find((t) => t.id === editingTransactionId) ?? null,
    [transactions, editingTransactionId]
  )

  // AI-created transactions open in review mode: receipt beside the form,
  // extraction banner, suggested-split action.
  const { data: editingTxnAIJob } = useAIJobForTransaction(
    budgetId,
    editingTxn?.created_via?.startsWith('ai') ? editingTxn.id : null
  )

  // Load more pages only while important transactions aren't fully loaded yet.
  // Backend pages in the ladder's order (registerOrder.ts), so the rows that
  // still want attention arrive on the first pages.
  const { data: accountReviewCounts } = usePendingReviewCountForAccount(accountId)
  const { data: budgetReviewCounts } = usePendingReviewCount(allAccounts ? budgetId : null)
  const reviewCounts = allAccounts ? budgetReviewCounts : accountReviewCounts
  const sentinelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!hasNextPage || isFetching) return
    const loadedImportant = transactions.filter(countsAsPendingReview).length
    const knownImportant = reviewCounts?.total ?? 0
    if (loadedImportant < knownImportant) fetchNextPage()
  }, [isFetching, hasNextPage, fetchNextPage, transactions, reviewCounts])

  // Sort. The server pages in the ladder's order; this re-sorts the pages that
  // have loaded, by the same ladder unless a column header is active.
  //
  // `view` is the sort as drawn: with a running balance the default reads as
  // Date, newest first (registerOrder.ts `registerView`).
  const sorted = useMemo(() => {
    if (view.column === 'state') {
      return [...transactions].sort(compareByRegisterOrder)
    }
    return [...transactions].sort((a, b) => {
      let cmp = 0
      switch (view.column) {
        case 'date':
          // The full tiebreak, oldest first: the date alone left same-day
          // rows in whatever order they arrived.
          cmp = compareByDateDesc(b, a)
          break
        case 'account':
          cmp = (accountMap.get(a.account_id) ?? '').localeCompare(
            accountMap.get(b.account_id) ?? ''
          )
          break
        case 'payee':
          cmp = (payeeMap.get(a.payee_id ?? '') ?? '').localeCompare(
            payeeMap.get(b.payee_id ?? '') ?? ''
          )
          break
        case 'category':
          cmp = (categoryMap.get(a.category_id ?? '') ?? '').localeCompare(
            categoryMap.get(b.category_id ?? '') ?? ''
          )
          break
        case 'memo':
          cmp = (a.memo ?? '').localeCompare(b.memo ?? '')
          break
        case 'amount':
          cmp = a.amount - b.amount
          break
      }
      return view.direction === 'asc' ? cmp : -cmp
    })
  }, [transactions, view.column, view.direction, payeeMap, categoryMap, accountMap])

  // Off-budget accounts don't use categories — their rows never land in the
  // "Needs Review" section or wear the yellow chip
  const onBudgetAccountIds = useMemo(
    () => new Set(everyAccount.filter((a) => a.on_budget).map((a) => a.id)),
    [everyAccount]
  )

  // A row categorized mid-review is held in place until it's approved —
  // see reviewSection.ts
  const [heldForReviewIds, setHeldForReviewIds] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    setHeldForReviewIds((prev) => nextHeldForReview(prev, transactions))
  }, [transactions])

  const isInReviewSection = useCallback(
    (t: Transaction) => inReviewSection(t, heldForReviewIds),
    [heldForReviewIds]
  )

  // Partition into sections. Pending and Needs Review stay newest-first under
  // the default order — see compareByDateDesc for why ranking inside them
  // would fight the review section's hold-in-place rule.
  const sectionOrdered = useMemo(
    () => (view.column === 'state' ? [...sorted].sort(compareByDateDesc) : sorted),
    [sorted, view.column]
  )
  const pendingTxns = useMemo(
    () => sectionOrdered.filter((t) => t.cleared === 'pending'),
    [sectionOrdered]
  )
  const uncategorizedTxns = useMemo(
    () => sectionOrdered.filter(isInReviewSection),
    [sectionOrdered, isInReviewSection]
  )
  const regularTxns = useMemo(() => {
    const main = sorted.filter((t) => t.cleared !== 'pending' && !isInReviewSection(t))
    // Beside a running balance, a row paged early as an attention row waits
    // until paging reaches its date — see withinLedgerFrontier.
    return view.showsBalance ? withinLedgerFrontier(main, transactions, !!hasNextPage) : main
  }, [sorted, isInReviewSection, view.showsBalance, transactions, hasNextPage])

  // The main list can be empty while pages remain (only attention rows have
  // arrived), and then the virtualizer has no row to trigger the next fetch.
  useEffect(() => {
    if (ledger && !isFetching && ledgerNeedsMore(transactions, !!hasNextPage)) fetchNextPage()
  }, [ledger, isFetching, transactions, hasNextPage, fetchNextPage])

  // Every open duplicate pair each row belongs to — see matchPairs.ts.
  const matchIndex = useMemo(() => indexMatches(pendingMatches), [pendingMatches])

  const allOrderedIds = useMemo(() => sorted.map((t) => t.id), [sorted])
  const allSelected = sorted.length > 0 && sorted.every((t) => selectedTransactionIds.has(t.id))
  const someSelected = sorted.some((t) => selectedTransactionIds.has(t.id))

  const selectedTotal = useMemo(
    () =>
      sumAmounts(transactions.filter((t) => selectedTransactionIds.has(t.id)).map((t) => t.amount)),
    [transactions, selectedTransactionIds]
  )

  // Unreconciled rows first, then everything, then nothing — see selectAllStep.
  const handleSelectAll = useCallback(() => {
    const next = selectAllStep(sorted, selectedTransactionIds)
    if (next.size === 0) clearTransactionSelection()
    else selectAllTransactions(allOrderedIds.filter((id) => next.has(id)))
  }, [
    sorted,
    selectedTransactionIds,
    clearTransactionSelection,
    selectAllTransactions,
    allOrderedIds,
  ])

  const handleSelectLinked = useCallback(() => {
    const linkedIds = sorted.filter(hasBankRecord).map((t) => t.id)
    if (linkedIds.length > 0) selectAllTransactions(linkedIds)
  }, [sorted, selectAllTransactions])

  const hasLinkedTransactions = useMemo(() => sorted.some(hasBankRecord), [sorted])

  const handleSelect = useCallback(
    (id: string, shiftKey: boolean) => {
      toggleTransactionSelection(id, shiftKey, allOrderedIds)
      onInteraction?.()
    },
    [toggleTransactionSelection, allOrderedIds, onInteraction]
  )

  // Arriving at a row is a one-shot: the register holds the highlight open —
  // overriding a section's fold to show what is inside it — until the reader
  // takes the register back. Selecting a row was the only thing that counted,
  // and it is not the only way somebody says "I am done with that row".
  //
  // Folding the section is the sharp case. While the highlight holds,
  // `sectionOpen` renders that section open whatever the stored fold says —
  // so clicking its header did nothing at all, twice, and the control read as
  // broken. Changing the search is the same signal: you are looking for
  // something else now.
  const handleSectionToggle = useCallback(
    (section: 'pending' | 'uncategorized' | 'upcoming') => {
      // A phone keeps its own Upcoming fold — see `upcomingOpen`.
      if (section === 'upcoming' && isMobile) setPhoneUpcomingOpen(!phoneUpcomingOpen)
      else toggleSection(section)
      onInteraction?.()
    },
    [toggleSection, isMobile, phoneUpcomingOpen, setPhoneUpcomingOpen, onInteraction]
  )

  const handleSearchChange = useCallback(
    (query: string) => {
      setTransactionSearch(query)
      onInteraction?.()
    },
    [setTransactionSearch, onInteraction]
  )

  const handleSort = useCallback(
    (col: SortColumn) => {
      // From the sort as drawn: with a running balance the default reads as
      // Date ▼, so the first click on Date flips it rather than re-selecting it.
      const next = nextTransactionSort(col, view.column, view.direction)
      setTransactionSort(next.column, next.direction)
    },
    [view.column, view.direction, setTransactionSort]
  )

  const handleStartSplit = useCallback(
    (txn: Transaction) => {
      // An existing split's lines come from the server (the editor fetches
      // them); this page never holds them, so rebuilding from it produced an
      // empty draft that saved over the real lines.
      //
      // A toggle: the chevron again closes the editor it opened. Read from the
      // store at call time, so the callback (a row memo input) stays stable
      // while the draft changes under every keystroke.
      if (useTransactionEditStore.getState().splitEditing?.transactionId === txn.id) {
        stopSplitEditing()
        return
      }
      startSplitEditing(txn.id, txn.amount, txn.is_split)
    },
    [startSplitEditing, stopSplitEditing]
  )

  // Bulk operations
  const handleBulkCategorize = useCallback(
    (categoryId: string) => {
      bulkCategorize.mutate(
        { transactionIds: [...selectedTransactionIds], categoryId, accountId },
        { onSuccess: clearTransactionSelection }
      )
    },
    [bulkCategorize, selectedTransactionIds, accountId, clearTransactionSelection]
  )

  const handleBulkSetCleared = useCallback(
    (clearedStatus: ClearedStatus) => {
      bulkSetCleared.mutate(
        { transactionIds: [...selectedTransactionIds], cleared: clearedStatus, accountId },
        { onSuccess: clearTransactionSelection }
      )
    },
    [bulkSetCleared, selectedTransactionIds, accountId, clearTransactionSelection]
  )

  const handleBulkDelete = useCallback(async () => {
    const eligibleIds = [...selectedTransactionIds].filter((id) => {
      const txn = transactionMap.get(id)
      return !!txn && mayActOnInBulk(txn)
    })
    const { result } = await bulkDelete.mutateAsync({ transactionIds: eligibleIds, accountId })
    clearTransactionSelection()
    const count = result.updated.length
    if (count > 0) {
      notify(
        `${count} transaction${count > 1 ? 's' : ''} deleted`,
        result.batch_id ? { batch: result.batch_id } : null
      )
    }
  }, [
    bulkDelete,
    selectedTransactionIds,
    transactionMap,
    accountId,
    clearTransactionSelection,
    notify,
  ])

  const duplicateTransaction = useCallback(
    (txn: Transaction) => {
      createTxn.mutate({
        account_id: txn.account_id,
        date: today(),
        amount: txn.amount,
        payee_id: txn.payee_id ?? undefined,
        category_id: txn.category_id ?? undefined,
        memo: txn.memo ?? undefined,
        cleared: 'uncleared',
        approved: false,
      })
    },
    [createTxn]
  )

  const handleBulkDuplicate = useCallback(() => {
    const selected = [...selectedTransactionIds]
      .map((id) => transactionMap.get(id))
      .filter((t): t is Transaction => !!t && mayActOnAsRow(t))
    selected.forEach(duplicateTransaction)
    clearTransactionSelection()
  }, [selectedTransactionIds, transactionMap, duplicateTransaction, clearTransactionSelection])

  // Selection shortcuts share the exact handlers behind the context menu and
  // selection bar, so menu hints and key behavior can never diverge
  const hasSelection = selectedTransactionIds.size > 0
  useShortcut(SHORTCUTS.duplicate.combo, handleBulkDuplicate, { enabled: hasSelection })
  // One handler for shift+T and the selection bar's Make Repeating.
  const makeRepeatingFromSelection = useCallback(() => {
    const [onlyId] = [...selectedTransactionIds]
    const txn = onlyId ? transactionMap.get(onlyId) : undefined
    if (txn && isWholeRow(txn)) setMakeRepeatingTxn(txn)
  }, [selectedTransactionIds, transactionMap])
  useShortcut(SHORTCUTS.makeRepeating.combo, makeRepeatingFromSelection, {
    enabled: selectedTransactionIds.size === 1,
  })
  useShortcut('delete', handleBulkDelete, { enabled: hasSelection })
  useShortcut('backspace', handleBulkDelete, { enabled: hasSelection })

  // Only rows that are waiting: a pending row in the selection is on its way,
  // and is asked for approval once it posts.
  const handleBulkApprove = useCallback(() => {
    const waiting = [...selectedTransactionIds].filter(
      (id) => transactionMap.get(id)?.awaiting_approval
    )
    bulkApprove.mutate(
      { transactionIds: waiting, accountId },
      { onSuccess: clearTransactionSelection }
    )
  }, [bulkApprove, selectedTransactionIds, transactionMap, accountId, clearTransactionSelection])

  const canApprove = useMemo(
    () =>
      [...selectedTransactionIds].some((id) => {
        const t = transactionMap.get(id)
        return !!t && t.awaiting_approval && mayActOnInBulk(t)
      }),
    [selectedTransactionIds, transactionMap]
  )

  // The rule itself is mergeEligibility.mayOfferMerge, pinned against the
  // server's by shared/merge_cases.json. It lived inline here and had
  // drifted: two bank rows with different bank ids were offered as
  // mergeable and refused on every save.
  const mergeEligiblePair = useMemo((): [Transaction, Transaction] | null => {
    if (selectedTransactionIds.size !== 2) return null
    const [id1, id2] = [...selectedTransactionIds]
    const t1 = transactionMap.get(id1)
    const t2 = transactionMap.get(id2)
    if (!t1 || !t2) return null
    return mayOfferMerge(t1, t2) ? [t1, t2] : null
  }, [selectedTransactionIds, transactionMap])

  const editableSelectedTxn = useMemo((): Transaction | null => {
    if (selectedTransactionIds.size !== 1) return null
    const txn = transactionMap.get([...selectedTransactionIds][0])
    if (!txn || !mayActOnAsRow(txn)) return null
    return txn
  }, [selectedTransactionIds, transactionMap])

  /** The row being converted to a transfer, and the destination the payee
   *  picker already named (empty when the selection bar asked, which has no
   *  account yet). Both entry points end in one dialog — the request they
   *  send is `transferConversion.transferLinkFields` either way. */
  const [transferConversion, setTransferConversion] = useState<{
    txn: Transaction
    accountId: string
  } | null>(null)
  const handleMakeTransfer = useCallback((txn: Transaction, accountId: string) => {
    setTransferConversion({ txn, accountId })
  }, [])
  const convertibleSelectedTxn =
    editableSelectedTxn && mayBecomeTransfer(editableSelectedTxn) ? editableSelectedTxn : null

  const [mergeError, setMergeError] = useState<string | null>(null)
  const handleConfirmMerge = useCallback(
    async (transactionIds: string[], keep: MergeKeep) => {
      // The preview catches most refusals before the click, but the rows can
      // change under an open dialog. Swallowing a refusal left the modal
      // open with the button doing nothing — it is the one thing the user
      // needs to read.
      setMergeError(null)
      try {
        // The ids in the order the preview was asked with, and its picks:
        // the same body, so the merge is the one the dialog was showing.
        await mergeTxns.mutateAsync({ transactionIds, keep })
      } catch (err) {
        setMergeError(apiErrorMessage(err, 'These transactions could not be merged'))
        return
      }
      setShowMergeModal(false)
      clearTransactionSelection()
      notify('Transactions merged', 'latest')
    },
    [mergeTxns, clearTransactionSelection, notify]
  )

  // Bulk categorize files every selected row, so it offers what any filing
  // picker does. It used to map the raw list: every card's envelope was on
  // offer, and the server refuses a row filed to one.
  // Its envelope balances are the selection's month's, when the rows share
  // one (selectionMonth); across months the picker shows names only.
  const bulkMonth = useMemo(() => {
    if (selectedTransactionIds.size === 0) return null
    const dateOf = new Map(transactions.map((t) => [t.id, t.date]))
    return selectionMonth([...selectedTransactionIds].map((id) => dateOf.get(id)))
  }, [transactions, selectedTransactionIds])
  const { hintOf: bulkHintOf } = useCategoryAvailable(bulkMonth ? budgetId : null, bulkMonth ?? '')
  const categoryComboboxOptions = useMemo(
    () =>
      withHints(
        filingCategoryOptions(categories, categoryGroups),
        bulkMonth ? bulkHintOf : undefined
      ),
    [categories, categoryGroups, bulkMonth, bulkHintOf]
  )

  const todayISO = today()
  function renderUpcomingRow(s: ScheduledTransaction) {
    return (
      <ScheduledRow
        key={s.id}
        scheduled={s}
        layout="register"
        todayISO={todayISO}
        names={{
          payee: transactionDisplayPayee(
            { payee_id: s.payee_id, counterpart_account_id: s.transfer_account_id },
            payeeMap,
            accountMap
          ),
          category: s.category_id ? categoryDisplay(s.category_id, categoryLabels) : undefined,
        }}
        onEdit={() => setEditingScheduledTxn(s)}
        onEnter={() => enterScheduled.mutate(s.id)}
        onSkip={() => skipScheduled.mutate(s.id)}
        busy={
          (enterScheduled.isPending && enterScheduled.variables === s.id) ||
          (skipScheduled.isPending && skipScheduled.variables === s.id)
        }
      />
    )
  }

  const handleEdit = useCallback(
    (txn: Transaction) => {
      openModal('transaction', txn.id)
    },
    [openModal]
  )

  function renderTxnRow(txn: Transaction) {
    return (
      <>
        <TransactionRow
          transaction={txn}
          onEdit={handleEdit}
          payeeMap={payeeMap}
          accountMap={accountMap}
          categoryLabels={categoryLabels}
          payees={payees}
          accounts={accounts}
          categories={categories}
          categoryGroups={categoryGroups}
          accountOnBudget={onBudgetAccountIds.has(txn.account_id)}
          isSelected={selectedTransactionIds.has(txn.id)}
          orderedIds={allOrderedIds}
          onSelect={handleSelect}
          onStartSplit={handleStartSplit}
          onDuplicate={duplicateTransaction}
          onMakeRepeating={setMakeRepeatingTxn}
          onMakeTransfer={handleMakeTransfer}
          hasAttachment={attachmentMap[txn.id]}
          balanceColumn={view.showsBalance}
          runningBalance={view.showsBalance ? runningBalances[txn.id] : undefined}
          highlighted={txn.id === highlightId}
          accountLabel={allAccounts ? (accountMap.get(txn.account_id) ?? '—') : undefined}
          accountColor={allAccounts ? accountColorMap.get(txn.account_id) : undefined}
        />
        {splitEditing?.transactionId === txn.id ? (
          <SplitTransactionEditor
            transaction={txn}
            categories={categories}
            categoryGroups={categoryGroups}
          />
        ) : (
          showSplitLines &&
          txn.is_split && (
            <SplitLineRows
              parent={txn}
              lines={splitLines?.[txn.id]}
              categoryLabels={categoryLabels}
              accountOnBudget={onBudgetAccountIds.has(txn.account_id)}
              onStartSplit={handleStartSplit}
              onEdit={handleEdit}
            />
          )
        )}
      </>
    )
  }

  // Group transactions into renderable units (single rows, or duplicate pairs
  // sharing one match bar) so both the small sections and the virtualized
  // main list render from the same structure. The rule is matchPairs.ts's.
  const toRowItems = useCallback(
    (txns: Transaction[]): RowItem[] => buildRowItems(txns, matchIndex),
    [matchIndex]
  )

  function renderItem(item: RowItem) {
    if (item.kind === 'duplicate') {
      const { txn, partner, match } = item
      return (
        <div className="txn-duplicate-group">
          {renderTxnRow(txn)}
          {renderTxnRow(partner)}
          <div className="txn-duplicate-group__bar" {...keepsSelection}>
            <span className="txn-duplicate-group__label">
              <Link2 size={11} />
              Potential duplicate
            </span>
            <div className="txn-duplicate-group__actions">
              <Button size="sm" onClick={() => setMatchModalInitialId(match.id)}>
                <GitMerge aria-hidden />
                Merge
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => rejectMatch.mutate(match.id)}
                busy={rejectMatch.isPending && rejectMatch.variables === match.id}
              >
                <X aria-hidden />
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )
    }
    if (item.match) {
      // Its pair is in another section of this page, or on a page not
      // loaded: the same bar, under the one row that is here.
      const { match } = item
      return (
        <div className="txn-duplicate-group">
          {renderTxnRow(item.txn)}
          <div className="txn-duplicate-group__bar" {...keepsSelection}>
            <span className="txn-duplicate-group__label">
              <Link2 size={11} />
              Potential duplicate of another row
            </span>
            <div className="txn-duplicate-group__actions">
              <Button size="sm" onClick={() => setMatchModalInitialId(match.id)}>
                <GitMerge aria-hidden />
                Review
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => rejectMatch.mutate(match.id)}
                busy={rejectMatch.isPending && rejectMatch.variables === match.id}
              >
                <X aria-hidden />
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return renderTxnRow(item.txn)
  }

  function renderRows(txns: Transaction[]) {
    return toRowItems(txns).map((item) => <div key={item.key}>{renderItem(item)}</div>)
  }

  // The main list is virtualized: only rows near the viewport hit the DOM, so
  // accounts with thousands of transactions stay smooth. Row heights vary
  // (duplicate groups, inline split editor, split lines, mobile cards) so items are
  // measured dynamically.
  const regularItems = useMemo(() => toRowItems(regularTxns), [toRowItems, regularTxns])

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  // Callback ref, not a mount effect: the body div doesn't exist while the
  // loading/empty branches render, so discovery must run whenever it attaches.
  const attachBody = useCallback((node: HTMLDivElement | null) => {
    bodyRef.current = node
    if (!node) return
    let el: HTMLElement | null = node.parentElement
    while (el && el !== document.body) {
      const { overflowY } = getComputedStyle(el)
      if (overflowY === 'auto' || overflowY === 'scroll') break
      el = el.parentElement
    }
    setScrollEl(el)
  }, [])

  // Distance from the scroll container's content top to the list start —
  // content above the list (toolbar, upcoming/pending sections) shifts it.
  const [listScrollMargin, setListScrollMargin] = useState(0)
  // Runs after every commit on purpose: anything above the list (banners,
  // selection bar, collapsible sections) can change its offset, and the
  // setState is guarded so this cannot loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const bodyEl = bodyRef.current
    if (!bodyEl || !scrollEl) return
    const margin = Math.round(
      bodyEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
    )
    if (margin !== listScrollMargin) setListScrollMargin(margin)
  })

  // React Compiler skips memoizing this component because of react-virtual;
  // that's expected — rows are memoized themselves and receive plain data.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: regularItems.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => 34,
    overscan: 12,
    scrollMargin: listScrollMargin,
    getItemKey: (index) => regularItems[index]?.key ?? index,
  })
  const virtualItems = virtualizer.getVirtualItems()

  // Keep paging until the row somebody was sent to is actually in hand. The
  // register pages newest-first, so a transaction from a few months back is
  // simply not in the first page — the scroll effect below then looks for an
  // index that does not exist and does nothing at all, which reads as the
  // link being broken. Bounded, so a stale id does not walk the account.
  useEffect(() => {
    if (
      shouldPageForHighlight({
        highlightId,
        isLoaded: highlightId != null && transactionMap.has(highlightId),
        pagesLoaded: txnPages?.pages.length ?? 0,
        hasNextPage: !!hasNextPage,
        isFetching,
      })
    ) {
      fetchNextPage()
    }
  }, [highlightId, transactionMap, txnPages, hasNextPage, isFetching, fetchNextPage])

  // A row asked for by id outranks a search left over from last time. The
  // query feeds the SERVER request, so this is not "hidden behind a filter" —
  // the row is never fetched, and the register draws "No transactions match
  // your search" over the thing that was just clicked.
  //
  // Once per arrival, which is what the ref is for. The highlight stays in
  // the URL until the reader selects a row, so a condition of the form "there
  // is a highlight and there is a search" is true again on every keystroke —
  // and the search box empties itself as they type.
  const droppedSearchFor = useRef<string | null>(null)
  useEffect(() => {
    if (shouldDropSearch(transactionSearchQuery, highlightId, droppedSearchFor.current)) {
      setTransactionSearch('')
    }
    droppedSearchFor.current = highlightId ?? null
  }, [transactionSearchQuery, highlightId, setTransactionSearch])

  // The row somebody was sent to arrives selected, on a desktop — see
  // shouldSelectOnArrival for why, and why not on a phone. It has to happen
  // here rather than before navigating: this table clears the selection when
  // it unmounts, so anything selected on the way in is gone on arrival.
  const selectedOnArrivalFor = useRef<string | null>(null)
  useEffect(() => {
    if (highlightId == null) {
      // The arrival is over; the same row may be linked to again.
      selectedOnArrivalFor.current = null
      return
    }
    if (
      shouldSelectOnArrival({
        highlightId,
        isLoaded: transactionMap.has(highlightId),
        isMobile,
        alreadySelectedFor: selectedOnArrivalFor.current,
      })
    ) {
      selectedOnArrivalFor.current = highlightId
      selectAllTransactions([highlightId])
    }
  }, [highlightId, transactionMap, isMobile, selectAllTransactions])
  // The unmount effect above clears the selection, and StrictMode unmounts
  // once on purpose: forget the arrival with it, or the remount finds the row
  // "already selected" and leaves it bare.
  useEffect(() => {
    return () => {
      selectedOnArrivalFor.current = null
    }
  }, [])

  // Scroll to the highlighted transaction when it loads. Rows in the
  // virtualized main list may not be in the DOM yet, so those scroll by
  // index; rows in the small sections scroll via the DOM node.
  //
  // Once per arrival — see shouldScrollToHighlight. This effect re-runs every
  // time the list is rebuilt, and without the ref it re-centred the row each
  // time: scroll away, the next page loads, and the register snaps back.
  const scrolledFor = useRef<string | null>(null)
  useEffect(() => {
    if (!highlightId) {
      // The arrival is over; the same row may be linked to again.
      scrolledFor.current = null
      return
    }
    const idx = regularItems.findIndex((it) =>
      it.kind === 'duplicate'
        ? it.txn.id === highlightId || it.partner.id === highlightId
        : it.txn.id === highlightId
    )
    const el = idx >= 0 ? null : document.querySelector(`[data-txn-id="${highlightId}"]`)
    if (
      !shouldScrollToHighlight({
        highlightId,
        isLocated: idx >= 0 || el != null,
        alreadyScrolledFor: scrolledFor.current,
      })
    ) {
      return
    }
    scrolledFor.current = highlightId
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: 'center' })
    } else {
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlightId, regularItems, virtualizer])
  // StrictMode unmounts once on purpose and the scroll position goes with
  // it: forget the arrival too, as the selection above does.
  useEffect(() => {
    return () => {
      scrolledFor.current = null
    }
  }, [])

  // Load the next page as the user approaches the bottom of the loaded list
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1]
    if (!last) return
    if (last.index >= regularItems.length - 5 && hasNextPage && !isFetchingNextPage) {
      fetchNextPage()
    }
  }, [virtualItems, regularItems.length, hasNextPage, isFetchingNextPage, fetchNextPage])

  return (
    <div
      className={`transaction-table ${allAccounts ? 'transaction-table--all-accounts' : ''} ${view.showsBalance ? 'transaction-table--running' : ''}`}
    >
      {showMergeModal && mergeEligiblePair && (
        <MergePreviewModal
          budgetId={budgetId}
          transactions={mergeEligiblePair}
          payeeMap={payeeMap}
          accountMap={accountMap}
          categoryLabels={categoryLabels}
          accountOnBudget={onBudgetAccountIds.has(mergeEligiblePair[0].account_id)}
          onConfirm={(keep) =>
            void handleConfirmMerge(
              mergeEligiblePair.map((t) => t.id),
              keep
            )
          }
          error={mergeError}
          onCancel={() => {
            setMergeError(null)
            setShowMergeModal(false)
          }}
          isPending={mergeTxns.isPending}
        />
      )}

      {matchModalInitialId && pendingMatches.length > 0 && (
        <MatchReviewModal
          matches={pendingMatches}
          budgetId={budgetId}
          initialMatchId={matchModalInitialId}
          onClose={() => setMatchModalInitialId(null)}
        />
      )}

      {transferConversion && (
        <MakeTransferDialog
          budgetId={budgetId}
          transaction={transferConversion.txn}
          accounts={accounts}
          initialAccountId={transferConversion.accountId}
          onClose={() => setTransferConversion(null)}
        />
      )}

      {makeRepeatingTxn && (
        <ScheduledTransactionEditor
          budgetId={budgetId}
          existing={null}
          initial={{
            account_id: makeRepeatingTxn.account_id,
            amount: makeRepeatingTxn.amount,
            category_id: makeRepeatingTxn.category_id ?? undefined,
            memo: makeRepeatingTxn.memo ?? undefined,
          }}
          onClose={() => setMakeRepeatingTxn(null)}
        />
      )}

      {editingScheduledTxn && (
        <ScheduledTransactionEditor
          budgetId={budgetId}
          existing={editingScheduledTxn}
          onClose={() => setEditingScheduledTxn(null)}
        />
      )}

      {/* Toolbar, filter chips, selection bar and column header pin together */}
      <Surface variant="chrome" sticky className="transaction-table__chrome">
        <RegisterToolbar
          searchQuery={transactionSearchQuery}
          onSearchChange={handleSearchChange}
          onAdd={() => openModal('transaction')}
          // On a phone the payment is the account header's own button
          // (AccountPhoneHeader), so the toolbar keeps its width for search.
          pay={
            payAction && accountId !== null && !isMobile
              ? { label: payAction.label, onClick: () => openModal('card-payment', accountId) }
              : null
          }
          // The phone account page draws these in its Tools sheet.
          toggles={
            isMobile && accountId !== null
              ? []
              : registerToggles(
                  { showSplitLines, setShowSplitLines, showRunningBalance, setShowRunningBalance },
                  allAccounts
                )
          }
        />

        <SearchFilterChips
          query={transactionSearchQuery}
          categoryMap={categoryMap}
          payeeMap={payeeMap}
          accountMap={allAccounts ? accountMap : EMPTY_ACCOUNT_MAP}
          onChange={handleSearchChange}
        />

        {/* Selection bar */}
        {someSelected && (
          <SelectionActionBar
            selectedCount={selectedTransactionIds.size}
            selectedTotal={selectedTotal}
            categoryOptions={categoryComboboxOptions}
            onCategorize={handleBulkCategorize}
            onSetCleared={handleBulkSetCleared}
            onDelete={handleBulkDelete}
            onDuplicate={handleBulkDuplicate}
            onMakeRepeating={makeRepeatingFromSelection}
            onMakeTransfer={
              convertibleSelectedTxn
                ? () => handleMakeTransfer(convertibleSelectedTxn, '')
                : undefined
            }
            onClear={clearTransactionSelection}
            onApprove={canApprove ? handleBulkApprove : undefined}
            onMerge={() => setShowMergeModal(true)}
            canMerge={!!mergeEligiblePair}
            onEdit={
              editableSelectedTxn
                ? () => openModal('transaction', editableSelectedTxn.id)
                : undefined
            }
            onAttachments={() => {
              setShowAttachmentPanel(true)
              setAttachmentTxnId(Array.from(selectedTransactionIds)[0])
            }}
          />
        )}

        {/* Sticky header */}
        <div className="transaction-table__header">
          <div className="txn-col txn-col--checkbox txn-col--checkbox-group" {...keepsSelection}>
            <Checkbox
              className="txn-checkbox txn-checkbox--header"
              checked={allSelected ? true : someSelected ? 'indeterminate' : false}
              onCheckedChange={handleSelectAll}
              aria-label="Select all transactions"
            />
            {hasLinkedTransactions && (
              <button
                data-raw-control="mark"
                className="txn-select-linked-btn"
                onClick={handleSelectLinked}
                aria-label="Select linked transactions"
                title="Select linked transactions"
              >
                <Link2 size={10} />
              </button>
            )}
          </div>
          <div
            className="txn-col txn-col--status txn-col--status-header"
            title="Transaction status"
          >
            <Info size={11} />
          </div>
          {(allAccounts ? ALL_ACCOUNTS_HEADER_COLS : HEADER_COLS).map(({ key, label }) => (
            <SortableHeader
              key={key}
              col={key}
              label={label}
              currentCol={view.column}
              currentDir={view.direction}
              onSort={handleSort}
            />
          ))}
          <button
            data-raw-control="sort"
            className={`txn-col txn-col--header-center txn-sort-header ${view.column === 'amount' ? 'txn-sort-header--active' : ''}`}
            onClick={() => handleSort('amount')}
          >
            Outflow
            {view.column === 'amount' &&
              (view.direction === 'asc' ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
          </button>
          <div className="txn-col txn-col--inflow txn-col--header-center">Inflow</div>
          <div className="txn-col txn-col--cleared txn-col--header-center">Cleared</div>
          {view.showsBalance && (
            <div className="txn-col txn-col--balance txn-col--header-center">Balance</div>
          )}
        </div>
      </Surface>

      {isLoading ? (
        <div className="transaction-table__loading">Loading transactions…</div>
      ) : sorted.length === 0 ? (
        <div className="transaction-table__empty">
          {transactionSearchQuery ? 'No transactions match your search.' : 'No transactions yet.'}
        </div>
      ) : (
        <>
          {upcomingScheduled.length > 0 && (
            <Collapsible
              title="Upcoming"
              count={upcomingScheduled.length}
              isOpen={upcomingOpen(collapsedSections, phoneUpcomingOpen, isMobile)}
              onToggle={() => handleSectionToggle('upcoming')}
            >
              {upcomingScheduled.map(renderUpcomingRow)}
            </Collapsible>
          )}

          {pendingTxns.length > 0 && (
            <Collapsible
              title="Pending"
              count={pendingTxns.length}
              isOpen={sectionOpen(collapsedSections, 'pending', pendingTxns, highlightId)}
              onToggle={() => handleSectionToggle('pending')}
            >
              {renderRows(pendingTxns)}
            </Collapsible>
          )}

          {uncategorizedTxns.length > 0 && (
            <Collapsible
              title="Needs Review"
              count={uncategorizedTxns.length}
              isOpen={sectionOpen(
                collapsedSections,
                'uncategorized',
                uncategorizedTxns,
                highlightId
              )}
              onToggle={() => handleSectionToggle('uncategorized')}
            >
              {renderRows(uncategorizedTxns)}
            </Collapsible>
          )}

          <div
            ref={attachBody}
            style={{ height: virtualizer.getTotalSize(), position: 'relative' }}
          >
            {virtualItems.map((vi) => {
              const item = regularItems[vi.index]
              if (!item) return null
              return (
                <div
                  key={item.key}
                  data-index={vi.index}
                  ref={virtualizer.measureElement}
                  className="transaction-table__virtual-row"
                  style={{ transform: `translateY(${vi.start - listScrollMargin}px)` }}
                >
                  {renderItem(item)}
                </div>
              )
            })}
          </div>
          <div ref={sentinelRef} className="transaction-table__sentinel" />
          {isFetchingNextPage && <div className="transaction-table__loading">Loading more…</div>}
        </>
      )}

      {activeModal?.kind === 'transaction' && (
        <TransactionEditor
          budgetId={budgetId}
          accountId={accountId}
          transaction={editingTxn}
          aiJob={editingTxn?.created_via?.startsWith('ai') ? (editingTxnAIJob ?? null) : null}
          onClose={closeModal}
        />
      )}

      {showAttachmentPanel && attachmentTxnId && (
        <AttachmentsDrawer
          transactionId={attachmentTxnId}
          onClose={() => {
            setShowAttachmentPanel(false)
            setAttachmentTxnId(null)
          }}
        />
      )}
    </div>
  )
}
