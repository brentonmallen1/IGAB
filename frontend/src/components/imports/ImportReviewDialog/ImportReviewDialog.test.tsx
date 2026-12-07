/**
 * The review shows what the import decided and changes nothing until asked.
 *
 * The behaviour worth pinning is the restraint: a suggestion sits unchecked,
 * accepting one writes nothing on its own, and Done sends exactly the
 * categories that moved — in one request, because each change is a
 * classification override and half a review applied is worse than none.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

import { ImportReviewDialog } from './ImportReviewDialog'
import type { YnabImportResult } from '../../../api/imports'

const bulkSet = vi.fn().mockResolvedValue(undefined)
const markReviewed = vi.fn().mockResolvedValue(undefined)

const categories = [
  {
    id: 'prime',
    category_group_id: 'g1',
    name: 'Amazon Prime',
    is_archived: false,
    is_assignable: true,
    tags: [{ id: 't-lte', name: 'Long-term expense', color_slot: 'teal' }],
  },
  {
    id: 'rent',
    category_group_id: 'g1',
    name: 'Rent',
    is_archived: false,
    is_assignable: true,
    tags: [],
  },
  {
    id: 'groc',
    category_group_id: 'g1',
    name: 'Groceries',
    is_archived: false,
    is_assignable: true,
    tags: [{ id: 't-travel', name: 'Travel', color_slot: 'blue' }],
  },
  {
    id: 'odds',
    category_group_id: 'g1',
    name: 'Odds and Ends',
    is_archived: false,
    is_assignable: true,
    tags: [],
  },
  // In YNAB's Hidden Categories: imported into an archived group, so the
  // server serves it unassignable though its own flag says live.
  {
    id: 'hidden',
    category_group_id: 'hid',
    name: 'Old Gym Membership',
    is_archived: false,
    is_assignable: false,
    tags: [],
  },
  {
    id: 'income',
    category_group_id: 'sys',
    name: 'Inflow',
    is_archived: false,
    is_assignable: false,
    tags: [],
  },
]
const groups = [
  { id: 'g1', name: 'Everyday', is_system: false },
  { id: 'sys', name: 'Income', is_system: true },
  // Listed so the hidden-category test pins the served flag, not the query.
  { id: 'hid', name: 'Hidden Categories', is_system: false },
]
const tags = [
  { id: 't-lte', name: 'Long-term expense', system_key: 'long_term_expense', color_slot: 'teal' },
  { id: 't-sub', name: 'Subscription', system_key: 'subscription', color_slot: 'purple' },
  { id: 't-ess', name: 'Essential', system_key: 'essential', color_slot: 'blue' },
  { id: 't-travel', name: 'Travel', system_key: null, color_slot: 'blue' },
]
const suggestions = [
  {
    category_id: 'prime',
    system_key: 'subscription',
    matched_on: 'Amazon Prime',
    applied_on_import: false,
  },
  { category_id: 'rent', system_key: 'essential', matched_on: 'Rent', applied_on_import: false },
]

// The budget's live history setting; a test that re-derives says so.
const history = vi.hoisted(() => ({ mode: 'anchored' as 'anchored' | 'rederived' }))
vi.mock('../../../api/budgets', () => ({
  useBudgetHistory: () => ({ data: { mode: history.mode, import_month: '2026-08-01' } }),
}))

vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: categories }),
  useCategoryGroups: () => ({ data: groups }),
}))
const updateAccount = vi.fn()
const accounts = [
  { id: 'a1', name: 'Old Savings', is_closed: true },
  { id: 'a2', name: 'Checking', is_closed: false, on_budget: true, classification: 'asset' },
  {
    id: 'a3',
    name: 'Sapphire Visa',
    is_closed: false,
    on_budget: true,
    classification: 'liability',
  },
  {
    id: 'a4',
    name: 'Harborstone Auto',
    is_closed: false,
    on_budget: false,
    classification: 'liability',
  },
]
const liabilities = [
  { id: 'l-card', name: 'Sapphire Visa', linked_account_id: 'a3' },
  { id: 'l-auto', name: 'Harborstone Auto', linked_account_id: 'a4' },
]
vi.mock('../../../api/liabilities', () => ({
  useLiabilities: () => ({ data: liabilities }),
}))
// The real settings dialog is the liability page's; what matters here is that
// the review opens it over itself and gets it back.
vi.mock('../../liabilities/LiabilitySettingsModal', () => ({
  LiabilitySettingsModal: ({
    liability,
    onClose,
  }: {
    liability: { name: string }
    onClose: () => void
  }) => (
    <div role="dialog" aria-label={`Settings for ${liability.name}`}>
      <button type="button" onClick={onClose}>
        Close settings
      </button>
    </div>
  ),
}))
vi.mock('../../../api/accounts', () => ({
  useAccountHygiene: () => ({ data: { findings: [], clean: true } }),
  useAccounts: () => ({ data: accounts }),
  useUpdateAccount: () => ({ mutate: updateAccount, isPending: false }),
  useRepairTransfers: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
const createTag = vi.fn()
vi.mock('../../../api/tags', () => ({
  useTags: () => ({ data: tags }),
  useTagSuggestions: () => ({ data: suggestions }),
  useBulkSetCategoryTags: () => ({ mutateAsync: bulkSet, isPending: false }),
  useCreateTag: () => ({ mutateAsync: createTag, isPending: false }),
}))
vi.mock('../../../api/imports', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useMarkImportReviewed: () => ({ mutateAsync: markReviewed, isPending: false }),
}))
const updateSchedule = vi.fn().mockResolvedValue(undefined)
const schedules = [
  {
    id: 's-rent',
    // What the importer stores: YNAB exports no cadence, monthly is the guess.
    frequency: 'monthly',
    second_day_of_month: null,
    next_occurrence_date: '2026-10-01',
    days_before_reminder: 3,
  },
]
vi.mock('../../../api/scheduledTransactions', () => ({
  useScheduledTransactions: () => ({ data: schedules }),
  useUpdateScheduledTransaction: () => ({ mutateAsync: updateSchedule, isPending: false }),
}))
vi.mock('../../../hooks/useFocusTrap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useFocusTrap')>()),
  useFocusTrap: () => ({ current: null }),
}))
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }))

function summary(over: Partial<YnabImportResult> = {}): YnabImportResult {
  return {
    accounts: 3,
    category_groups: 2,
    categories: 3,
    transactions: 412,
    skipped: 0,
    assignments: 40,
    accounts_skipped: 0,
    accounts_closed: 0,
    transactions_excluded: 0,
    transfer_legs_unpaired: 0,
    transfer_legs_in_splits: 0,
    categories_tagged: 1,
    tagged_categories: [
      { category_id: 'prime', system_key: 'long_term_expense', matched_on: 'Long Term Expenses' },
    ],
    credit_card_payment_assignments_skipped: 0,
    credit_card_payment_reserves_skipped: '0',
    tracking_account_categories_stripped: 0,
    credit_card_payment_categories_stripped: 0,
    parity: null,
    errors: [],
    ...over,
  }
}

function open(over: Partial<YnabImportResult> | null = {}) {
  return render(
    <MemoryRouter>
      <ImportReviewDialog
        budgetId="b1"
        summary={over === null ? null : summary(over)}
        onClose={() => {}}
      />
    </MemoryRouter>
  )
}

beforeEach(() => {
  bulkSet.mockClear()
  markReviewed.mockClear()
  updateAccount.mockClear()
})

describe('the report', () => {
  it('opens on what arrived', () => {
    open()
    expect(screen.getByText('412')).toBeInTheDocument()
    expect(screen.getByText('transactions')).toBeInTheDocument()
  })

  it('shows every error, not just the first', async () => {
    open({ errors: ['row 3 bad amount', 'row 9 bad date', 'row 40 bad payee'] })
    expect(screen.getByText('row 3 bad amount')).toBeInTheDocument()
    expect(screen.getByText('row 40 bad payee')).toBeInTheDocument()
  })

  it('is skipped for a budget with no stored summary', () => {
    open(null)
    // Straight to what can still be changed — the case that fixes a budget
    // imported before any of this existed.
    expect(screen.queryByRole('tab', { name: /What arrived/ })).not.toBeInTheDocument()
    expect(screen.getByText('Amazon Prime')).toBeInTheDocument()
  })
})

describe('the tag step', () => {
  async function goToTags(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('tab', { name: /Categories & tags/ }))
  }

  it('opens on the categories the import tagged, and says why', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)

    expect(screen.getByText('Amazon Prime')).toBeInTheDocument()
    expect(screen.getByText(/tagged from .Long Term Expenses./)).toBeInTheDocument()
    // Rent was not tagged by the import, so it is not in the opening view.
    expect(screen.queryByText('Rent')).not.toBeInTheDocument()
  })

  it('an import that tagged nothing opens on suggestions, with no empty filter', async () => {
    const user = userEvent.setup()
    open({ categories_tagged: 0, tagged_categories: [] })
    await goToTags(user)

    expect(screen.queryByRole('button', { name: /Tagged by the import/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Suggested/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByText(/nothing is tagged until you confirm it/)).toBeInTheDocument()
    expect(screen.queryByText(/also tagged some categories itself/)).not.toBeInTheDocument()
  })

  it('an older import that did tag keeps its filter and says so', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)

    expect(screen.getByRole('button', { name: 'Tagged by the import (1)' })).toBeInTheDocument()
    expect(screen.getByText(/also tagged some categories itself/)).toBeInTheDocument()
  })

  it('never offers a category from a system group', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)
    await user.click(screen.getByRole('button', { name: /^All/ }))
    // Income holds no envelope money; classifying its spending is meaningless.
    expect(screen.queryByText('Inflow')).not.toBeInTheDocument()
  })

  it('never offers a hidden category, even under All', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)
    await user.click(screen.getByRole('button', { name: /^All/ }))
    // The user put it away in YNAB; asking how to classify it is noise.
    expect(screen.queryByText('Old Gym Membership')).not.toBeInTheDocument()
    expect(screen.queryByText('Hidden Categories')).not.toBeInTheDocument()
    expect(screen.getByText('Odds and Ends')).toBeInTheDocument()
  })

  it('shows a suggestion unchecked and writes nothing on its own', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)

    const offer = screen.getByRole('checkbox', { name: /Subscription/ })
    expect(offer).not.toBeChecked()
    await user.click(offer)
    expect(bulkSet).not.toHaveBeenCalled()
  })

  it('sends only what moved, in one request, on Done', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)
    await user.click(screen.getByRole('checkbox', { name: /Subscription/ }))
    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /Save and close/ }))

    await waitFor(() => expect(bulkSet).toHaveBeenCalledTimes(1))
    expect(bulkSet).toHaveBeenCalledWith([
      // The full intended set: the server replaces rather than merges, so the
      // tag it already had has to travel with the one being added.
      { category_id: 'prime', tag_ids: ['t-lte', 't-sub'] },
    ])
    await waitFor(() => expect(markReviewed).toHaveBeenCalled())
  })

  it('marks the review seen even when nothing was changed', async () => {
    const user = userEvent.setup()
    open()
    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /^Done$/ }))

    await waitFor(() => expect(markReviewed).toHaveBeenCalled())
    expect(bulkSet).not.toHaveBeenCalled()
  })

  it('removes a tag the import got wrong', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)
    await user.click(screen.getByRole('button', { name: 'Remove Long-term expense' }))
    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /Save and close/ }))

    await waitFor(() =>
      expect(bulkSet).toHaveBeenCalledWith([{ category_id: 'prime', tag_ids: [] }])
    )
  })

  it('reaches the categories the import never touched', async () => {
    const user = userEvent.setup()
    open()
    await goToTags(user)
    await user.click(screen.getByRole('button', { name: /^Suggested/ }))
    expect(screen.getByText('Rent')).toBeInTheDocument()
  })
})

describe('the accounts step', () => {
  it('offers to reopen an account the import closed', async () => {
    // The one decision the import made that nothing else offers to undo.
    const user = userEvent.setup()
    open({ accounts_closed: 1 })
    await user.click(screen.getByRole('tab', { name: /Accounts/ }))

    await user.click(screen.getByRole('button', { name: 'Reopen Old Savings' }))
    expect(updateAccount).toHaveBeenCalledWith({ id: 'a1', is_closed: false })
    // And not for one that is open.
    expect(screen.queryByRole('button', { name: /Reopen Checking/ })).not.toBeInTheDocument()
  })
})

describe('adding a tag the hints never thought of', () => {
  async function allRows(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('tab', { name: /Categories & tags/ }))
    await user.click(screen.getByRole('button', { name: /^All/ }))
  }

  function row(name: string) {
    return screen.getByText(name).closest('.import-review__row') as HTMLElement
  }

  it('offers a picker on a category with no tags and no suggestions', async () => {
    // The gap: such a row used to read "no tags" and offer nothing at all.
    const user = userEvent.setup()
    open()
    await allRows(user)
    expect(within(row('Odds and Ends')).getByRole('button', { name: '+ Tag' })).toBeInTheDocument()
  })

  it('assigns any tag in the budget, not just the suggested one', async () => {
    const user = userEvent.setup()
    open()
    await allRows(user)

    await user.click(within(row('Odds and Ends')).getByRole('button', { name: '+ Tag' }))
    await user.click(screen.getByText('Essential'))

    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /Save and close/ }))
    await waitFor(() =>
      expect(bulkSet).toHaveBeenCalledWith([{ category_id: 'odds', tag_ids: ['t-ess'] }])
    )
  })

  it('takes more than one, ad hoc', async () => {
    const user = userEvent.setup()
    open()
    await allRows(user)

    const picker = within(row('Odds and Ends')).getByRole('button', { name: '+ Tag' })
    await user.click(picker)
    await user.click(screen.getByText('Essential'))
    await user.click(screen.getByText('Subscription'))

    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /Save and close/ }))
    await waitFor(() =>
      expect(bulkSet).toHaveBeenCalledWith([{ category_id: 'odds', tag_ids: ['t-ess', 't-sub'] }])
    )
  })

  it('keeps a row whose suggestion was ticked, so a second tag can follow', async () => {
    // A real review: the box was ticked with another tag meant to follow, and
    // the row left the Suggested list before it could be added.
    const user = userEvent.setup()
    open({ categories_tagged: 0, tagged_categories: [] })
    await user.click(screen.getByRole('tab', { name: /Categories/ }))

    const offer = within(row('Rent')).getByRole('checkbox', { name: /Essential/ })
    await user.click(offer)
    expect(within(row('Rent')).getByRole('checkbox', { name: /Essential/ })).toBeChecked()
    // Drawn once, as the ticked box — not also as a chip beside it.
    expect(
      within(row('Rent')).queryByRole('button', { name: 'Remove Essential' })
    ).not.toBeInTheDocument()

    await user.click(within(row('Rent')).getByRole('button', { name: '+ Tag' }))
    await user.click(screen.getByText('Subscription'))
    await user.click(within(row('Rent')).getByRole('checkbox', { name: /Essential/ }))

    await user.click(screen.getByRole('tab', { name: /Accounts/ }))
    await user.click(screen.getByRole('button', { name: /Save and close/ }))
    await waitFor(() =>
      expect(bulkSet).toHaveBeenCalledWith([{ category_id: 'rent', tag_ids: ['t-sub'] }])
    )
  })

  it('shows a tag the user added themselves, which is not a system one', async () => {
    // Only system tags were rendered, so a Travel tag was invisible on a row
    // whose whole set the review can replace.
    const user = userEvent.setup()
    open()
    await allRows(user)
    expect(within(row('Groceries')).getByText('Travel')).toBeInTheDocument()
  })
})

describe('the anchor note', () => {
  const parity = (): NonNullable<YnabImportResult['parity']> => ({
    month: '2026-08-01',
    ynab_ready_to_assign: '9780.00',
    expected_ready_to_assign: '9780.00',
    igab_ready_to_assign: '9780.00',
    uncovered_card_debt: '0',
    uncategorized_net: '0',
    matches: true,
    categories_compared: 8,
    categories_differing: 0,
    categories_pending: 0,
    categories_unmatched: 0,
    consistency: {
      self_consistent: true,
      carryover_rows_checked: 16,
      carryover_rows_violating: 0,
      activity_cells_checked: 16,
      activity_cells_disagreeing: 0,
    },
    accounts_compared: 2,
    accounts_differing: 0,
    account_differences: [],
    cards_compared: 1,
    cards_differing: 0,
    card_differences: [],
    card_history: [],
    top_differences: [],
  })

  it('says where the handoff anchored', () => {
    open({ parity: parity(), anchored_at: '2026-08-01' })
    expect(screen.getByText(/start from YNAB's own position/)).toBeInTheDocument()
    expect(screen.getByText(/August 2026/)).toBeInTheDocument()
  })

  it('says the figures will differ once the budget works out every month', () => {
    history.mode = 'rederived'
    try {
      open({ parity: parity(), anchored_at: '2026-08-01' })
      expect(screen.queryByText(/start from YNAB's own position/)).not.toBeInTheDocument()
      expect(screen.getByText(/now works out every month/)).toBeInTheDocument()
    } finally {
      history.mode = 'anchored'
    }
  })

  it('says why an import could not anchor', () => {
    open({ parity: parity(), anchored_at: null, anchor_skipped_reason: 'no plan in the export' })
    expect(screen.getByText(/could not be anchored \(no plan in the export\)/)).toBeInTheDocument()
  })

  it('renders nothing for a pre-feature summary', () => {
    // Absent keys, not nulls: a summary stored before the feature existed.
    open({ parity: parity() })
    expect(screen.queryByText(/start from YNAB's own position/)).not.toBeInTheDocument()
    expect(screen.queryByText(/could not be anchored/)).not.toBeInTheDocument()
  })
})

describe('the upcoming step', () => {
  const held = {
    scheduled_transaction_id: 's-rent',
    account_name: 'Checking',
    date: '2026-10-01',
    payee: 'Oakwood Property Mgmt',
    amount: '-1400.00',
    category_name: 'Rent',
    is_transfer: false,
    split_legs: [],
  }

  it('says the rows post themselves on their dates — there is no remind-only mode', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <ImportReviewDialog
          budgetId="b1"
          summary={summary({ held_out_future: [held] })}
          onClose={() => {}}
        />
      </MemoryRouter>
    )
    await user.click(screen.getByRole('tab', { name: /upcoming/i }))
    expect(screen.getByText(/each posts itself on its date/i)).toBeInTheDocument()
  })

  it('saves a cadence the moment it is chosen — an ordinary schedule edit', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <ImportReviewDialog
          budgetId="b1"
          summary={summary({ held_out_future: [held] })}
          onClose={() => {}}
        />
      </MemoryRouter>
    )
    await user.click(screen.getByRole('tab', { name: /upcoming/i }))
    const select = screen.getByRole('combobox', {
      name: /how often oakwood property mgmt repeats/i,
    })
    expect(select).toHaveValue('monthly')
    await user.selectOptions(select, 'weekly')
    await waitFor(() =>
      expect(updateSchedule).toHaveBeenCalledWith({
        id: 's-rent',
        frequency: 'weekly',
        second_day_of_month: null,
      })
    )
  })

  it('waits for the second day before saving twice-monthly', async () => {
    const user = userEvent.setup()
    updateSchedule.mockClear()
    render(
      <MemoryRouter>
        <ImportReviewDialog
          budgetId="b1"
          summary={summary({ held_out_future: [held] })}
          onClose={() => {}}
        />
      </MemoryRouter>
    )
    await user.click(screen.getByRole('tab', { name: /upcoming/i }))
    const select = screen.getByRole('combobox', {
      name: /how often oakwood property mgmt repeats/i,
    })
    await user.selectOptions(select, 'twice_monthly')
    expect(updateSchedule).not.toHaveBeenCalled()
    await user.type(screen.getByRole('spinbutton', { name: /second day/i }), '15')
    expect(updateSchedule).not.toHaveBeenCalled()
    await user.tab()
    await waitFor(() =>
      expect(updateSchedule).toHaveBeenCalledWith({
        id: 's-rent',
        frequency: 'twice_monthly',
        second_day_of_month: 15,
      })
    )
  })
})

describe('the terms step', () => {
  function openWithLoans(loans: { id: string; account_id: string | null; name: string }[]) {
    return render(
      <MemoryRouter>
        <ImportReviewDialog
          budgetId="b1"
          summary={summary()}
          loansNeedingTerms={loans}
          onClose={() => {}}
        />
      </MemoryRouter>
    )
  }
  const card = { id: 'l-card', account_id: 'a3', name: 'Sapphire Visa' }
  const auto = { id: 'l-auto', account_id: 'a4', name: 'Harborstone Auto' }

  it('opens the terms editor over the review, and closing it returns to the step', async () => {
    // It used to be a link to the liability page: the review closed, no editor
    // opened, and Back landed on the liabilities list instead of the review.
    const user = userEvent.setup()
    openWithLoans([card, auto])
    await user.click(screen.getByRole('tab', { name: /Terms$/ }))

    await user.click(screen.getByRole('button', { name: 'Add the terms for Harborstone Auto' }))
    expect(
      screen.getByRole('dialog', { name: 'Settings for Harborstone Auto' })
    ).toBeInTheDocument()
    expect(screen.getByText('Cards and loans with no terms yet')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(
      screen.queryByRole('dialog', { name: 'Settings for Harborstone Auto' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Add the terms for Sapphire Visa' })
    ).toBeInTheDocument()
  })

  it('calls a card a card, and keeps the loan-interest explanation for loans', async () => {
    const user = userEvent.setup()
    openWithLoans([card])
    await user.click(screen.getByRole('tab', { name: /Terms$/ }))

    expect(screen.getByText('Cards with no terms yet')).toBeInTheDocument()
    expect(screen.getByText(/what it costs to carry/)).toBeInTheDocument()
    expect(screen.queryByText(/payoff date, and what closes the gap/)).not.toBeInTheDocument()
  })

  it('a loan alone keeps the loan wording', async () => {
    const user = userEvent.setup()
    openWithLoans([auto])
    await user.click(screen.getByRole('tab', { name: /Terms$/ }))

    expect(screen.getByText('Loans with no terms yet')).toBeInTheDocument()
    expect(screen.getByText(/payoff date, and what closes the gap/)).toBeInTheDocument()
  })

  it('keeps the step once its last account has terms, rather than vanishing', async () => {
    const user = userEvent.setup()
    const { rerender } = openWithLoans([card])
    await user.click(screen.getByRole('tab', { name: /Terms$/ }))

    // What saving does: the summary refetches without the row.
    rerender(
      <MemoryRouter>
        <ImportReviewDialog
          budgetId="b1"
          summary={summary()}
          loansNeedingTerms={[]}
          onClose={() => {}}
        />
      </MemoryRouter>
    )
    expect(screen.getByText(/has them now/)).toBeInTheDocument()
  })
})
