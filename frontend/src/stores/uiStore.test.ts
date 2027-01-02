import { beforeEach, describe, expect, it } from 'vitest'
import {
  ALL_QUICK_FILTERS,
  DEFAULT_PINNED_QUICK_FILTERS,
  mergePinnedQuickFilters,
  mergeQuickFilterOrder,
  normalizeBudgetRowMode,
  useUIStore,
} from './uiStore'
import { DEFAULT_TRANSACTION_SORT } from '../components/transactions/TransactionTable/registerOrder'

describe('mergeQuickFilterOrder', () => {
  it('a persisted order without pending gains it', () => {
    // Every existing user has an order saved from before the chip existed;
    // without this the new chip would never appear for them.
    expect(
      mergeQuickFilterOrder(['overfunded', 'overspent', 'underfunded', 'money-available'])
    ).toEqual([
      'overfunded',
      'overspent',
      'underfunded',
      'money-available',
      'pending',
      'spent-past-target',
    ])
  })

  it('keeps a complete saved order as it is', () => {
    const saved = [...ALL_QUICK_FILTERS].reverse()
    expect(mergeQuickFilterOrder(saved)).toEqual(saved)
  })

  it('drops a filter that no longer exists and starts from the canonical order when nothing was saved', () => {
    expect(mergeQuickFilterOrder(['overspent', 'retired'])).toEqual([
      'overspent',
      'underfunded',
      'pending',
      'money-available',
      'overfunded',
      'spent-past-target',
    ])
    expect(mergeQuickFilterOrder(undefined)).toEqual(ALL_QUICK_FILTERS)
  })
})

describe('mergePinnedQuickFilters', () => {
  it('starts everyone on the two statuses that ask for something', () => {
    // Nothing stored: every existing user, the first time this build runs.
    expect(mergePinnedQuickFilters(undefined)).toEqual(DEFAULT_PINNED_QUICK_FILTERS)
    expect(DEFAULT_PINNED_QUICK_FILTERS).toEqual(['overspent', 'underfunded'])
  })

  it('keeps an empty list empty — no buttons is a choice', () => {
    expect(mergePinnedQuickFilters([])).toEqual([])
  })

  it('drops a status this build does not know', () => {
    expect(mergePinnedQuickFilters(['pending', 'retired'])).toEqual(['pending'])
  })

  it('pins and unpins from the store', () => {
    useUIStore.setState({ pinnedQuickFilters: ['overspent'] })
    useUIStore.getState().toggleQuickFilterPin('pending')
    expect(useUIStore.getState().pinnedQuickFilters).toEqual(['overspent', 'pending'])
    useUIStore.getState().toggleQuickFilterPin('overspent')
    expect(useUIStore.getState().pinnedQuickFilters).toEqual(['pending'])
  })
})

describe('normalizeBudgetRowMode', () => {
  it("reads a persisted 'compressed' as dense — that is what it meant", () => {
    expect(normalizeBudgetRowMode('compressed')).toBe('dense')
  })
  it('keeps the two new modes and falls back to expanded', () => {
    expect(normalizeBudgetRowMode('compact')).toBe('compact')
    expect(normalizeBudgetRowMode('dense')).toBe('dense')
    expect(normalizeBudgetRowMode(undefined)).toBe('expanded')
    expect(normalizeBudgetRowMode('bogus')).toBe('expanded')
  })
})

describe('the account header fold', () => {
  it('survives a reload', () => {
    // A standing choice, like the budget page's group folds and its cards
    // strip: someone who works from the register should not refold the
    // header on every visit.
    const partialize = useUIStore.persist.getOptions().partialize
    expect(partialize).toBeDefined()
    const kept = partialize!({
      ...useUIStore.getState(),
      accountHeaderCollapsed: true,
    } as never) as Record<string, unknown>
    expect(kept.accountHeaderCollapsed).toBe(true)
  })

  it('starts unchosen, which is not the same as open', () => {
    // Null is what lets a phone start folded and a desktop start open
    // without either being a decision anyone made — see headerCollapse.ts.
    expect(useUIStore.getState().accountHeaderCollapsed).toBeNull()
  })

  it('takes a value rather than toggling', () => {
    // The rendered state is derived from three inputs, so "the opposite of
    // what is stored" is not reliably "the opposite of what you can see":
    // during a reconcile the header is folded whatever the store says.
    useUIStore.getState().setAccountHeaderCollapsed(true)
    expect(useUIStore.getState().accountHeaderCollapsed).toBe(true)
    useUIStore.getState().setAccountHeaderCollapsed(false)
    expect(useUIStore.getState().accountHeaderCollapsed).toBe(false)
  })
})

describe('register section folds', () => {
  const partialize = () => useUIStore.persist.getOptions().partialize!
  const merge = () => useUIStore.persist.getOptions().merge!

  it('start with pending folded — the one section that hides rows by default', () => {
    expect(useUIStore.getState().collapsedSections.has('pending')).toBe(true)
  })

  it('survive a reload, so opening pending lasts longer than the tab', () => {
    // Without this, opening Pending held until the next reload and then hid
    // the rows again — which is how a synced card payment went unseen.
    const kept = partialize()({
      ...useUIStore.getState(),
      collapsedSections: new Set(['upcoming']),
    } as never) as Record<string, unknown>
    expect(kept.collapsedSections).toEqual(['upcoming'])
  })

  it('rebuild as a Set, not the array they were stored as', () => {
    // A Set does not survive JSON; rehydrating the raw array leaves `.has`
    // undefined, which throws on the register's first render.
    const state = merge()({ collapsedSections: ['upcoming'] }, useUIStore.getState()) as {
      collapsedSections: Set<string>
    }
    expect(state.collapsedSections).toBeInstanceOf(Set)
    expect(state.collapsedSections.has('upcoming')).toBe(true)
    expect(state.collapsedSections.has('pending')).toBe(false)
  })

  it('tell "every section open" apart from "nothing saved yet"', () => {
    // Both are falsy-ish and an `?? []` fallback spells them the same way.
    // An empty array is a real choice and must not re-fold pending.
    const opened = merge()({ collapsedSections: [] }, useUIStore.getState()) as {
      collapsedSections: Set<string>
    }
    expect(opened.collapsedSections.size).toBe(0)

    const fresh = merge()({}, useUIStore.getState()) as { collapsedSections: Set<string> }
    expect(fresh.collapsedSections.has('pending')).toBe(true)
  })
})

describe.each([
  { key: 'showSplitLines', set: 'setShowSplitLines', reads: 'one row per bank line' },
  { key: 'showRunningBalance', set: 'setShowRunningBalance', reads: 'the state order' },
] as const)('the register setting $key', ({ key, set, reads }) => {
  const partialize = () => useUIStore.persist.getOptions().partialize!
  const merge = () => useUIStore.persist.getOptions().merge!

  it(`starts off — ${reads} is the default register`, () => {
    expect(useUIStore.getState()[key]).toBe(false)
    const fresh = merge()({}, useUIStore.getState()) as unknown as Record<string, unknown>
    expect(fresh[key]).toBe(false)
  })

  it('survives a reload once switched on', () => {
    const kept = partialize()({
      ...useUIStore.getState(),
      [key]: true,
    } as never) as Record<string, unknown>
    expect(kept[key]).toBe(true)
    const restored = merge()(kept, useUIStore.getState()) as unknown as Record<string, unknown>
    expect(restored[key]).toBe(true)
  })

  it('reads anything but a stored true as off', () => {
    for (const junk of ['true', 1, null, {}]) {
      const state = merge()({ [key]: junk }, useUIStore.getState()) as unknown as Record<
        string,
        unknown
      >
      expect(state[key]).toBe(false)
    }
  })

  it('takes a value rather than toggling', () => {
    useUIStore.getState()[set](true)
    expect(useUIStore.getState()[key]).toBe(true)
    useUIStore.getState()[set](false)
    expect(useUIStore.getState()[key]).toBe(false)
  })
})

describe("last month's overspending under Available", () => {
  const partialize = () => useUIStore.persist.getOptions().partialize!
  const merge = () => useUIStore.persist.getOptions().merge!

  it('is on for someone who never chose', () => {
    const fresh = merge()({}, useUIStore.getState()) as { showOverspentLastMonth: boolean }
    expect(fresh.showOverspentLastMonth).toBe(true)
  })

  it('stays off once it is turned off', () => {
    const kept = partialize()({ ...useUIStore.getState(), showOverspentLastMonth: false } as never)
    const restored = merge()(kept, useUIStore.getState()) as { showOverspentLastMonth: boolean }
    expect(restored.showOverspentLastMonth).toBe(false)
  })
})

describe('turning the running balance on', () => {
  it('returns the register to its default sort, which now draws the column', () => {
    // A payee sort left from before would hide the column it just asked for.
    useUIStore.getState().setTransactionSort('payee', 'asc')
    useUIStore.getState().setShowRunningBalance(true)
    const { transactionSortColumn, transactionSortDirection } = useUIStore.getState()
    expect({ column: transactionSortColumn, direction: transactionSortDirection }).toEqual(
      DEFAULT_TRANSACTION_SORT
    )
    useUIStore.getState().setShowRunningBalance(false)
  })
})

describe('the modal slot', () => {
  beforeEach(() => useUIStore.setState({ activeModal: null }))

  it('returns to the list an editor was opened from', () => {
    const { openModal, closeModal } = useUIStore.getState()
    openModal('manage-filters')
    openModal('filter', 'f1', 'manage-filters')
    closeModal()
    expect(useUIStore.getState().activeModal?.kind).toBe('manage-filters')
    closeModal()
    expect(useUIStore.getState().activeModal).toBeNull()
  })

  it('closes an editor opened from the page', () => {
    const { openModal, closeModal } = useUIStore.getState()
    openModal('filter')
    closeModal()
    expect(useUIStore.getState().activeModal).toBeNull()
  })
})
