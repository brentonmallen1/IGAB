import { filingCategoryOptions } from '../../../utils/categoryPickers'
import { withHints } from '../../../utils/categoryHints'
import { rowMayCarryCategory } from '../../../utils/rowCategoryRule'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import toast from 'react-hot-toast'
import { useUndoToast } from '../../../utils/toastUndo'
import { useCategoryAvailable } from '../../../hooks/useCategoryAvailable'
import { AvailableChangeToast } from './AvailableChangeToast'
import {
  CalendarDays,
  Camera,
  ChevronRight,
  FileText,
  Images,
  MessageSquareText,
  Sparkles,
  Split,
  StickyNote,
  X,
} from 'lucide-react'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import {
  SelectionSheet,
  type SelectionSheetOption,
} from '../../common/SelectionSheet/SelectionSheet'
import { ConfirmSheet } from '../../common/ConfirmSheet/ConfirmSheet'
import { useCreateTransaction } from '../../../api/transactions'
import { confirmFutureOverspend } from '../../../api/budgets'
import {
  ATTACHMENT_ACCEPT,
  acceptAttachable,
  uploadFilesToTransaction,
} from '../../../api/attachments'
import { useAIStatus } from '../../../api/ai'
import { useSubmitReceipt } from '../../../api/aiJobs'
import { NLQuickEntry } from '../../ai/NLQuickEntry'
import { queuedMessage } from '../../ai/queuedMessage'
import { oneReceiptRefusal } from '../../ai/oneReceipt'
import { useCreatePayee, useNearbyPayees, usePayees } from '../../../api/payees'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { useAccounts } from '../../../api/accounts'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useCurrentPosition } from '../../../hooks/useCurrentPosition'
import { useCategoryGuessFill } from '../../../hooks/useCategoryGuessFill'
import { useIsTouch } from '../../../hooks/useMediaQuery'
import { useFormatters } from '../../../hooks/useFormatters'
import { getCurrencySymbol, signedMoney } from '../../../utils/money'
import {
  centsToInputString,
  evaluateExpressionCents,
  expressionToCents,
  isAmountExpression,
} from '../../../utils/amountExpression'
import { checkSplit } from '../../../utils/splits'
import { PhoneSplit } from '../SplitSheet/PhoneSplit'
import { randomUUID } from '../../../utils/uuid'
import type { SplitDraft } from '../../../stores/transactionEditStore'
import { AmountInput } from '../../common/AmountInput/AmountInput'
import { today, yesterday } from '../../../utils/dates'
import { hapticTick } from '../../../utils/haptics'
import { Banner, Button, DateChip, IconButton, Input, SegmentedControl, ToggleChip } from '../../ui'
import './QuickAddSheet.css'
import { apiErrorMessage } from '../../../api/client'
import { accountPicker, openAccounts, recentAccounts } from '../../../utils/accountLists'
import { choosablePayees } from '../../../utils/payees'

type Direction = 'outflow' | 'inflow'

/** What tapping Scan, Describe or Save goes on to do once the account it
 *  asked for is chosen. */
type AfterAccount = 'scan' | 'describe' | 'save' | 'save-another'

/** Two empty legs — a split of one is just a category. */
function freshSplits(): SplitDraft[] {
  return [
    { tempId: randomUUID(), amount: '', categoryId: null, memo: '' },
    { tempId: randomUUID(), amount: '', categoryId: null, memo: '' },
  ]
}

/**
 * The bottom-nav ＋ flow: fastest possible transaction entry at the checkout
 * line. Amount first, payee memory prefills the category, account sticks
 * across entries.
 */
export function QuickAddSheet() {
  const { formatMoney, formatDayMonth, settings } = useFormatters()
  const notify = useUndoToast()
  const currencySymbol = getCurrencySymbol(settings.currencyCode).trim()
  const open = useUIStore((s) => s.quickAddOpen)
  const closeQuickAdd = useUIStore((s) => s.closeQuickAdd)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const recentAccountIds = useAppStore((s) => s.recentAccountIds)
  const noteAccountUsed = useAppStore((s) => s.noteAccountUsed)
  const locationEnabled = useAppStore((s) => s.locationEnabled)
  const isTouch = useIsTouch()

  // Opt-in: one-shot fix while the sheet is open; silent null on denial/timeout
  const coords = useCurrentPosition(open && locationEnabled)

  const { data: payees = [] } = usePayees(open ? budgetId : null)
  const { data: categories = [] } = useCategories(open ? budgetId : null)
  const { data: categoryGroups = [] } = useCategoryGroups(open ? budgetId : null)
  const { data: accounts = [] } = useAccounts(open ? budgetId : null)
  const createTxn = useCreateTransaction(budgetId ?? '')
  const createPayee = useCreatePayee(budgetId ?? '')
  const { data: nearbyPayees = [] } = useNearbyPayees(open ? budgetId : null, coords)
  const aiStatus = useAIStatus()
  // Unknown until the status loads: offer the choice, and the server says
  // if it is too many.
  const maxViews = aiStatus.data?.receipt_max_views ?? Infinity
  const submitReceipt = useSubmitReceipt(budgetId ?? '')

  const [amount, setAmount] = useState('')
  const [direction, setDirection] = useState<Direction>('outflow')
  const [payeeId, setPayeeId] = useState<string | null>(null)
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [isSplit, setIsSplit] = useState(false)
  const [splits, setSplits] = useState<SplitDraft[]>(() => freshSplits())
  const [accountId, setAccountId] = useState<string | null>(null)
  const [date, setDate] = useState(today())
  const [memo, setMemo] = useState('')
  const [memoOpen, setMemoOpen] = useState(false)
  const [payeeSheetOpen, setPayeeSheetOpen] = useState(false)
  const [categorySheetOpen, setCategorySheetOpen] = useState(false)
  // The split's own full-screen editor, with its own category picker.
  const [splitSheetOpen, setSplitSheetOpen] = useState(false)
  const [accountSheetOpen, setAccountSheetOpen] = useState(false)
  // Scan or Save was tapped before an account was chosen. The Account row
  // carries a warning until it is answered, so a dismissed picker still says
  // what is waiting on it.
  const [accountAskedFor, setAccountAskedFor] = useState<AfterAccount | null>(null)
  // What the account picker was opened for: choosing an account carries it
  // on. A ref, not state — it is read inside the same tap that picks.
  const afterAccountRef = useRef<AfterAccount | null>(null)
  // Scan or Describe is asking for an account right now — the picker then
  // offers "Decide later" as well, which hands the entry off with none (it
  // waits in AI Activity until the card on a receipt or a person says where
  // it goes). State, not the ref: the picker's options are drawn from it.
  const [mayDecideLater, setMayDecideLater] = useState(false)
  // The account Describe was opened with — null when it was decided later.
  const [nlAccountId, setNlAccountId] = useState<string | null>(null)
  // Receipts photographed before an account was chosen. The photo comes
  // first and the account after it: the camera has to open inside the tap,
  // and our own picker does not. Held until the account is answered, and
  // kept if the picker is dismissed — a photo taken is never thrown away
  // by closing a sheet.
  // Each entry is one receipt: its photos, every one a view of it.
  const [awaitingAccount, setAwaitingAccount] = useState<File[][]>([])
  // Two or more photos picked to scan, held while the person says whether
  // they are one receipt or several (receiptsPicked).
  const [pickedPhotos, setPickedPhotos] = useState<File[]>([])
  const [saving, setSaving] = useState(false)
  const [nlEntryOpen, setNlEntryOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  // Receipts whose upload failed, with the account they were going to
  // (null: placed by the receipt). Held so the photo survives a bad
  // connection — clearing the file input would otherwise discard it. The
  // account travels with them: Retry used to read the form's account, so a
  // failed "decide later" scan could never be retried at all.
  const [failedScans, setFailedScans] = useState<{
    receipts: File[][]
    account: string | null
  } | null>(null)
  const [scanTotal, setScanTotal] = useState(0)
  const [scanDone, setScanDone] = useState(0)
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const libraryInputRef = useRef<HTMLInputElement>(null)
  const aiScanInputRef = useRef<HTMLInputElement>(null)
  const amountInputRef = useRef<HTMLInputElement>(null)

  // Object URLs for receipt previews, revoked when files change/unmount
  const previews = useMemo(() => pendingFiles.map((f) => URL.createObjectURL(f)), [pendingFiles])
  useEffect(() => {
    return () => previews.forEach((url) => URL.revokeObjectURL(url))
  }, [previews])

  const choosable = useMemo(() => openAccounts(accounts), [accounts])
  const recent = useMemo(
    () => recentAccounts(choosable, recentAccountIds),
    [choosable, recentAccountIds]
  )

  // Fresh entry each time the sheet opens; the account is picked every time
  useEffect(() => {
    if (!open) return
    setAmount('')
    setDirection('outflow')
    setPayeeId(null)
    setCategoryId(null)
    setIsSplit(false)
    setSplits(freshSplits())
    setSplitSheetOpen(false)
    setMemo('')
    setMemoOpen(false)
    setDate(today())
    setSaving(false)
    setPendingFiles([])
    setDiscardOpen(false)
    setFailedScans(null)
    setAwaitingAccount([])
    setPickedPhotos([])
    setScanTotal(0)
    setScanDone(0)
    setAccountAskedFor(null)
    // No account, deliberately: a pre-selected one is a choice nobody made,
    // and receipts went to whichever account the last entry happened to use.
    // Save and Scan ask for it rather than assume one.
    setAccountId(null)
  }, [open])

  const payeeOptions = useMemo<SelectionSheetOption[]>(
    () => choosablePayees(payees).map((p) => ({ id: p.id, label: p.name })),
    [payees]
  )

  const nearbyOptions = useMemo<SelectionSheetOption[]>(
    () =>
      nearbyPayees.map((p) => ({
        id: p.id,
        label: p.name,
        hint:
          p.distance_m < 950
            ? `~${Math.round(p.distance_m / 10) * 10} m`
            : `~${(p.distance_m / 1000).toFixed(1)} km`,
      })),
    [nearbyPayees]
  )

  // Most recently used payees — the checkout-line shortlist. Nearby (GPS) wins
  // the top slot when available; recent covers the no-location case.
  const recentOptions = useMemo<SelectionSheetOption[]>(() => {
    const nearbyIds = new Set(nearbyPayees.map((p) => p.id))
    return choosablePayees(payees)
      .filter((p) => p.last_used && !nearbyIds.has(p.id))
      .sort((a, b) => b.last_used!.localeCompare(a.last_used!))
      .slice(0, 6)
      .map((p) => ({ id: p.id, label: p.name }))
  }, [payees, nearbyPayees])

  const accountChoices = useMemo(() => accountPicker(choosable, recent), [choosable, recent])

  const payeeName = payeeId ? (payees.find((p) => p.id === payeeId)?.name ?? '') : ''
  const categoryName = categoryId ? (categories.find((c) => c.id === categoryId)?.name ?? '') : ''
  const accountName = accountId ? (accounts.find((a) => a.id === accountId)?.name ?? '') : ''
  // One rule (utils/rowCategoryRule): tracking rows carry no category, so
  // neither the field nor payee-memory prefill is offered for them.
  const canCategorize = rowMayCarryCategory(
    accountId ? (accounts.find((a) => a.id === accountId)?.on_budget ?? true) : true
  )

  // Available in the month the row is dated, for the picker, the row and the
  // after-save toast. Unfetched only where no category can be chosen (a
  // tracking account). It waited for an account from when one was
  // pre-selected; with none chosen until Save, the envelope's balance never
  // showed while the envelope was being picked.
  const { balances, hintOf, hintFor, readServerBalance } = useCategoryAvailable(
    open && canCategorize ? budgetId : null,
    date
  )
  const categoryHint = canCategorize ? hintFor(categoryId) : undefined

  const categoryOptions = useMemo<SelectionSheetOption[]>(
    () =>
      withHints(
        filingCategoryOptions(categories, categoryGroups),
        canCategorize ? hintOf : undefined
      ),
    [categories, categoryGroups, canCategorize, hintOf]
  )

  function handlePayeePicked(id: string | null) {
    setPayeeId(id)
    // Payee memory is the server's rule, asked once there is an amount
    // (hooks/useCategoryGuessFill) — still overridable, never overriding.
    if (id) categoryGuess.payeePicked(id)
  }

  function chooseCategory(id: string | null) {
    categoryGuess.choose(id)
  }

  function addFiles(list: FileList | null) {
    const accepted = acceptAttachable(list ?? [])
    if (accepted.length) setPendingFiles((prev) => [...prev, ...accepted])
  }

  /** Scan or Save with no account chosen: ask for it rather than sit
   *  disabled — a greyed-out button with no reason on screen reads as broken. */
  function askForAccount(next: AfterAccount) {
    setAccountAskedFor(next)
    afterAccountRef.current = next
    setMayDecideLater(next === 'scan' || next === 'describe')
    setAccountSheetOpen(true)
  }

  /** The photo first, always: the camera opens inside this tap, and the
   *  account is asked once the photos are back (receiptsPicked). */
  function startScan() {
    aiScanInputRef.current?.click()
  }

  /** Photos chosen. One is one receipt. Two or more could be a stack of
   *  receipts or several photos of one long or crumpled receipt, and only
   *  the person knows which, so the sheet asks (photosAreReceipts). */
  function receiptsPicked(files: File[]) {
    const accepted = acceptAttachable(files)
    if (accepted.length === 0) return
    if (accepted.length === 1) scanOrAskForAccount([accepted])
    else setPickedPhotos(accepted)
  }

  /** The answer: `true` makes every photo its own receipt; `false`, one
   *  receipt the server reads from all of them. */
  function photosAreReceipts(separate: boolean) {
    const photos = pickedPhotos
    setPickedPhotos([])
    scanOrAskForAccount(separate ? photos.map((photo) => [photo]) : [photos])
  }

  /** Upload against the form's account, or ask for one. */
  function scanOrAskForAccount(receipts: File[][]) {
    if (accountId) {
      void scanReceipts(receipts, accountId)
      return
    }
    setAwaitingAccount(receipts)
    askForAccount('scan')
  }

  /** The held receipts, handed over once: a second answer finds none. */
  function takeAwaiting(): File[][] {
    const files = awaitingAccount
    setAwaitingAccount([])
    return files
  }

  /** Describe asks for the account the way Scan does, and may decide later. */
  function startDescribe() {
    if (!accountId) {
      askForAccount('describe')
      return
    }
    setNlAccountId(accountId)
    setNlEntryOpen(true)
  }

  /** Scan or Describe with no account: the entry waits, unplaced, in AI
   *  Activity. */
  function decideLater() {
    const next = afterAccountRef.current
    afterAccountRef.current = null
    setAccountAskedFor(null)
    setMayDecideLater(false)
    setAccountSheetOpen(false)
    if (next === 'describe') {
      setNlAccountId(null)
      setNlEntryOpen(true)
      return
    }
    void scanReceipts(takeAwaiting(), null)
  }

  function chooseAccount(id: string) {
    setAccountId(id)
    setAccountAskedFor(null)
    setMayDecideLater(false)
    const next = afterAccountRef.current
    afterAccountRef.current = null
    if (next === 'scan') void scanReceipts(takeAwaiting(), id)
    else if (next === 'describe') {
      setNlAccountId(id)
      setNlEntryOpen(true)
    }
    // The render that knows the new account has not happened yet, so the
    // save is handed it directly.
    else if (next === 'save') void save(false, id)
    else if (next === 'save-another') void save(true, id)
  }

  /**
   * Queue receipts for server-side extraction.
   *
   * One request per receipt, carrying all of that receipt's photos, and
   * the receipts sent one after another: after downscaling each file is
   * small, so the round trips cost little, and one dropped connection then
   * loses one receipt instead of the whole stack. Anything
   * that fails is KEPT in `failedScans` so the user can retry it — the photo
   * is usually taken at a checkout on poor cellular, which is exactly when
   * silently discarding it would hurt most.
   *
   * `account` null: the receipt places itself — the card ending on it, or it
   * waits in AI Activity for a person to say. Every photo has already been
   * through acceptAttachable.
   */
  async function scanReceipts(receipts: File[][], account: string | null) {
    if (receipts.length === 0) return
    const unplaced = account === null

    setScanTotal(receipts.length)
    setScanDone(0)
    const failed: File[][] = []
    let queued = 0
    let duplicates = 0

    for (const [i, files] of receipts.entries()) {
      setScanDone(i)
      try {
        // Downscale happens inside useSubmitReceipt now, for every caller.
        await submitReceipt.mutateAsync({ files, accountId: account })
        queued += 1
      } catch (err: unknown) {
        const response = (err as { response?: { status?: number } })?.response
        if (response?.status === 409) {
          // Already in the budget — nothing was lost, so don't offer a retry
          // that can only fail the same way.
          duplicates += 1
        } else if (response?.status === 422) {
          // Refused as sent (too many photos, a PDF among photos): a retry
          // can only fail the same way, so say why instead.
          toast.error(apiErrorMessage(err, "Those photos can't be read as one receipt"))
        } else {
          failed.push(files)
        }
      }
    }

    setScanTotal(0)
    setScanDone(0)
    setFailedScans(failed.length > 0 ? { receipts: failed, account } : null)

    if (queued > 0) {
      if (account) noteAccountUsed(account)
      hapticTick()
      toast.success(queuedMessage('receipt', queued, unplaced), { duration: 6000 })
    }
    if (duplicates > 0) {
      toast(
        duplicates === 1
          ? "You've already added that receipt"
          : `${duplicates} of those receipts were already added`
      )
    }
    if (failed.length > 0) {
      toast.error(
        failed.length === 1
          ? "That receipt didn't upload — tap Retry to try again"
          : `${failed.length} receipts didn't upload — tap Retry to try again`
      )
      return // stay open so the retry affordance is reachable
    }
    closeQuickAdd()
  }

  // Expression-aware: "12.50+3.99" is valid the moment it's typed, no "=" needed
  const cents = expressionToCents(amount)
  const amountValid = !isNaN(cents) && cents > 0

  // What Save would file this payee and amount to, shown before Save.
  const categoryGuess = useCategoryGuessFill({
    budgetId,
    payeeId,
    cents: amountValid ? cents * (direction === 'outflow' ? -1 : 1) : null,
    enabled: open && canCategorize && !isSplit,
    categoryId,
    setCategoryId,
  })

  const splitCheck = checkSplit(amountValid ? cents : 0, splits)
  const splitIsValid = !isSplit || splitCheck.isValid

  // Everything Save needs except the account, which Save asks for itself.
  const entryComplete = amountValid && !saving && splitIsValid

  /** Start a split from whatever is already on screen: the chosen category
   *  becomes the first leg, so tapping Split never throws away a pick. */
  function beginSplit() {
    hapticTick()
    const [first, ...rest] = freshSplits()
    setSplits([{ ...first, categoryId }, ...rest])
    setCategoryId(null)
    setIsSplit(true)
    setSplitSheetOpen(true)
  }

  /** Symmetric with beginSplit: the first leg's category comes back out as the
   *  single category, so starting a split and changing your mind costs nothing. */
  function cancelSplit() {
    setCategoryId(splits[0]?.categoryId ?? null)
    setIsSplit(false)
    setSplits(freshSplits())
    setSplitSheetOpen(false)
  }

  function requestSave(addAnother: boolean) {
    if (accountId) void save(addAnother, accountId)
    else askForAccount(addAnother ? 'save-another' : 'save')
  }

  async function save(addAnother: boolean, account: string) {
    if (!entryComplete || !budgetId) return
    const sign = direction === 'outflow' ? -1 : 1
    const signed = (cents / 100) * sign

    // Legs carry the categories when split, so the overspend check has to ask
    // about each of them rather than about a category the parent no longer has.
    const splitList = isSplit
      ? splits.map((sp) => ({
          amount: (expressionToCents(sp.amount) / 100) * sign,
          category_id: canCategorize ? (sp.categoryId ?? undefined) : undefined,
          memo: sp.memo || undefined,
        }))
      : null
    const affected = splitList
      ? splitList
          .filter((sp) => sp.category_id)
          .map((sp) => ({ category_id: sp.category_id!, date, amount_delta: sp.amount }))
      : categoryId
        ? [{ category_id: categoryId, date, amount_delta: signed }]
        : []
    // The envelope as it read when Save was pressed — only for one category;
    // a split's legs keep the plain toast.
    const availableBefore =
      !splitList && canCategorize && categoryId
        ? (balances.get(categoryId)?.available ?? null)
        : null
    if (affected.length > 0) {
      const proceed = await confirmFutureOverspend(budgetId, affected, formatMoney)
      if (!proceed) return
    }
    setSaving(true)
    try {
      const txn = await createTxn.mutateAsync({
        account_id: account,
        date,
        amount: signed,
        payee_id: payeeId ?? undefined,
        // A split parent carries no category of its own; the legs do.
        category_id: splitList || !canCategorize ? undefined : (categoryId ?? undefined),
        ...(splitList ? { splits: splitList } : {}),
        memo: memo || undefined,
        cleared: 'uncleared',
        approved: true,
        ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
      })
      noteAccountUsed(account)

      // Transaction first, receipts second — the money record always wins.
      // Failed photos stay in the camera roll; retry from the editor.
      if (pendingFiles.length > 0) {
        const { failed } = await uploadFilesToTransaction(txn.id, pendingFiles)
        if (failed.length > 0) {
          toast.error(
            `Saved. ${failed.length} of ${pendingFiles.length} receipt${pendingFiles.length !== 1 ? 's' : ''} failed to upload — retry from the transaction.`,
            { duration: 6000 }
          )
        }
      }

      const headline = `Added ${signedMoney((direction === 'outflow' ? -cents : cents) / 100, formatMoney)}`
      // One line saved as a plain row (the server collapses it): name it.
      const oneLine =
        isSplit && splits.length === 1
          ? categories.find((c) => c.id === splits[0].categoryId)?.name
          : undefined
      const where = oneLine
        ? ` · ${oneLine}`
        : isSplit
          ? ` · split ${splits.length} ways`
          : categoryName
            ? ` · ${categoryName}`
            : ''
      let message: string | ReactElement = `${headline}${where}`
      // Before → after only when both ends are the server's; otherwise the
      // sentence above, never a figure the client made up.
      if (availableBefore !== null && categoryId && categoryName) {
        const after = await readServerBalance(categoryId)
        if (after && after.available !== null) {
          message = (
            <AvailableChangeToast
              headline={headline}
              categoryName={categoryName}
              before={availableBefore}
              after={{ ...after, available: after.available }}
            />
          )
        }
      }
      notify(message, 'latest')
      hapticTick()
      if (addAnother) {
        setAmount('')
        setPayeeId(null)
        setCategoryId(null)
        setIsSplit(false)
        setSplits(freshSplits())
        setMemo('')
        setMemoOpen(false)
        setPendingFiles([])
        setSaving(false)
        // Keep the keyboard up for rapid-fire entry — refocus after the reset renders
        requestAnimationFrame(() => amountInputRef.current?.focus())
      } else {
        closeQuickAdd()
      }
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Failed to add transaction'))
      setSaving(false)
    }
  }

  // Everything the user could have typed or picked. Account and date are
  // sticky across entries by design, so only a date moved off today counts.
  // Every held photo counts: a photo taken is never thrown away by closing
  // a sheet.
  const isDirty =
    amount !== '' ||
    payeeId !== null ||
    categoryId !== null ||
    isSplit ||
    memo !== '' ||
    pendingFiles.length > 0 ||
    awaitingAccount.length > 0 ||
    pickedPhotos.length > 0 ||
    date !== today()

  // Runs before every dismissal path — close button, backdrop, Escape, swipe,
  // and the Android back gesture. Returning false holds the sheet open while
  // the discard confirmation is answered.
  function canClose() {
    if (!isDirty || saving) return true
    setDiscardOpen(true)
    return false
  }

  if (!budgetId) return null

  return (
    <>
      <BottomSheet
        open={open}
        onClose={closeQuickAdd}
        title="Add Transaction"
        height="full"
        historyKey="quick-add"
        canClose={canClose}
        closeLabel="Cancel"
        footer={
          <div className="quick-add__footer">
            <Button
              className="quick-add__save-another"
              disabled={!entryComplete}
              onClick={() => requestSave(true)}
            >
              Save & add another
            </Button>
            <Button
              variant="primary"
              className="quick-add__save"
              // Busy, not disabled, while it saves: the label stays put.
              disabled={!entryComplete && !saving}
              busy={saving}
              onClick={() => requestSave(false)}
            >
              Save
            </Button>
          </div>
        }
      >
        <div className="quick-add">
          <div className="quick-add__amount-block">
            {/* Autofocus only where there is no on-screen keyboard. On a phone
                the numpad opens over the sheet and buries Scan receipt /
                Describe it — the two things most likely to be wanted before an
                amount is typed. A label, not a div, so the whole 0.00 display
                raises the keypad now that focus isn't automatic. */}
            <label
              className={`quick-add__amount ${direction === 'outflow' ? 'quick-add__amount--out' : 'quick-add__amount--in'}`}
            >
              <span className="quick-add__amount-sign">
                {direction === 'outflow' ? '−' : '+'}
                {currencySymbol}
              </span>
              <AmountInput
                ref={amountInputRef}
                value={amount}
                onValueChange={setAmount}
                placeholder="0.00"
                autoFocus={!isTouch}
                enterKeyHint="done"
                aria-label="Amount"
                style={{ width: `${Math.max(4, amount.length + 1)}ch` }}
              />
            </label>
            {/* The mobile decimal keypad has no operator keys — these chips
                make receipt-summing ("12.50+3.99") possible on the phone.
                pointerdown is prevented so the chip never takes focus and the
                keyboard stays up. It must be pointerdown, not touchstart:
                cancelling touchstart suppresses the whole compatibility
                sequence including the click, which would break the chips
                outright on iOS. */}
            <div className="quick-add__calc-row" role="group" aria-label="Calculator">
              {(['+', '-', '*', '/'] as const).map((op) => (
                <Button
                  key={op}
                  className="quick-add__calc-btn"
                  aria-label={`Operator ${op}`}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    hapticTick()
                    setAmount((prev) => prev + op)
                  }}
                >
                  {op === '*' ? '×' : op === '/' ? '÷' : op === '-' ? '−' : op}
                </Button>
              ))}
              <Button
                className="quick-add__calc-btn quick-add__calc-btn--eq"
                aria-label="Evaluate"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (!isAmountExpression(amount)) return
                  const evaluated = evaluateExpressionCents(amount)
                  if (evaluated !== null && evaluated >= 0) setAmount(centsToInputString(evaluated))
                }}
              >
                =
              </Button>
            </div>
            <SegmentedControl
              label="Direction"
              value={direction}
              onValueChange={(d) => {
                hapticTick()
                setDirection(d)
              }}
              options={[
                { value: 'outflow', label: 'Spent' },
                { value: 'inflow', label: 'Received' },
              ]}
            />
          </div>

          <div className="quick-add__rows">
            <button
              data-raw-control="row"
              className="quick-add__row"
              onClick={() => setPayeeSheetOpen(true)}
            >
              <span className="quick-add__row-label">Payee</span>
              <span
                className={`quick-add__row-value ${payeeName ? '' : 'quick-add__row-value--empty'}`}
              >
                {payeeName || 'Choose payee'}
              </span>
              <ChevronRight size={16} className="quick-add__row-chevron" />
            </button>

            {isSplit ? (
              // The lines themselves open full-screen (SplitSheet): inline,
              // they were a cramped list the rest of the form scrolled around.
              <PhoneSplit
                open={splitSheetOpen}
                onOpenChange={setSplitSheetOpen}
                totalCents={amountValid ? cents : 0}
                legs={splits}
                onChange={setSplits}
                categoryOptions={categoryOptions}
                canCategorize={canCategorize}
                onUnsplit={cancelSplit}
              />
            ) : canCategorize ? (
              <div className="quick-add__row">
                <span className="quick-add__row-label">Category</span>
                <button
                  data-raw-control="row"
                  className="quick-add__row-pick"
                  onClick={() => setCategorySheetOpen(true)}
                  aria-label="Category"
                >
                  <span className="quick-add__row-stack">
                    <span
                      className={`quick-add__row-value ${categoryName ? '' : 'quick-add__row-value--empty'}`}
                    >
                      {categoryName || 'Choose category'}
                    </span>
                    {categoryName && categoryHint && (
                      <span className="quick-add__row-hint">Available {categoryHint}</span>
                    )}
                  </span>
                  <ChevronRight size={16} className="quick-add__row-chevron" />
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="quick-add__split-start"
                  onClick={beginSplit}
                  title="Split this across categories"
                >
                  <Split aria-hidden />
                  Split
                </Button>
              </div>
            ) : null}

            {/* The warning waits for the picker to close, so the pulse plays
                where it can be seen rather than behind the sheet. */}
            <button
              data-raw-control="row"
              className={`quick-add__row ${accountAskedFor && !accountSheetOpen ? 'quick-add__row--asked' : ''}`}
              onClick={() => setAccountSheetOpen(true)}
            >
              <span className="quick-add__row-label">Account</span>
              <span
                className={`quick-add__row-value ${accountName ? '' : 'quick-add__row-value--empty'}`}
              >
                {accountName ||
                  (accountAskedFor
                    ? accountAskedFor === 'scan'
                      ? 'Choose account for receipt'
                      : `Choose account to ${accountAskedFor === 'save-another' ? 'save' : accountAskedFor}`
                    : 'Choose account')}
              </span>
              <ChevronRight size={16} className="quick-add__row-chevron" />
            </button>

            <div className="quick-add__row">
              <span className="quick-add__row-label">Date</span>
              <div className="quick-add__date-chips" role="group" aria-label="Quick date">
                <ToggleChip pressed={date === today()} onClick={() => setDate(today())}>
                  Today
                </ToggleChip>
                <ToggleChip pressed={date === yesterday()} onClick={() => setDate(yesterday())}>
                  Yesterday
                </ToggleChip>
                {/* Any other day: a chip like its neighbours, saying the day
                    once one is picked. */}
                <DateChip
                  value={date}
                  onChange={setDate}
                  pressed={date !== today() && date !== yesterday()}
                  aria-label="Date"
                >
                  <CalendarDays aria-hidden />
                  {date !== today() && date !== yesterday() ? formatDayMonth(date) : 'Other'}
                </DateChip>
              </div>
            </div>

            {memoOpen ? (
              <div className="quick-add__row quick-add__row--memo">
                <span className="quick-add__row-label">Memo</span>
                <Input
                  look="bare"
                  type="text"
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  placeholder="Optional note…"
                  autoFocus
                  enterKeyHint="done"
                  aria-label="Memo"
                />
              </div>
            ) : (
              <Button
                variant="ghost"
                className="quick-add__add-memo"
                onClick={() => setMemoOpen(true)}
              >
                <StickyNote aria-hidden />
                Add memo
              </Button>
            )}
          </div>

          <div className="quick-add__receipts">
            {previews.length > 0 && (
              <div className="quick-add__receipt-thumbs">
                {previews.map((url, i) => (
                  <div key={url} className="quick-add__receipt-thumb">
                    {pendingFiles[i]?.type === 'application/pdf' ? (
                      <div className="quick-add__receipt-thumb-pdf" title={pendingFiles[i].name}>
                        <FileText size={18} />
                        <span>PDF</span>
                      </div>
                    ) : (
                      <img src={url} alt={`Receipt ${i + 1}`} loading="lazy" />
                    )}
                    <IconButton
                      size="sm"
                      noTooltip
                      className="quick-add__thumb-remove"
                      label={`Remove receipt ${i + 1}`}
                      icon={<X />}
                      onClick={() => setPendingFiles((prev) => prev.filter((_, idx) => idx !== i))}
                    />
                  </div>
                ))}
              </div>
            )}
            {/* AI entry paths lead; manual attach is the fallback row below.
                Both are gated on AI being CONFIGURED, not on the server
                answering a ping right now — a receipt or a description is
                queued and the worker retries, so a server that is briefly
                down or busy must not remove the user's ability to hand one
                off and walk away.
                Both hand off and close the sheet, so they are offered only
                while closing costs nothing — the same isDirty that asks before
                a dismissal. Once something is typed, the receipt attaches to
                that entry instead (Attach photo, below); a scan would have
                thrown the entry away, a large split included. */}
            {aiStatus.data?.enabled && !isDirty && (
              <div className="quick-add__scan-row">
                <Button
                  className="quick-add__scan-btn"
                  onClick={startScan}
                  busy={submitReceipt.isPending}
                  title="AI reads the receipt and drafts the transaction for review"
                >
                  {!submitReceipt.isPending && <Sparkles aria-hidden />}
                  {scanTotal > 1
                    ? `Queuing ${scanDone + 1} of ${scanTotal}…`
                    : submitReceipt.isPending
                      ? 'Queuing…'
                      : 'Scan receipt'}
                </Button>
                {aiStatus.data?.enabled && (
                  <Button
                    className="quick-add__scan-btn"
                    onClick={startDescribe}
                    title="Type or dictate the transaction — AI drafts it for you"
                  >
                    <MessageSquareText aria-hidden />
                    Describe it
                  </Button>
                )}
              </div>
            )}
            {pickedPhotos.length > 1 && (
              <Banner
                tone="info"
                live
                actions={
                  <>
                    <Button
                      size="sm"
                      onClick={() => photosAreReceipts(false)}
                      disabled={oneReceiptRefusal(pickedPhotos, maxViews) !== null}
                      title={
                        oneReceiptRefusal(pickedPhotos, maxViews) ??
                        'Photos of the same receipt, read against each other'
                      }
                    >
                      One receipt ({pickedPhotos.length} photos)
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => photosAreReceipts(true)}>
                      {pickedPhotos.length} receipts
                    </Button>
                  </>
                }
              >
                {pickedPhotos.length} photos picked
              </Banner>
            )}
            {awaitingAccount.length > 0 && !accountSheetOpen && (
              <Banner
                tone="info"
                live
                actions={
                  <>
                    <Button size="sm" onClick={() => askForAccount('scan')}>
                      Choose account
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAwaitingAccount([])}>
                      Discard
                    </Button>
                  </>
                }
              >
                {awaitingAccount.length === 1
                  ? '1 receipt waiting for an account'
                  : `${awaitingAccount.length} receipts waiting for an account`}
              </Banner>
            )}
            {failedScans && (
              <Banner
                tone="warning"
                live
                actions={
                  <Button
                    size="sm"
                    onClick={() => {
                      const retrying = failedScans
                      setFailedScans(null)
                      void scanReceipts(retrying.receipts, retrying.account)
                    }}
                  >
                    Retry
                  </Button>
                }
              >
                {failedScans.receipts.length === 1
                  ? "1 receipt didn't upload"
                  : `${failedScans.receipts.length} receipts didn't upload`}
              </Banner>
            )}
            <div className="quick-add__receipt-actions">
              <Button variant="ghost" onClick={() => cameraInputRef.current?.click()}>
                <Camera aria-hidden />
                Attach photo
              </Button>
              <Button variant="ghost" onClick={() => libraryInputRef.current?.click()}>
                <Images aria-hidden />
                Attach from library
              </Button>
            </div>
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                addFiles(e.target.files)
                e.target.value = ''
              }}
              style={{ display: 'none' }}
            />
            <input
              ref={libraryInputRef}
              type="file"
              accept={ATTACHMENT_ACCEPT}
              multiple
              onChange={(e) => {
                addFiles(e.target.files)
                e.target.value = ''
              }}
              style={{ display: 'none' }}
            />
            {/* No capture attr: the OS sheet offers both camera and library.
                `multiple` so a stack of receipts, or several photos of one,
                is one trip through the sheet; two or more picked asks which
                (receiptsPicked). */}
            <input
              ref={aiScanInputRef}
              aria-label="Receipts to scan"
              type="file"
              accept={ATTACHMENT_ACCEPT}
              multiple
              onChange={(e) => {
                receiptsPicked(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
              style={{ display: 'none' }}
            />
          </div>
        </div>
      </BottomSheet>

      <ConfirmSheet
        open={discardOpen}
        title="Discard this transaction?"
        message="What you've entered won't be saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          setDiscardOpen(false)
          closeQuickAdd()
        }}
        onCancel={() => setDiscardOpen(false)}
      />

      {nlEntryOpen && budgetId && (
        <NLQuickEntry
          budgetId={budgetId}
          accountId={nlAccountId}
          onClose={() => setNlEntryOpen(false)}
          onDone={() => {
            setNlEntryOpen(false)
            if (nlAccountId) noteAccountUsed(nlAccountId)
            closeQuickAdd()
          }}
        />
      )}

      <SelectionSheet
        open={payeeSheetOpen}
        onClose={() => setPayeeSheetOpen(false)}
        title="Payee"
        options={payeeOptions}
        value={payeeId}
        onChange={handlePayeePicked}
        topSection={[
          { label: 'Nearby', options: nearbyOptions },
          { label: 'Recent', options: recentOptions },
        ]}
        onCreateNew={async (name) => {
          const payee = await createPayee.mutateAsync(name)
          // A brand-new payee has no history: the guess is its default, if any.
          handlePayeePicked(payee.id)
          return { id: payee.id, label: payee.name }
        }}
        placeholder="Search or create payee…"
      />

      <SelectionSheet
        open={categorySheetOpen}
        onClose={() => setCategorySheetOpen(false)}
        title="Choose category"
        options={categoryOptions}
        value={categoryId}
        onChange={chooseCategory}
        allowNone
        noneLabel="No category"
        placeholder="Search categories…"
      />

      <SelectionSheet
        open={accountSheetOpen}
        onClose={() => {
          afterAccountRef.current = null
          setMayDecideLater(false)
          setAccountSheetOpen(false)
        }}
        title={
          accountAskedFor === 'scan'
            ? awaitingAccount.length > 1
              ? `Which account paid for these ${awaitingAccount.length}?`
              : 'Which account paid?'
            : accountAskedFor === 'describe'
              ? 'Account for this description'
              : 'Account'
        }
        options={accountChoices.options}
        allowNone={mayDecideLater}
        noneLabel={
          accountAskedFor === 'scan'
            ? 'Let the receipt decide — its card, or AI Activity asks'
            : 'Decide later — it waits in AI Activity'
        }
        topSection={accountChoices.pinned}
        value={accountId ?? undefined}
        onChange={(id) => (id ? chooseAccount(id) : decideLater())}
        placeholder="Search accounts…"
      />
    </>
  )
}
