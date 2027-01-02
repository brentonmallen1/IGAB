import { create } from 'zustand'
import {
  DEFAULT_DUPLICATE_SCAN_SCOPE,
  normalizeScanScope,
  type DuplicateScanScope,
} from '../components/accounts/duplicateScan'
import { persist } from 'zustand/middleware'
import { PERSIST_KEYS } from './persistKeys'
import { SIDEBAR_MIN_WIDTH, clampSidebarWidth } from '../components/layout/Sidebar/sidebarWidth'
import { CHAT_PANEL_MIN_WIDTH, clampChatPanelWidth } from '../components/ai/chat/chatPanelWidth'
import {
  assignConversation,
  blankTab,
  closeConversation,
  closeTab,
  labelTab,
  newTab,
  openConversation,
  setTabModel,
  type ChatTab,
} from '../components/ai/chat/chatTabs'
import { randomUUID } from '../utils/uuid'
import type { AssignStrategy } from '../types'
import type { Tone } from '../components/ui/tones'
import { DEFAULT_TRANSACTION_SORT } from '../components/transactions/TransactionTable/registerOrder'

/** `state` is the register's default: the state ladder (pending → unfiled →
 *  unapproved → uncleared → cleared → reconciled), not a column. No header
 *  wears a chevron for it, and clicking a sorted header a third time comes
 *  back to it — see DEFAULT_TRANSACTION_SORT. */
export type TransactionSortColumn =
  'state' | 'date' | 'account' | 'payee' | 'category' | 'memo' | 'amount'
export type SortDirection = 'asc' | 'desc'
type CollapsibleSection = 'pending' | 'uncategorized' | 'upcoming'
/** How much a budget row shows. Expanded: everything. Compact: the row's
 *  height and subtitle stay, the target's progress bar and status text go
 *  and the badge becomes a dot — the mode for reading a long budget without
 *  the bars. Dense: the old tiny rows, for fitting the most on a screen.
 *  Persisted values from before 'compact' existed said 'compressed' and
 *  meant what 'dense' means now; merge() maps them. */
export type BudgetRowMode = 'expanded' | 'compact' | 'dense'

export const BUDGET_ROW_MODES: { value: BudgetRowMode; label: string; hint: string }[] = [
  { value: 'expanded', label: 'Expanded', hint: 'Progress bars and status text' },
  { value: 'compact', label: 'Compact', hint: 'Bars hidden, subtitles kept' },
  { value: 'dense', label: 'Dense', hint: 'Smallest rows' },
]

export function normalizeBudgetRowMode(saved: unknown): BudgetRowMode {
  if (saved === 'compact' || saved === 'dense') return saved
  if (saved === 'compressed') return 'dense'
  return 'expanded'
}

export type QuickFilter =
  'overspent' | 'underfunded' | 'pending' | 'money-available' | 'overfunded' | 'spent-past-target'

export const ALL_QUICK_FILTERS: QuickFilter[] = [
  'overspent',
  'underfunded',
  'pending',
  'money-available',
  'overfunded',
  'spent-past-target',
]

/** The statuses drawn as buttons on the budget bar until someone chooses
 *  otherwise: the two that ask for something to be done. The rest are in the
 *  bar's "More filters" menu. Six buttons was a row of mostly-noise; which
 *  ones earn the space is a choice (Manage Filters), and these are where it
 *  starts. */
export const DEFAULT_PINNED_QUICK_FILTERS: QuickFilter[] = ['overspent', 'underfunded']

/** A persisted pin list, with anything this build does not know dropped.
 *  Nothing stored means the defaults; an empty list is a real choice (no
 *  buttons at all) and stays empty. */
export function mergePinnedQuickFilters(saved: readonly string[] | undefined): QuickFilter[] {
  if (!Array.isArray(saved)) return [...DEFAULT_PINNED_QUICK_FILTERS]
  return ALL_QUICK_FILTERS.filter((f) => saved.includes(f))
}

/** A persisted chip order from before a filter existed must still show it:
 *  anything missing is appended, in the canonical order, so existing users
 *  see a new chip without resetting their arrangement. Pure, so the merge
 *  rule is a one-line test. */
export function mergeQuickFilterOrder(saved: readonly string[] | undefined): QuickFilter[] {
  const known = (saved ?? []).filter((f): f is QuickFilter =>
    (ALL_QUICK_FILTERS as string[]).includes(f)
  )
  const missing = ALL_QUICK_FILTERS.filter((f) => !known.includes(f))
  return [...known, ...missing]
}

/** How a quick filter reads, and which state colour it carries. Here rather
 *  than in either component that draws them: the bar and the manage modal
 *  each had their own copy, so renaming a filter in one left the chip and its
 *  settings row disagreeing about what the same filter is called. */
export const QUICK_FILTER_LABELS: Record<QuickFilter, string> = {
  overspent: 'Overspent',
  underfunded: 'Underfunded',
  pending: 'Pending',
  'money-available': 'Money Available',
  overfunded: 'Overfunded',
  'spent-past-target': 'Spent Past Target',
}

export const QUICK_FILTER_VARIANTS: Record<QuickFilter, Tone> = {
  overspent: 'negative',
  underfunded: 'warning',
  // Neutral on purpose: pending is underfunded before its funding day, and
  // must not read as a state that needs acting on today.
  pending: 'neutral',
  'money-available': 'positive',
  overfunded: 'positive',
  // Neutral: the overspend was covered, so nothing is owed. It is a fact
  // about the month, not a state to act on.
  'spent-past-target': 'neutral',
}

/** Every dialog whose open/closed state is global rather than local to the
 *  component that raises it. Promise-based questions (confirmStore) are not
 *  here: they have one slot of their own and resolve to a value. */
export type ModalKind =
  | 'transaction'
  | 'account'
  | 'add-account'
  | 'card-payment'
  | 'liability'
  | 'view'
  | 'manage-views'
  | 'filter'
  | 'manage-filters'
  /** One category's transactions, from the budget; `editingId` is the
   *  category. Mounted once by BudgetPage — the grid's Activity figure, the
   *  inspector's Spending line and the selection bar all open this one. */
  | 'category-activity'

export interface ActiveModal {
  kind: ModalKind
  /** The row being edited; null means "new". */
  editingId: string | null
  /** The list this editor was opened from; closing goes back there rather
   *  than to the page. Null when it was opened from the page itself. */
  returnTo: ModalKind | null
}

interface UIState {
  collapsedGroups: Set<string>
  /** The budget page's credit-cards strip, folded shut. Its own flag, not a
   *  member of `collapsedGroups`: those are category-group ids, and the
   *  cards strip is not a category group. */
  creditCardsCollapsed: boolean
  toggleCreditCardsCollapsed: () => void
  /** The account header, folded away — null until the person has chosen.
   *
   *  Null is not false: it is what a reconcile can override without erasing.
   *  Desktop only — a phone's header has no fold. See
   *  `pages/AccountPage/headerCollapse.ts`, the only place these inputs are
   *  combined. */
  accountHeaderCollapsed: boolean | null
  setAccountHeaderCollapsed: (collapsed: boolean) => void
  /** Whether the register's Upcoming section is open on a phone. Its own
   *  flag, not a member of `collapsedSections`: a phone starts it folded
   *  (six scheduled rows pushed the first real transaction off a 390pt
   *  screen) while a desktop starts it open, and one stored set cannot hold
   *  two defaults. See `upcomingOpen` (TransactionTable/highlightReveal). */
  phoneUpcomingOpen: boolean
  setPhoneUpcomingOpen: (open: boolean) => void
  /** One slot, so opening a dialog closes whatever was open.
   *
   *  This was eight independent booleans, each with its own editing-id and its
   *  own open/close pair — and nothing stopped two being true at once, so
   *  raising the filter dialog while the view dialog stood rendered both,
   *  stacked. Being able to represent that at all was the bug. */
  activeModal: ActiveModal | null
  sidebarCollapsed: boolean
  /** Resizable sidebar width in px; clamped by setSidebarWidth. */
  sidebarWidth: number
  /** The AI chat panel, open beside the page. */
  chatPanelOpen: boolean
  /** Docked beside the page, rather than floating over it (the default).
   *  Docked never covers the figures being asked about; floating keeps the
   *  page its full width. A standing choice, like the width. */
  chatPanelDocked: boolean
  setChatPanelDocked: (docked: boolean) => void
  chatPanelWidth: number
  /** The panel's open conversations, one tab each. Never empty. */
  chatTabs: ChatTab[]
  activeChatTab: string | null
  toggleChatPanel: () => void
  setChatPanelOpen: (open: boolean) => void
  setChatPanelWidth: (px: number) => void
  /** Start a blank chat in its own tab (or the blank tab already there). */
  newChatTab: () => void
  /** Show a conversation in the panel, in its tab if it has one. */
  openChatConversation: (conversationId: string) => void
  selectChatTab: (key: string) => void
  closeChatTab: (key: string) => void
  /** A conversation was deleted; drop any tab still showing it. */
  closeChatConversation: (conversationId: string) => void
  assignChatConversation: (key: string, conversationId: string) => void
  labelChatTab: (key: string, label: string) => void
  /** The model picked for a tab's chat; null goes back to following along. */
  setChatTabModel: (key: string, model: string | null) => void
  /** Which tabs have an answer arriving, so the chat list can say so. */
  chatTabsAnswering: ReadonlySet<string>
  setChatTabAnswering: (key: string, answering: boolean) => void
  /** Answer cards the user has folded shut, by message id. Never automatic,
   *  and not kept across reloads: it is a way to clear the view, not a
   *  setting. */
  collapsedAnswers: ReadonlySet<string>
  toggleAnswerCollapsed: (id: string) => void
  collapseAnswers: (ids: string[]) => void
  /** Stored chats whose earlier answers were folded on first opening, so
   *  closing and reopening the panel does not fold them again. Not kept
   *  across reloads, like `collapsedAnswers`. */
  foldedChats: ReadonlySet<string>
  markChatFolded: (conversationId: string) => void
  /** Hand an arriving answer's collapsed state to the stored message it has
   *  become (`to`), or just drop it (`to` null) when a new answer starts in
   *  its place. The card that is arriving has no message id yet, so it folds
   *  under a stand-in; without this the stand-in's state outlived the answer
   *  and every later one in that chat arrived already collapsed. */
  moveAnswerCollapsed: (from: string, to: string | null) => void
  /** Which sidebar account groups are folded shut, by the ids in
   *  `SIDEBAR_SECTION_IDS` / `sidebarTypeGroupId`. Separate from
   *  `collapsedGroups`, which is the budget page's category groups: one Set
   *  for both would make renaming a category group collapse a sidebar
   *  section. */
  collapsedSidebarGroups: Set<string>

  // Mobile shell (bottom nav)
  quickAddOpen: boolean
  moreSheetOpen: boolean
  mobileInspectorOpen: boolean
  openQuickAdd: () => void
  closeQuickAdd: () => void
  openMoreSheet: () => void
  closeMoreSheet: () => void
  openMobileInspector: () => void
  closeMobileInspector: () => void
  budgetRowMode: BudgetRowMode
  /** The small "last month" line under Available. On until turned off: what
   *  the 1st took out of Ready to Assign is otherwise only in the header. */
  showOverspentLastMonth: boolean
  selectedCategoryIds: Set<string>
  categoryInspectorOpen: boolean
  inspectorUserClosed: boolean
  lastSelectedCategoryId: string | null

  // Transaction table state
  selectedTransactionIds: Set<string>
  lastSelectedTransactionId: string | null
  collapsedSections: Set<CollapsibleSection>
  transactionSortColumn: TransactionSortColumn
  transactionSortDirection: SortDirection
  transactionSearchQuery: string
  /** The register draws each split's lines under it. Off by default: most
   *  registers want one row per bank line. A standing choice, per device. */
  showSplitLines: boolean
  /** The last scope "Find possible duplicates" was run with. */
  duplicateScanScope: DuplicateScanScope
  setDuplicateScanScope: (scope: DuplicateScanScope) => void
  /** One account's register draws a Balance column and reads in date order
   *  (registerOrder.ts `registerView`). Off by default, which leaves the
   *  register in its state order exactly as it was. Per device, like split
   *  lines. */
  showRunningBalance: boolean

  toggleGroupExpanded: (groupId: string) => void
  /** Both scoped to the ids on screen, symmetrically: collapse-all used to
   *  REPLACE the set (quietly expanding off-screen groups a filter hid) while
   *  expand-all cleared it (quietly expanding them too). A group a view is
   *  not showing keeps whatever fold the user gave it. */
  collapseAll: (groupIds: string[]) => void
  expandAll: (groupIds: string[]) => void
  openModal: (kind: ModalKind, editingId?: string | null, returnTo?: ModalKind) => void
  closeModal: () => void
  toggleSidebarCollapsed: () => void
  setSidebarWidth: (px: number) => void
  toggleSidebarGroup: (groupId: string) => void
  setBudgetRowMode: (mode: BudgetRowMode) => void
  setShowOverspentLastMonth: (show: boolean) => void
  setShowSplitLines: (show: boolean) => void
  /** Also returns the register to its default sort: the setting changes what
   *  the default IS, and a column sort left from before would hide the new
   *  column the moment it was asked for. */
  setShowRunningBalance: (show: boolean) => void
  toggleCategorySelection: (id: string, shiftKey?: boolean, orderedIds?: string[]) => void
  selectOnlyCategory: (id: string) => void
  selectGroupCategories: (ids: string[]) => void
  clearCategorySelection: () => void
  setCategoryInspectorOpen: (open: boolean) => void

  // Transaction selection actions
  toggleTransactionSelection: (id: string, shiftKey?: boolean, orderedIds?: string[]) => void
  selectAllTransactions: (ids: string[]) => void
  clearTransactionSelection: () => void

  // Payee selection actions
  selectedPayeeIds: Set<string>
  lastSelectedPayeeId: string | null
  togglePayeeSelection: (id: string, shiftKey?: boolean, orderedIds?: string[]) => void
  selectAllPayees: (ids: string[]) => void
  clearPayeeSelection: () => void
  toggleSection: (section: CollapsibleSection) => void
  setTransactionSort: (column: TransactionSortColumn, direction: SortDirection) => void
  setTransactionSearch: (query: string) => void

  // Budget filters
  activeFilterId: string | null
  /** How categories are grouped on the budget page. Orthogonal to
   *  activeFilterId: a view decides the arrangement, a filter decides which of
   *  those categories show. Both can be on at once. */
  activeViewId: string | null
  setActiveView: (viewId: string | null) => void
  setActiveFilter: (filterId: string | null) => void

  // Quick filters
  activeQuickFilter: QuickFilter | null
  quickFilterOrder: QuickFilter[]
  /** Which statuses are buttons on the bar; the rest are in its menu. */
  pinnedQuickFilters: QuickFilter[]
  toggleQuickFilterPin: (filter: QuickFilter) => void
  setActiveQuickFilter: (filter: QuickFilter | null) => void
  reorderQuickFilters: (order: QuickFilter[]) => void

  // Category name filter (combines with filters/quick filters)
  categorySearch: string
  setCategorySearch: (query: string) => void

  // Command palette
  isPaletteOpen: boolean
  openPalette: () => void
  closePalette: () => void
  togglePalette: () => void

  // TBA hero (store-driven so the palette can trigger them from anywhere)
  assignDropdownOpen: boolean
  setAssignDropdownOpen: (open: boolean) => void
  assignPreviewStrategy: AssignStrategy | null
  setAssignPreviewStrategy: (strategy: AssignStrategy | null) => void
  isCoverOverspentOpen: boolean
  setCoverOverspentOpen: (open: boolean) => void
  tbaDrawerOpen: boolean
  setTbaDrawerOpen: (open: boolean) => void
  /** What last month's overspending took — opened from the hero's chip on a
   *  desktop and from the Tools sheet on a phone. */
  lastMonthOpen: boolean
  setLastMonthOpen: (open: boolean) => void
  /** The phone's Tools sheet: the budget's filters, statuses, views, density
   *  and this month's moves, which take a row of their own on a desktop. */
  budgetToolsOpen: boolean
  setBudgetToolsOpen: (open: boolean) => void

  // Multi-month side-by-side view (desktop only)
  multiMonthOpen: boolean
  setMultiMonthOpen: (open: boolean) => void

  // Reconciliation mode
  isReconciling: boolean
  reconcileAccountId: string | null
  reconcileStatementBalance: number | null
  reconcileAdjustmentTxnId: string | null
  startReconciliation: (accountId: string) => void
  setReconcileStatementBalance: (balance: number) => void
  setReconcileAdjustmentTxnId: (txnId: string) => void
  cancelReconciliation: () => void
}

// The panel always has somewhere to type, so the store starts with one tab.
const FIRST_CHAT_TAB = blankTab(randomUUID())

// The tab rules live in chatTabs.ts; these two adapt the store's flat fields
// to the shape they take and back.
function toTabs(s: { chatTabs: ChatTab[]; activeChatTab: string | null }) {
  return { tabs: s.chatTabs, activeKey: s.activeChatTab }
}

function fromTabs(t: { tabs: ChatTab[]; activeKey: string | null }) {
  return { chatTabs: t.tabs, activeChatTab: t.activeKey }
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      collapsedGroups: new Set(),
      creditCardsCollapsed: false,
      accountHeaderCollapsed: null,
      phoneUpcomingOpen: false,
      activeModal: null,
      sidebarCollapsed: false,
      sidebarWidth: SIDEBAR_MIN_WIDTH,
      chatPanelOpen: false,
      chatPanelDocked: false,
      setChatPanelDocked: (docked) => set({ chatPanelDocked: docked }),
      chatPanelWidth: CHAT_PANEL_MIN_WIDTH,
      chatTabs: [FIRST_CHAT_TAB],
      activeChatTab: FIRST_CHAT_TAB.key,
      budgetRowMode: 'expanded',
      showOverspentLastMonth: true,
      showSplitLines: false,
      duplicateScanScope: DEFAULT_DUPLICATE_SCAN_SCOPE,
      setDuplicateScanScope: (scope) => set({ duplicateScanScope: scope }),
      showRunningBalance: false,
      selectedCategoryIds: new Set(),
      categoryInspectorOpen: true,
      inspectorUserClosed: false,
      lastSelectedCategoryId: null,

      selectedTransactionIds: new Set(),
      lastSelectedTransactionId: null,

      selectedPayeeIds: new Set(),
      lastSelectedPayeeId: null,
      collapsedSections: new Set<CollapsibleSection>(['pending']),
      transactionSortColumn: DEFAULT_TRANSACTION_SORT.column,
      transactionSortDirection: DEFAULT_TRANSACTION_SORT.direction,
      transactionSearchQuery: '',

      toggleGroupExpanded: (groupId) => {
        const groups = new Set(get().collapsedGroups)
        if (groups.has(groupId)) {
          groups.delete(groupId)
        } else {
          groups.add(groupId)
        }
        set({ collapsedGroups: groups })
      },

      collapseAll: (groupIds) =>
        set((s) => ({ collapsedGroups: new Set([...s.collapsedGroups, ...groupIds]) })),
      expandAll: (groupIds) =>
        set((s) => {
          const groups = new Set(s.collapsedGroups)
          for (const id of groupIds) groups.delete(id)
          return { collapsedGroups: groups }
        }),
      toggleCreditCardsCollapsed: () =>
        set((s) => ({ creditCardsCollapsed: !s.creditCardsCollapsed })),

      // Takes the value rather than toggling: the rendered state is derived
      // from three inputs, so "the opposite of what is stored" is not
      // reliably "the opposite of what you can see" — during a reconcile the
      // header is folded whatever the stored value says.
      setAccountHeaderCollapsed: (collapsed) => set({ accountHeaderCollapsed: collapsed }),
      setPhoneUpcomingOpen: (open) => set({ phoneUpcomingOpen: open }),

      openModal: (kind, editingId, returnTo) =>
        set({ activeModal: { kind, editingId: editingId ?? null, returnTo: returnTo ?? null } }),
      // One slot, so an editor opened from a list has replaced it. Closing
      // the editor (saved, cancelled or deleted) opens the list again.
      closeModal: () =>
        set(({ activeModal }) => ({
          activeModal: activeModal?.returnTo
            ? { kind: activeModal.returnTo, editingId: null, returnTo: null }
            : null,
        })),

      toggleSidebarCollapsed: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarWidth: (px) => set({ sidebarWidth: clampSidebarWidth(px) }),
      toggleChatPanel: () => set((s) => ({ chatPanelOpen: !s.chatPanelOpen })),
      setChatPanelOpen: (open) => set({ chatPanelOpen: open }),
      setChatPanelWidth: (px) => set({ chatPanelWidth: clampChatPanelWidth(px) }),
      newChatTab: () => set((s) => fromTabs(newTab(toTabs(s), randomUUID()))),
      openChatConversation: (id) =>
        set((s) => fromTabs(openConversation(toTabs(s), id, randomUUID()))),
      selectChatTab: (key) => set({ activeChatTab: key }),
      closeChatTab: (key) => set((s) => fromTabs(closeTab(toTabs(s), key, randomUUID()))),
      closeChatConversation: (id) =>
        set((s) => fromTabs(closeConversation(toTabs(s), id, randomUUID()))),
      assignChatConversation: (key, id) =>
        set((s) => fromTabs(assignConversation(toTabs(s), key, id))),
      labelChatTab: (key, label) => set((s) => fromTabs(labelTab(toTabs(s), key, label))),
      setChatTabModel: (key, model) => set((s) => fromTabs(setTabModel(toTabs(s), key, model))),
      chatTabsAnswering: new Set(),
      setChatTabAnswering: (key, answering) =>
        set((s) => {
          if (s.chatTabsAnswering.has(key) === answering) return s
          const next = new Set(s.chatTabsAnswering)
          if (answering) next.add(key)
          else next.delete(key)
          return { chatTabsAnswering: next }
        }),
      collapsedAnswers: new Set(),
      toggleAnswerCollapsed: (id) =>
        set((s) => {
          const next = new Set(s.collapsedAnswers)
          if (!next.delete(id)) next.add(id)
          return { collapsedAnswers: next }
        }),
      collapseAnswers: (ids) =>
        set((s) => ({ collapsedAnswers: new Set([...s.collapsedAnswers, ...ids]) })),
      foldedChats: new Set(),
      markChatFolded: (id) =>
        set((s) => (s.foldedChats.has(id) ? s : { foldedChats: new Set([...s.foldedChats, id]) })),
      moveAnswerCollapsed: (from, to) =>
        set((s) => {
          if (!s.collapsedAnswers.has(from)) return s
          const next = new Set(s.collapsedAnswers)
          next.delete(from)
          if (to) next.add(to)
          return { collapsedAnswers: next }
        }),

      collapsedSidebarGroups: new Set<string>(),
      toggleSidebarGroup: (groupId) => {
        const groups = new Set(get().collapsedSidebarGroups)
        if (groups.has(groupId)) groups.delete(groupId)
        else groups.add(groupId)
        set({ collapsedSidebarGroups: groups })
      },

      quickAddOpen: false,
      moreSheetOpen: false,
      mobileInspectorOpen: false,
      openQuickAdd: () => set({ quickAddOpen: true }),
      closeQuickAdd: () => set({ quickAddOpen: false }),
      openMoreSheet: () => set({ moreSheetOpen: true }),
      closeMoreSheet: () => set({ moreSheetOpen: false }),
      openMobileInspector: () => set({ mobileInspectorOpen: true }),
      closeMobileInspector: () => set({ mobileInspectorOpen: false }),
      setBudgetRowMode: (mode) => set({ budgetRowMode: mode }),
      setShowOverspentLastMonth: (show) => set({ showOverspentLastMonth: show }),
      setShowSplitLines: (show) => set({ showSplitLines: show }),
      setShowRunningBalance: (show) =>
        set({
          showRunningBalance: show,
          transactionSortColumn: DEFAULT_TRANSACTION_SORT.column,
          transactionSortDirection: DEFAULT_TRANSACTION_SORT.direction,
        }),

      toggleCategorySelection: (id, shiftKey = false, orderedIds = []) => {
        const { selectedCategoryIds, lastSelectedCategoryId } = get()
        const next = new Set(selectedCategoryIds)

        if (shiftKey && lastSelectedCategoryId && orderedIds.length > 0) {
          const fromIdx = orderedIds.indexOf(lastSelectedCategoryId)
          const toIdx = orderedIds.indexOf(id)
          if (fromIdx !== -1 && toIdx !== -1) {
            const [start, end] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
            for (let i = start; i <= end; i++) next.add(orderedIds[i])
            set({ selectedCategoryIds: next, lastSelectedCategoryId: id })
            return
          }
        }

        if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        set({
          selectedCategoryIds: next,
          lastSelectedCategoryId: next.has(id) ? id : lastSelectedCategoryId,
        })
      },

      selectOnlyCategory: (id) => {
        const { selectedCategoryIds } = get()
        // Clicking the already-sole selection deselects it
        if (selectedCategoryIds.size === 1 && selectedCategoryIds.has(id)) {
          set({ selectedCategoryIds: new Set(), lastSelectedCategoryId: null })
        } else {
          set({ selectedCategoryIds: new Set([id]), lastSelectedCategoryId: id })
        }
      },

      selectGroupCategories: (ids) => {
        const { selectedCategoryIds } = get()
        const allSelected = ids.every((id) => selectedCategoryIds.has(id))
        const next = new Set(selectedCategoryIds)
        if (allSelected) {
          ids.forEach((id) => next.delete(id))
        } else {
          ids.forEach((id) => next.add(id))
        }
        set({ selectedCategoryIds: next })
      },

      clearCategorySelection: () =>
        set({ selectedCategoryIds: new Set(), lastSelectedCategoryId: null }),

      setCategoryInspectorOpen: (open) =>
        set({ categoryInspectorOpen: open, inspectorUserClosed: !open }),

      toggleTransactionSelection: (id, shiftKey = false, orderedIds = []) => {
        const { selectedTransactionIds, lastSelectedTransactionId } = get()
        const next = new Set(selectedTransactionIds)

        if (shiftKey && lastSelectedTransactionId && orderedIds.length > 0) {
          const fromIdx = orderedIds.indexOf(lastSelectedTransactionId)
          const toIdx = orderedIds.indexOf(id)
          if (fromIdx !== -1 && toIdx !== -1) {
            const [start, end] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
            for (let i = start; i <= end; i++) next.add(orderedIds[i])
            set({ selectedTransactionIds: next, lastSelectedTransactionId: id })
            return
          }
        }

        if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        set({
          selectedTransactionIds: next,
          lastSelectedTransactionId: next.has(id) ? id : lastSelectedTransactionId,
        })
      },

      selectAllTransactions: (ids) => set({ selectedTransactionIds: new Set(ids) }),

      clearTransactionSelection: () =>
        set({ selectedTransactionIds: new Set(), lastSelectedTransactionId: null }),

      togglePayeeSelection: (id, shiftKey = false, orderedIds = []) => {
        const { selectedPayeeIds, lastSelectedPayeeId } = get()
        const next = new Set(selectedPayeeIds)

        if (shiftKey && lastSelectedPayeeId && orderedIds.length > 0) {
          const fromIdx = orderedIds.indexOf(lastSelectedPayeeId)
          const toIdx = orderedIds.indexOf(id)
          if (fromIdx !== -1 && toIdx !== -1) {
            const [start, end] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
            for (let i = start; i <= end; i++) next.add(orderedIds[i])
            set({ selectedPayeeIds: next, lastSelectedPayeeId: id })
            return
          }
        }

        if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        set({
          selectedPayeeIds: next,
          lastSelectedPayeeId: next.has(id) ? id : lastSelectedPayeeId,
        })
      },

      selectAllPayees: (ids) => set({ selectedPayeeIds: new Set(ids) }),

      clearPayeeSelection: () => set({ selectedPayeeIds: new Set(), lastSelectedPayeeId: null }),

      toggleSection: (section) => {
        const sections = new Set(get().collapsedSections)
        if (sections.has(section)) {
          sections.delete(section)
        } else {
          sections.add(section)
        }
        set({ collapsedSections: sections })
      },

      setTransactionSort: (column, direction) =>
        set({
          transactionSortColumn: column,
          transactionSortDirection: direction,
        }),

      setTransactionSearch: (query) => set({ transactionSearchQuery: query }),

      activeFilterId: null,
      activeViewId: null,
      setActiveView: (viewId) => set({ activeViewId: viewId }),
      setActiveFilter: (filterId) => set({ activeFilterId: filterId, activeQuickFilter: null }),

      activeQuickFilter: null,
      quickFilterOrder: [...ALL_QUICK_FILTERS],
      setActiveQuickFilter: (filter) => set({ activeQuickFilter: filter, activeFilterId: null }),
      reorderQuickFilters: (order) => set({ quickFilterOrder: order }),
      pinnedQuickFilters: [...DEFAULT_PINNED_QUICK_FILTERS],
      toggleQuickFilterPin: (filter) =>
        set((s) => ({
          pinnedQuickFilters: s.pinnedQuickFilters.includes(filter)
            ? s.pinnedQuickFilters.filter((f) => f !== filter)
            : [...s.pinnedQuickFilters, filter],
        })),

      categorySearch: '',
      setCategorySearch: (query) => set({ categorySearch: query }),

      isPaletteOpen: false,
      openPalette: () => set({ isPaletteOpen: true }),
      closePalette: () => set({ isPaletteOpen: false }),
      togglePalette: () => set((s) => ({ isPaletteOpen: !s.isPaletteOpen })),

      assignDropdownOpen: false,
      setAssignDropdownOpen: (open) => set({ assignDropdownOpen: open }),
      assignPreviewStrategy: null,
      setAssignPreviewStrategy: (strategy) => set({ assignPreviewStrategy: strategy }),
      isCoverOverspentOpen: false,
      setCoverOverspentOpen: (open) => set({ isCoverOverspentOpen: open }),
      tbaDrawerOpen: false,
      setTbaDrawerOpen: (open) => set({ tbaDrawerOpen: open }),
      lastMonthOpen: false,
      setLastMonthOpen: (open) => set({ lastMonthOpen: open }),
      budgetToolsOpen: false,
      setBudgetToolsOpen: (open) => set({ budgetToolsOpen: open }),

      multiMonthOpen: false,
      setMultiMonthOpen: (open) => set({ multiMonthOpen: open }),

      isReconciling: false,
      reconcileAccountId: null,
      reconcileStatementBalance: null,
      reconcileAdjustmentTxnId: null,
      startReconciliation: (accountId) =>
        set({
          isReconciling: true,
          reconcileAccountId: accountId,
          reconcileStatementBalance: null,
          reconcileAdjustmentTxnId: null,
        }),
      setReconcileStatementBalance: (balance) => set({ reconcileStatementBalance: balance }),
      setReconcileAdjustmentTxnId: (txnId) => set({ reconcileAdjustmentTxnId: txnId }),
      cancelReconciliation: () =>
        set({
          isReconciling: false,
          reconcileAccountId: null,
          reconcileStatementBalance: null,
          reconcileAdjustmentTxnId: null,
        }),
    }),
    {
      name: PERSIST_KEYS.ui,
      // Only the two selections a user makes deliberately and expects to find
      // still applied. Everything else here is transient dialog state that
      // would be actively wrong to restore — reloading into a half-open
      // reconciliation or editor is worse than losing it.
      partialize: (s) => ({
        activeFilterId: s.activeFilterId,
        activeViewId: s.activeViewId,
        quickFilterOrder: s.quickFilterOrder,
        pinnedQuickFilters: s.pinnedQuickFilters,
        // Row density is a standing choice, like a filter.
        budgetRowMode: s.budgetRowMode,
        showOverspentLastMonth: s.showOverspentLastMonth,
        // So is drawing split lines in the register.
        showSplitLines: s.showSplitLines,
        // How far back the duplicate scan looks is a standing preference.
        duplicateScanScope: s.duplicateScanScope,
        showRunningBalance: s.showRunningBalance,
        // A width someone dragged to is a deliberate choice, like a filter.
        sidebarWidth: s.sidebarWidth,
        // The panel being open, and how wide, are standing choices like the
        // sidebar's. Which conversation is open is not: coming back tomorrow
        // to a half-finished thread is worse than a fresh one.
        chatPanelOpen: s.chatPanelOpen,
        chatPanelWidth: s.chatPanelWidth,
        chatPanelDocked: s.chatPanelDocked,
        // So is folding a section shut. A Set does not survive JSON — it
        // stringifies to `{}` — so it is stored as an array and rebuilt in
        // merge() below. Persisting the Set directly rehydrates a plain
        // object whose `.has` is undefined, which throws on first render.
        collapsedSidebarGroups: [...s.collapsedSidebarGroups],
        // Budget-page group folds are the same kind of standing choice; they
        // were the one fold that reset on every reload, by omission rather
        // than argument.
        collapsedGroups: [...s.collapsedGroups],
        // Folding the cards strip is the same kind of standing choice.
        creditCardsCollapsed: s.creditCardsCollapsed,
        // As is folding the account header — someone who works from the
        // register should not refold it every visit.
        accountHeaderCollapsed: s.accountHeaderCollapsed,
        phoneUpcomingOpen: s.phoneUpcomingOpen,
        // Register section folds, for the same reason — and with a sharper
        // edge: 'pending' is the one section that *starts* folded, so without
        // this, opening it lasts until the next reload and then hides the
        // rows again. Stored as an array and rebuilt in merge(), like the
        // other two Sets above.
        collapsedSections: [...s.collapsedSections],
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<
          Omit<UIState, 'collapsedSidebarGroups' | 'collapsedGroups' | 'collapsedSections'> & {
            collapsedSidebarGroups: string[]
            collapsedGroups: string[]
            collapsedSections: CollapsibleSection[]
          }
        >
        return {
          ...current,
          ...saved,
          quickFilterOrder: mergeQuickFilterOrder(saved.quickFilterOrder),
          pinnedQuickFilters: mergePinnedQuickFilters(saved.pinnedQuickFilters),
          budgetRowMode: normalizeBudgetRowMode(saved.budgetRowMode),
          // The other way round from the two below: only a real `false` is off.
          showOverspentLastMonth: saved.showOverspentLastMonth !== false,
          // Only a real `true` turns it on: anything else stored there (a
          // hand-edited value, a future shape) reads as the default, off.
          showSplitLines: saved.showSplitLines === true,
          duplicateScanScope: normalizeScanScope(saved.duplicateScanScope),
          showRunningBalance: saved.showRunningBalance === true,
          collapsedSidebarGroups: new Set(saved.collapsedSidebarGroups ?? []),
          collapsedGroups: new Set(saved.collapsedGroups ?? []),
          // `?? current.collapsedSections`, not `?? []`: an empty array is a
          // real saved state (every section open), so it must not be spelled
          // the same as "nothing saved yet", which has to fall back to the
          // pending-folded default.
          collapsedSections: new Set(saved.collapsedSections ?? current.collapsedSections),
        }
      },
    }
  )
)
