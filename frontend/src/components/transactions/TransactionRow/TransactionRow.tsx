import {
  CheckCircle,
  Circle,
  CircleDashed,
  Clock,
  Eye,
  Lock,
  MoreHorizontal,
  Sparkles,
  Split,
  Trash2,
  ChevronRight,
  Pencil,
  Unlock,
  CalendarClock,
  CalendarArrowUp,
  Percent,
  PencilLine,
} from 'lucide-react'
import { useState, useRef, useMemo, memo } from 'react'
import {
  useUpdateTransaction,
  useDeleteTransaction,
  useUnreconcileTransaction,
} from '../../../api/transactions'
import { useScheduledTransactions } from '../../../api/scheduledTransactions'
import { confirmDeleteTransaction } from '../../../api/attachments'
import { useCreateCategory } from '../../../api/categories'
import { useCreatePayee } from '../../../api/payees'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useLongPress } from '../../../hooks/useLongPress'
import { useTransactionEditStore, type EditableField } from '../../../stores/transactionEditStore'
import { nextEditableField } from './fieldOrder'
import { useFormatters } from '../../../hooks/useFormatters'
import { SHORTCUTS, formatCombo } from '../../../keyboard/shortcuts'
import { useUndoToast } from '../../../utils/toastUndo'
import { parseAmountExpressionInput, toAmountInput } from '../../../utils/amountExpression'
import { transactionDisplayPayee } from '../../../utils/transferDisplay'
import { PROJECTED_INTEREST_LABEL } from '../../../utils/projectedInterest'
import { countsInAnotherMonth, lateArrivalLabel } from '../../../utils/lateArrival'
import { Combobox, type ComboboxOption } from '../../common/Combobox/Combobox'
import { InlineInput } from '../../common/InlineInput/InlineInput'
import { Checkbox } from '../../ui'
import { DatePicker } from '../../common/DatePicker/DatePicker'
import { ContextMenu, type ContextMenuItem } from '../../common/ContextMenu/ContextMenu'
import type { AnchorSource } from '../../../hooks/useAnchoredPosition'
import { BankRecordIcon } from '../../simplefin/BankRecordIcon'
import { CLEARED_CELL, clearedCellState } from './clearedCell'
import { isUnmatchedManualEntry } from '../../../utils/bankRecord'
import { keepsSelection } from '../../../utils/keepsSelection'
import { Tooltip } from '../../common/Tooltip/Tooltip'
import { RowAttachmentButton } from './RowAttachmentButton'
import { AccountCell, accountCellLock } from './AccountCell'
import { payeeOptions } from './rowOptions'
import { filingCategoryOptions } from '../../../utils/categoryPickers'
import { withHints } from '../../../utils/categoryHints'
import { useCategoryAvailable } from '../../../hooks/useCategoryAvailable'
import { mayBecomeTransfer, transferOptionAccountId, transferOptions } from '../transferConversion'
import {
  categoryCellAction,
  categoryCellHover,
  categoryCellLabel,
  categoryCellText,
} from '../categoryCell'
import type { NamedCategory } from '../../../utils/categoryLabels'
import type { Transaction, Category, CategoryGroup, Payee, Account } from '../../../types'
import './TransactionRow.css'
import { confirmAsync } from '../../../stores/confirmStore'

interface Props {
  transaction: Transaction
  onEdit: (txn: Transaction) => void
  payeeMap: Map<string, string>
  /** id → name for every budget account, so transfer legs can name their
   *  destination ("Transfer : Savings") instead of the bare word. */
  accountMap: Map<string, string>
  /** `useCategoryLabels`: names every category a row can be filed in,
   *  archived included, with its group for the hover. */
  categoryLabels: ReadonlyMap<string, NamedCategory>
  payees: Payee[]
  /** Open accounts, for the all-accounts register's account picker. */
  accounts: Account[]
  categories: Category[]
  categoryGroups: CategoryGroup[]
  isSelected: boolean
  orderedIds: string[]
  onSelect: (id: string, shiftKey: boolean) => void
  onStartSplit: (txn: Transaction) => void
  onDuplicate: (txn: Transaction) => void
  onMakeRepeating: (txn: Transaction) => void
  /** The payee picker's "Transfer to account" group was chosen: hand the row
   *  and the destination to the conversion dialog. The picker names the
   *  account; which row over there is the far leg is the dialog's question. */
  onMakeTransfer: (txn: Transaction, accountId: string) => void
  hasAttachment?: boolean
  highlighted?: boolean
  /** All-accounts register: source account name; renders an extra column */
  accountLabel?: string
  /** CSS color value (e.g. `var(--chart-3)`) for the account's identity dot */
  accountColor?: string
  /** Off-budget accounts don't use categories: no yellow chip, no editor */
  accountOnBudget?: boolean
  /** The register draws a Balance column (registerOrder.ts `registerView`).
   *  Separate from the figure, so "no column" and "no figure for this row"
   *  cannot be confused: a pending row has a column and a dash. */
  balanceColumn?: boolean
  /** The account's balance as of this row, served (`running_balances`). */
  runningBalance?: number
}

/** Stand-in until the menu is opened; a closed menu is never placed. */
const ORIGIN = { x: 0, y: 0 }

const APPROVE_MENU_ITEMS: ContextMenuItem[] = [
  { id: 'approve', label: 'Approve', icon: CheckCircle },
  { id: 'separator', label: '', separator: true },
  { id: 'delete', label: 'Delete', icon: Trash2, danger: true },
]

const ROW_CONTEXT_ITEMS: ContextMenuItem[] = [
  // The full editor, for every row. A reconciled row's only route to a
  // memo or category fix used to be a 12px lock glyph and an unreconcile.
  { id: 'edit', label: 'Edit…', icon: Pencil },
  { id: 'split', label: 'Split Transaction…' },
  { id: 'duplicate', label: 'Duplicate', shortcut: formatCombo(SHORTCUTS.duplicate.combo) },
  {
    id: 'make_repeating',
    label: 'Make Repeating',
    shortcut: formatCombo(SHORTCUTS.makeRepeating.combo),
  },
  { id: 'separator1', label: '', separator: true },
  { id: 'enter_now', label: 'Enter Now' },
  { id: 'approve', label: 'Approve' },
  { id: 'unlock', label: 'Unlock (unreconcile)…', icon: Unlock },
  { id: 'separator2', label: '', separator: true },
  {
    id: 'delete',
    label: 'Delete',
    shortcut: formatCombo(SHORTCUTS.deleteSelected.combo),
    danger: true,
  },
]

const MANUAL_ENTRY_LABEL = 'Entered by hand'

function txnPropsEqual(prev: Props, next: Props): boolean {
  if (prev.isSelected !== next.isSelected) return false
  if (prev.highlighted !== next.highlighted) return false
  const a = prev.transaction
  const b = next.transaction
  if (
    a.id !== b.id ||
    a.date !== b.date ||
    a.payee_id !== b.payee_id ||
    a.category_id !== b.category_id ||
    a.memo !== b.memo ||
    a.amount !== b.amount ||
    a.cleared !== b.cleared ||
    a.approved !== b.approved ||
    a.is_split !== b.is_split ||
    a.transfer_id !== b.transfer_id ||
    // The category cell renders from this, and it can change without any
    // other field moving — reopening a counterpart account on budget flips it.
    a.needs_category !== b.needs_category ||
    // Served field; a repair/retarget changes it with no other field moving.
    a.counterpart_account_id !== b.counterpart_account_id ||
    // Deleting a category writes this and clears category_id in one bulk
    // update, and undoing clears it again — both without touching anything
    // else on the row, so the chip's "was …" would go stale without this.
    a.prior_category_name !== b.prior_category_name ||
    a.bank_amount !== b.bank_amount ||
    a.entered_amount !== b.entered_amount ||
    // Both are provenance the status cluster renders from.
    a.created_via !== b.created_via ||
    a.scheduled_transaction_id !== b.scheduled_transaction_id ||
    // Served; a projection is adopted (month cleared) by an edit that may
    // move no other field this comparator reads, and its badge must go.
    a.projected_interest_month !== b.projected_interest_month ||
    // Served; a late arrival's month follows the import anchor and the
    // account, which change with no other field on the row moving.
    a.counts_in_month !== b.counts_in_month ||
    a.predates_import !== b.predates_import ||
    a.bank_payee !== b.bank_payee ||
    // Served; a hold's id arriving or its charge posting can move it with
    // `cleared` standing still, and the cleared column draws from it.
    a.bank_pending !== b.bank_pending ||
    a.has_sync_source !== b.has_sync_source ||
    a.sync_source !== b.sync_source
  )
    return false
  if (prev.payeeMap !== next.payeeMap) return false
  if (prev.accountMap !== next.accountMap) return false
  if (prev.categoryLabels !== next.categoryLabels) return false
  if (prev.payees !== next.payees) return false
  if (prev.categories !== next.categories) return false
  if (prev.categoryGroups !== next.categoryGroups) return false
  if (prev.orderedIds !== next.orderedIds) return false
  if (prev.onEdit !== next.onEdit) return false
  if (prev.onSelect !== next.onSelect) return false
  if (prev.onStartSplit !== next.onStartSplit) return false
  if (prev.onDuplicate !== next.onDuplicate) return false
  if (prev.onMakeRepeating !== next.onMakeRepeating) return false
  if (prev.onMakeTransfer !== next.onMakeTransfer) return false
  // The payee picker's transfer group is built from these, so a newly opened
  // (or closed) account changes what the cell offers with no field on the
  // row moving.
  if (prev.accounts !== next.accounts) return false
  if (prev.hasAttachment !== next.hasAttachment) return false
  if (prev.accountLabel !== next.accountLabel) return false
  if (prev.accountColor !== next.accountColor) return false
  if (prev.accountOnBudget !== next.accountOnBudget) return false
  // Served per row; an edit to an older row moves every newer row's figure
  // with nothing on those rows changing.
  if (prev.balanceColumn !== next.balanceColumn) return false
  if (prev.runningBalance !== next.runningBalance) return false
  return true
}

export const TransactionRow = memo(function TransactionRow({
  transaction: txn,
  onEdit,
  payeeMap,
  accountMap,
  categoryLabels,
  payees,
  accounts,
  categories,
  categoryGroups,
  isSelected,
  onSelect,
  onStartSplit,
  onDuplicate,
  onMakeRepeating,
  onMakeTransfer,
  hasAttachment,
  highlighted,
  accountLabel,
  accountColor,
  accountOnBudget = true,
  balanceColumn = false,
  runningBalance,
}: Props) {
  const budgetId = useAppStore((s) => s.currentBudgetId!)
  const { formatMoney, formatMoneyOrDash, formatDate } = useFormatters()
  const updateTxn = useUpdateTransaction(budgetId)
  const deleteTxn = useDeleteTransaction(budgetId)
  const notify = useUndoToast(txn.account_id)
  const unreconcileTxn = useUnreconcileTransaction(budgetId)
  const createCat = useCreateCategory(budgetId)
  const createPayee = useCreatePayee(budgetId)
  const { editingField, startEditing, stopEditing } = useTransactionEditStore()
  const isMobile = useIsMobile()
  const anyTxnSelected = useUIStore((s) => s.selectedTransactionIds.size > 0)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  // The same menu opens two ways: right-click anchors to the pointer, the
  // "more" button to the button. Both are anchors the placement hook accepts.
  const [contextAnchor, setContextAnchor] = useState<AnchorSource>(ORIGIN)
  const [contextAlignRight, setContextAlignRight] = useState(false)
  const [approveMenuOpen, setApproveMenuOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const eyeRef = useRef<HTMLButtonElement>(null)

  const isOutflow = txn.amount < 0
  const outflow = isOutflow ? Math.abs(txn.amount) : 0
  const inflow = !isOutflow ? txn.amount : 0

  const payeeName = transactionDisplayPayee(txn, payeeMap, accountMap)

  const categoryLabel = categoryCellLabel(txn, categoryLabels, accountOnBudget)

  const isEditing = (field: string) =>
    editingField?.transactionId === txn.id && editingField.field === field

  const isReconciled = txn.cleared === 'reconciled'
  const accountLock = accountCellLock(txn, accountLabel !== undefined)
  const isPending = txn.cleared === 'pending'
  const clearedState = clearedCellState(txn)
  /** The AI wrote this row and nobody has looked at it yet. Drives the row's
   *  accent edge AND the sparkle in the status cluster — one spelling, because
   *  an edge that outlives its glyph is a row that looks unfinished forever. */
  const isAIReview = !txn.approved && !!txn.created_via?.startsWith('ai')

  const dateProvenance =
    [
      txn.bank_posted_date && txn.bank_posted_date !== txn.date
        ? `Bank posted ${formatDate(txn.bank_posted_date)}.`
        : null,
      txn.entered_date && txn.entered_date !== txn.date
        ? `Originally entered ${formatDate(txn.entered_date)}.`
        : null,
    ]
      .filter(Boolean)
      .join(' ') || null

  // Only rows entered from a schedule fetch the schedules (the query is
  // disabled otherwise), and the list is shared with the register's upcoming
  // rows, so this costs nothing extra.
  const { data: schedules } = useScheduledTransactions(
    txn.scheduled_transaction_id ? budgetId : null
  )
  const schedule = txn.scheduled_transaction_id
    ? schedules?.find((s) => s.id === txn.scheduled_transaction_id)
    : undefined
  const scheduleLabel = schedule
    ? `Entered from schedule: ${schedule.payee_id ? (payeeMap.get(schedule.payee_id) ?? 'schedule') : 'schedule'} · ${schedule.frequency}`
    : 'Entered from a schedule'

  function toggleCleared() {
    const next = txn.cleared === 'cleared' ? 'uncleared' : 'cleared'
    updateTxn.mutate({ id: txn.id, cleared: next })
  }

  async function handleUnreconcile() {
    const ok = await confirmAsync({
      title: 'Unlock this reconciled transaction?',
      message: 'It will return to cleared and become editable again.',
      confirmLabel: 'Unlock',
    })
    if (ok) unreconcileTxn.mutate(txn.id)
  }

  // Tab from a cell: the next cell this row can edit opens, or editing
  // ends past the last one. The rule lives in fieldOrder.ts.
  function advance(from: EditableField, direction: 1 | -1) {
    const next = nextEditableField(from, direction, {
      isTransfer: !!txn.transfer_id,
      isSplit: txn.is_split,
      onBudget: !!accountOnBudget,
      accountMovable: accountLock.movable,
    })
    if (next) startEditing(txn.id, next)
    else stopEditing()
  }

  function commitField(field: string, value: unknown) {
    if (value !== undefined) {
      updateTxn.mutate({ id: txn.id, [field]: value } as Parameters<typeof updateTxn.mutate>[0])
    }
    stopEditing()
  }

  /** A click on an amount cell. A split's total is its lines' sum, so it is
   *  corrected where the lines are — the split editor — and not in a cell of
   *  its own: typed here, the server refused the save. */
  function editAmount(field: 'outflow' | 'inflow') {
    if (isMobile || isReconciled) return
    if (txn.is_split) onStartSplit(txn)
    else startEditing(txn.id, field)
  }

  function commitAmount(raw: string, sign: 1 | -1) {
    const num = parseAmountExpressionInput(raw)
    if (!isNaN(num) && num !== 0) {
      updateTxn.mutate({ id: txn.id, amount: num * sign })
    }
    stopEditing()
  }

  function handleContextMenu(e: React.MouseEvent) {
    e.preventDefault()
    if (isMobile) return // long-press enters selection mode instead
    setContextAnchor({ x: e.clientX, y: e.clientY })
    setContextAlignRight(false)
    setContextMenuOpen(true)
  }

  // Mobile: tap opens the editor (or toggles selection while selecting);
  // long-press starts selection mode. Inline cell editing is desktop-only.
  function handleMobileTap(e: React.MouseEvent) {
    const target = e.target as Element
    if (target.closest('input, button, a')) return
    if (anyTxnSelected) {
      onSelect(txn.id, false)
      return
    }
    onEdit(txn)
  }

  const longPress = useLongPress(() => {
    if (!anyTxnSelected) onSelect(txn.id, false)
  }, handleMobileTap)

  function handleMoreClick(e: React.MouseEvent) {
    e.stopPropagation()
    setContextAnchor(moreRef)
    setContextAlignRight(true)
    setContextMenuOpen(true)
  }

  function handleEyeClick(e: React.MouseEvent) {
    e.stopPropagation()
    setApproveMenuOpen(true)
  }

  async function handleDelete() {
    if (!(await confirmDeleteTransaction(txn.id))) return
    const { batchId } = await deleteTxn.mutateAsync({ id: txn.id, accountId: txn.account_id })
    notify('Transaction deleted', batchId ? { batch: batchId } : null)
  }

  function handleApproveAction(id: string) {
    if (id === 'approve') updateTxn.mutate({ id: txn.id, approved: true })
    else if (id === 'delete') void handleDelete()
  }

  function handleContextAction(id: string) {
    switch (id) {
      case 'edit':
        onEdit(txn)
        break
      case 'unlock':
        void handleUnreconcile()
        break
      case 'split':
        onStartSplit(txn)
        break
      case 'duplicate':
        onDuplicate(txn)
        break
      case 'make_repeating':
        onMakeRepeating(txn)
        break
      case 'enter_now':
        // Out of pending and approved in one step: pressing it is looking at
        // the row. Entered alone, the row became posted-and-unapproved and the
        // account asked to approve what the person had just acted on.
        updateTxn.mutate({ id: txn.id, cleared: 'uncleared', approved: true })
        break
      case 'approve':
        updateTxn.mutate({ id: txn.id, approved: true })
        break
      case 'delete':
        void handleDelete()
        break
    }
  }

  // Real payees, then the accounts this row could transfer to under their
  // own heading. Both halves are load-bearing filters: a transfer payee is
  // never offered as a payee (rowOptions), and a destination says it is one
  // — a payee genuinely named "Online Transfer" used to be indistinguishable
  // from a transfer to an account.
  const payeeOpts = useMemo(
    () => [
      ...payeeOptions(payees),
      ...(mayBecomeTransfer(txn) ? transferOptions(accounts, txn.account_id) : []),
    ],
    [payees, accounts, txn]
  )
  // Each envelope's Available in the month this row is dated in. Asked only
  // while the cell is open, so a register of closed rows fetches nothing.
  const categoryCellOpen = isEditing('category')
  const { hintOf } = useCategoryAvailable(categoryCellOpen ? budgetId : null, txn.date)
  const categoryOpts = useMemo(
    () =>
      withHints(
        filingCategoryOptions(categories, categoryGroups),
        categoryCellOpen ? hintOf : undefined
      ),
    [categories, categoryGroups, categoryCellOpen, hintOf]
  )

  function handleCategoryChange(id: string | null) {
    commitField('category_id', id)
  }

  /** A destination opens the conversion dialog; a payee is committed. The
   *  two cannot be confused — `transferOptions` ids carry a prefix no payee
   *  id can hold. */
  function handlePayeeChange(id: string | null) {
    const accountId = transferOptionAccountId(id)
    if (accountId) {
      stopEditing()
      onMakeTransfer(txn, accountId)
      return
    }
    commitField('payee_id', id)
  }

  async function handleCreatePayee(name: string): Promise<ComboboxOption | void> {
    if (!name.trim()) return
    const payee = await createPayee.mutateAsync(name.trim())
    return { id: payee.id, label: payee.name }
  }

  async function handleCreateCategory(name: string): Promise<ComboboxOption | void> {
    const defaultGroup = categoryGroups.find((g) => !g.is_archived && !g.is_system)
    if (!defaultGroup || !name.trim()) return
    const cat = await createCat.mutateAsync({
      category_group_id: defaultGroup.id,
      name: name.trim(),
    })
    return { id: cat.id, label: cat.name, group: defaultGroup.name }
  }

  const categorySplitFooter = !isReconciled ? (
    <button
      data-raw-control="option"
      className="combobox__footer-action"
      type="button"
      onMouseDown={(e) => {
        e.preventDefault()
        onStartSplit(txn)
        stopEditing()
      }}
    >
      <Split size={12} />
      Split (Multiple Categories)
    </button>
  ) : undefined

  const contextItems = ROW_CONTEXT_ITEMS.filter((item) => {
    if (item.id === 'split') return !isReconciled
    if (item.id === 'enter_now') return isPending
    if (item.id === 'approve') return txn.awaiting_approval
    if (item.id === 'unlock') return isReconciled
    // The server refuses to delete a reconciled row; offering it and then
    // failing silently was worse than not offering it.
    if (item.id === 'delete') return !isReconciled
    return true
  })

  return (
    <div
      data-txn-id={txn.id}
      className={`transaction-row ${isSelected ? 'transaction-row--selected' : ''} ${anyTxnSelected ? 'transaction-row--any-selected' : ''} ${txn.awaiting_approval ? 'unapproved' : ''} ${isAIReview ? 'transaction-row--ai-review' : ''} ${isReconciled ? 'reconciled' : ''} ${isPending ? 'pending' : ''} ${txn.cleared === 'cleared' ? 'cleared' : ''} ${txn.cleared === 'uncleared' ? 'uncleared' : ''} ${highlighted ? 'transaction-row--highlighted' : ''}`}
      role="row"
      onDoubleClick={() => !isMobile && onEdit(txn)}
      onContextMenu={handleContextMenu}
      {...(isMobile ? longPress : {})}
      {...keepsSelection}
    >
      {/* Checkbox */}
      <div className="txn-col txn-col--checkbox" onClick={(e) => e.stopPropagation()}>
        {/* The click, not onCheckedChange: a shift-click selects the run
            from the last row picked, and only the click carries the key. */}
        <Checkbox
          className="txn-checkbox"
          checked={isSelected}
          aria-label={`Select ${payeeName || 'transaction'}`}
          onClick={(e) => {
            e.stopPropagation()
            onSelect(txn.id, e.shiftKey)
          }}
        />
      </div>

      {/* Status icons */}
      <div className="txn-col txn-col--status" onClick={(e) => e.stopPropagation()}>
        {/* The served rule: a pending row is on its way, not waiting — it is
            asked for approval once it posts (or by Enter Now). */}
        {txn.awaiting_approval && (
          <Tooltip content="Unapproved — click to approve or delete">
            <button
              data-raw-control="mark"
              ref={eyeRef}
              className="txn-status-icon txn-status-icon--unapproved"
              onClick={handleEyeClick}
              aria-label="Unapproved transaction"
              aria-haspopup="menu"
            >
              <Eye size={12} />
            </button>
          </Tooltip>
        )}
        {/* Separates an AI-extracted row from an unapproved bank import: both
            are dimmed and carry the warning eye, but only one of them was
            read off a photo and may have got the details wrong. Accent
            Sparkles is the app's established "AI" pairing (header badge,
            review banner). Non-interactive — tapping the row already opens
            the review modal, and the cluster is crowded enough. Drops away on
            approve, like every other glyph here: it means "this needs you". */}
        {isAIReview && (
          <Tooltip content="Extracted from an image by AI — needs review">
            <span
              className="txn-status-icon txn-status-icon--ai"
              role="img"
              aria-label="Extracted from an image by AI — needs review"
            >
              <Sparkles size={12} />
            </span>
          </Tooltip>
        )}
        {txn.scheduled_transaction_id && (
          <Tooltip content={scheduleLabel}>
            <span
              className="txn-status-icon txn-status-icon--scheduled"
              role="img"
              aria-label={scheduleLabel}
            >
              <CalendarClock size={11} />
            </span>
          </Tooltip>
        )}
        {/* The app wrote this row from the loan's terms; the lender's own
            interest row replaces it. Provenance, same weight as the schedule
            glyph — it explains the row, it does not ask for anything. */}
        {txn.projected_interest_month && (
          <Tooltip content={PROJECTED_INTEREST_LABEL}>
            <span
              className="txn-status-icon txn-status-icon--projected"
              role="img"
              aria-label={PROJECTED_INTEREST_LABEL}
            >
              <Percent size={11} />
            </span>
          </Tooltip>
        )}
        {/* Dated before the import month, arrived after it: counts in the
            import month (served `counts_in_month`). Provenance, same weight
            as the schedule glyph. */}
        {countsInAnotherMonth(txn) && (
          <Tooltip content={lateArrivalLabel(txn.counts_in_month)}>
            <span
              className="txn-status-icon txn-status-icon--late-arrival"
              role="img"
              aria-label={lateArrivalLabel(txn.counts_in_month)}
            >
              <CalendarArrowUp size={11} />
            </span>
          </Tooltip>
        )}
        {/* Typed in by hand, and no bank record backs it yet. Once the bank
            matches it, BankRecordIcon's Link2 says so instead. Provenance,
            same weight as the schedule glyph. */}
        {isUnmatchedManualEntry(txn) && (
          <Tooltip content={MANUAL_ENTRY_LABEL}>
            <span
              className="txn-status-icon txn-status-icon--manual"
              role="img"
              aria-label={MANUAL_ENTRY_LABEL}
            >
              <PencilLine size={11} />
            </span>
          </Tooltip>
        )}
        <BankRecordIcon transaction={txn} />
        {/* Mobile cards only show the icon when an image exists (view); adding
            happens through the editor. Desktop always offers add-or-view. */}
        {(!isMobile || hasAttachment) && (
          <RowAttachmentButton transactionId={txn.id} hasAttachment={!!hasAttachment} />
        )}
        {/* Mobile card hides the cleared column; surface non-default states read-only */}
        {isMobile && txn.cleared === 'cleared' && (
          <span className="txn-status-icon txn-status-icon--cleared" title="Cleared">
            <CheckCircle size={12} />
          </span>
        )}
        {isMobile && isReconciled && (
          <span className="txn-status-icon txn-status-icon--reconciled" title="Reconciled">
            <Lock size={12} />
          </span>
        )}
        {isMobile && clearedState === 'bank_pending' && (
          <span className="txn-status-icon" title={CLEARED_CELL.bank_pending.name}>
            <CircleDashed size={12} />
          </span>
        )}
        {approveMenuOpen && (
          <ContextMenu
            items={APPROVE_MENU_ITEMS}
            onSelect={handleApproveAction}
            onClose={() => setApproveMenuOpen(false)}
            anchor={eyeRef}
          />
        )}
      </div>

      {/* Date */}
      <div
        className="txn-col txn-col--date"
        onClick={() => !isMobile && !isReconciled && startEditing(txn.id, 'date')}
      >
        {isEditing('date') ? (
          <DatePicker
            value={txn.date}
            onChange={(date) => commitField('date', date)}
            onClose={stopEditing}
            onTabOut={(d) => advance('date', d)}
          />
        ) : dateProvenance ? (
          <Tooltip content={dateProvenance}>
            <span>{formatDate(txn.date)}</span>
          </Tooltip>
        ) : (
          formatDate(txn.date)
        )}
      </div>

      <AccountCell
        transaction={txn}
        budgetId={budgetId}
        accounts={accounts}
        label={accountLabel}
        color={accountColor}
        lock={accountLock}
        isEditing={isEditing('account')}
        isMobile={isMobile}
        onStartEdit={() => startEditing(txn.id, 'account')}
        onStopEdit={stopEditing}
        onTabOut={(d) => advance('account', d)}
      />

      {/* Payee */}
      <div
        className="txn-col txn-col--payee txn-text-clip"
        onClick={() =>
          !isMobile && !isReconciled && !txn.transfer_id && startEditing(txn.id, 'payee')
        }
      >
        {isEditing('payee') ? (
          <Combobox
            value={txn.payee_id}
            options={payeeOpts}
            onChange={handlePayeeChange}
            onCreateNew={handleCreatePayee}
            createLabel="New Payee…"
            placeholder="Search payees…"
            autoFocus
            onBlurClose={stopEditing}
            onTabOut={(d) => advance('payee', d)}
          />
        ) : txn.import_description ? (
          <Tooltip content={txn.import_description} block className="txn-text-clip">
            <span className="txn-cell-text">{payeeName}</span>
          </Tooltip>
        ) : (
          <span className="txn-cell-text">{payeeName}</span>
        )}
      </div>

      {/* Category */}
      <div
        className="txn-col txn-col--category txn-text-clip"
        onClick={() => {
          // The rule is categoryCell.ts's; the split lines drawn under this
          // row open the same way.
          const action = categoryCellAction(txn, { isMobile, accountOnBudget })
          if (action === 'edit') onEdit(txn)
          else if (action === 'split') onStartSplit(txn)
          else if (action === 'category') startEditing(txn.id, 'category')
        }}
      >
        {isEditing('category') ? (
          <Combobox
            value={txn.category_id}
            options={categoryOpts}
            onChange={handleCategoryChange}
            onCreateNew={handleCreateCategory}
            createLabel="New Category…"
            footerSlot={categorySplitFooter}
            placeholder="Search categories…"
            autoFocus
            onBlurClose={stopEditing}
            onTabOut={(d) => advance('category', d)}
          />
        ) : categoryLabel.kind === 'split' ? (
          <Tooltip content="Split — click to view and edit the lines">
            <span className="txn-cell-text txn-split-label">
              <ChevronRight size={11} className="txn-split-label__chevron" aria-hidden />
              Split Transaction
            </span>
          </Tooltip>
        ) : categoryLabel.kind === 'category' ? (
          // Two envelopes can share a name in different groups; the hover
          // says which one this is.
          <Tooltip content={categoryCellHover(categoryLabel)} block className="txn-text-clip">
            <span className="txn-cell-text">{categoryLabel.name}</span>
          </Tooltip>
        ) : categoryLabel.kind === 'needs-category' ? (
          // `prior_category_name` is provenance, never a category: this row
          // IS uncategorized and the chip says so. The hint only answers
          // "why did this suddenly need filing?" for rows a category delete
          // emptied — without it they look like a gap the user forgot about.
          <span className="txn-needs-category">
            {categoryCellText(categoryLabel)}
            {categoryLabel.was && (
              <span className="txn-needs-category__was">was {categoryLabel.was}</span>
            )}
          </span>
        ) : categoryLabel.kind === 'transfer' ? (
          // No category and none needed, on a budget account: the only way
          // that happens is a transfer between two on-budget accounts —
          // internal money movement, not a gap. (The categorized side of a
          // spending transfer lives on the on-budget leg.)
          //
          // This used to read `transfer_id !== null`, which recognises only a
          // transfer whose partner also imported, so every unpaired leg wore
          // the amber chip. The server decides now; see `needs_category`.
          <span className="txn-cell-text">{categoryCellText(categoryLabel)}</span>
        ) : (
          // Off-budget accounts don't use categories at all
          <span className="txn-cell-text" title="Tracking accounts don't use categories">
            {categoryCellText(categoryLabel)}
          </span>
        )}
      </div>

      {/* Memo */}
      <div
        className="txn-col txn-col--memo txn-text-clip"
        onClick={() => !isMobile && !isReconciled && startEditing(txn.id, 'memo')}
      >
        {isEditing('memo') ? (
          <InlineInput
            value={txn.memo ?? ''}
            onCommit={(val) => commitField('memo', val || null)}
            onCancel={stopEditing}
            onTabOut={(d) => advance('memo', d)}
            placeholder="Add memo…"
          />
        ) : txn.memo ? (
          // The only place a clipped memo is readable without opening the
          // editor — so it must not take a second to appear.
          <Tooltip content={txn.memo} block className="txn-text-clip">
            <span className="txn-cell-text">{txn.memo}</span>
          </Tooltip>
        ) : (
          <span className="txn-cell-text" />
        )}
      </div>

      {/* Outflow */}
      <div className="txn-col txn-col--outflow tabular" onClick={() => editAmount('outflow')}>
        {isEditing('outflow') ? (
          <InlineInput
            value={outflow > 0 ? toAmountInput(outflow) : ''}
            onCommit={(val) => commitAmount(val, -1)}
            onCancel={stopEditing}
            onTabOut={(d) => advance('outflow', d)}
            type="currency"
            placeholder="0.00"
          />
        ) : outflow > 0 ? (
          <span className="txn-outflow">{formatMoney(outflow)}</span>
        ) : Number(txn.amount) === 0 ? (
          // Neither out nor in. Two blank cells read as an amount gone missing.
          <span>{formatMoney(0)}</span>
        ) : (
          ''
        )}
      </div>

      {/* Inflow */}
      <div className="txn-col txn-col--inflow tabular" onClick={() => editAmount('inflow')}>
        {isEditing('inflow') ? (
          <InlineInput
            value={inflow > 0 ? toAmountInput(inflow) : ''}
            onCommit={(val) => commitAmount(val, 1)}
            onCancel={stopEditing}
            onTabOut={(d) => advance('inflow', d)}
            type="currency"
            placeholder="0.00"
          />
        ) : inflow > 0 ? (
          <span className="txn-inflow">{formatMoney(inflow)}</span>
        ) : (
          ''
        )}
      </div>

      {/* Cleared */}
      <div className="txn-col txn-col--cleared">
        {clearedState === 'reconciled' ? (
          <Tooltip content={CLEARED_CELL.reconciled.tooltip}>
            <button
              data-raw-control="mark"
              className="txn-cleared-btn txn-cleared-btn--locked"
              onClick={(e) => {
                e.stopPropagation()
                handleUnreconcile()
              }}
              aria-label={CLEARED_CELL.reconciled.label}
            >
              <Lock size={12} />
            </button>
          </Tooltip>
        ) : clearedState === 'pending' ? (
          <Tooltip content={CLEARED_CELL.pending.tooltip}>
            <span
              className="txn-cleared-btn txn-cleared-btn--pending"
              role="img"
              aria-label={CLEARED_CELL.pending.label}
            >
              <Clock size={14} />
            </span>
          </Tooltip>
        ) : (
          <Tooltip content={CLEARED_CELL[clearedState].tooltip}>
            <button
              data-raw-control="mark"
              className={`txn-cleared-btn ${clearedState === 'cleared' ? 'cleared' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleCleared()
              }}
              aria-label={CLEARED_CELL[clearedState].label}
            >
              {clearedState === 'cleared' ? (
                <CheckCircle size={14} />
              ) : clearedState === 'bank_pending' ? (
                // Dashed, not a colour: the state is told apart by shape, so
                // it costs no contrast in any of the forty themes.
                <CircleDashed size={14} />
              ) : (
                <Circle size={14} />
              )}
            </button>
          </Tooltip>
        )}
        <Tooltip content="More actions">
          <button
            data-raw-control="mark"
            ref={moreRef}
            className="txn-more-btn"
            onClick={handleMoreClick}
            aria-label="More actions"
          >
            <MoreHorizontal size={12} />
          </button>
        </Tooltip>
      </div>

      {balanceColumn && (
        <div className="txn-col txn-col--balance tabular">{formatMoneyOrDash(runningBalance)}</div>
      )}

      {contextMenuOpen && (
        <ContextMenu
          items={contextItems}
          onSelect={handleContextAction}
          onClose={() => setContextMenuOpen(false)}
          anchor={contextAnchor}
          alignRight={contextAlignRight}
        />
      )}
    </div>
  )
}, txnPropsEqual)
