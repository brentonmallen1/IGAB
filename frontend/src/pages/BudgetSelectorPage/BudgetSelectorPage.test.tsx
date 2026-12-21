/**
 * The YNAB mapping step shows each account's balance so a house can be told
 * from its mortgage. It printed that figure through a second formatter of its
 * own — `Intl.NumberFormat('en-US')` — which ignored privacy mode, ignored the
 * person's number format, and wrote a zero sum as "-$0.00".
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { YnabAccountPreview } from '../../api/budgets'

const idle = vi.hoisted(() => () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }))
const preview = vi.hoisted(() => ({ mutateAsync: vi.fn() }))
const formatSettings = vi.hoisted(() => ({
  current: {
    currencyCode: 'USD',
    numberFormat: 'comma_dot',
    dateFormat: 'mdy',
    timeFormat: '12h',
  } as Record<string, string>,
}))

vi.mock('../../contexts/FormatContext', () => ({
  useFormatSettings: () => formatSettings.current,
}))
vi.mock('../../api/budgets', () => ({
  useBudgets: () => ({ data: [], isLoading: false }),
  useCreateBudget: idle,
  useCreateSampleBudget: idle,
  useImportYnabAsBudget: idle,
  useForgetRememberedAccounts: idle,
  usePreviewBudgetImport: () => ({ ...idle(), mutateAsync: preview.mutateAsync }),
  useRenameBudget: idle,
  useDeleteBudget: idle,
}))
vi.mock('../../api/budgetSnapshots', () => ({ useImportSnapshot: idle }))
vi.mock('../../api/auth', () => ({
  useLogout: () => vi.fn(),
  useCurrentUser: () => ({ data: { id: 'u1', username: 'jane', is_admin: false } }),
}))

import { BudgetSelectorPage } from './BudgetSelectorPage'
import { useAppStore } from '../../stores/appStore'

function account(name: string, implied_balance: string): YnabAccountPreview {
  return {
    name,
    transaction_count: 3,
    suggested_type: 'checking',
    suggested_on_budget: true,
    needs_review: false,
    implied_balance,
    first_activity: '2026-01-04',
    last_activity: '2026-09-02',
    related_group: null,
    suggested_skip: false,
    suggested_close: false,
    suggested_counts_as_savings: false,
    suggestion_source: 'export',
  } as YnabAccountPreview
}

/** Open Import, pick a file and preview it; the mapping rows' balances. */
async function previewBalances(accounts: YnabAccountPreview[]): Promise<string[]> {
  preview.mutateAsync.mockResolvedValue({
    kind: 'ynab',
    ynab: { accounts, anchor_month: null, held_out_future_count: 0 },
  })
  const { container } = render(
    <MemoryRouter>
      <BudgetSelectorPage />
    </MemoryRouter>
  )
  fireEvent.click(screen.getByRole('button', { name: /Import a Budget/ }))
  const file = new File(['zip'], 'export.zip', { type: 'application/zip' })
  const input = screen.getByLabelText('Budget file (.zip)')
  fireEvent.change(input, { target: { files: [file] } })
  fireEvent.submit(input.closest('form')!)
  await waitFor(() => expect(container.querySelector('.ynab-mapping__balance')).not.toBeNull())
  return [...container.querySelectorAll('.ynab-mapping__balance')].map((e) => e.textContent ?? '')
}

describe('BudgetSelectorPage YNAB mapping balances', () => {
  afterEach(() => {
    useAppStore.setState({ privacyMode: false })
    formatSettings.current = { ...formatSettings.current, numberFormat: 'comma_dot' }
  })

  it('prints a balance in dollars, the minus before the symbol', async () => {
    expect(await previewBalances([account('Harborstone Checking', '-1234.50')])).toEqual([
      '-$1,234.50',
    ])
  })

  it('masks the balance in privacy mode', async () => {
    useAppStore.setState({ privacyMode: true })
    const [shown] = await previewBalances([account('Harborstone Checking', '-1234.50')])
    expect(shown).toBe('$••••')
  })

  it("follows the person's number format", async () => {
    formatSettings.current = { ...formatSettings.current, numberFormat: 'dot_comma' }
    expect(await previewBalances([account('Harborstone Checking', '-1234.50')])).toEqual([
      '-$1.234,50',
    ])
  })

  it('writes a zero sum without a minus', async () => {
    // A register whose rows cancel out serializes as "-0.00".
    expect(await previewBalances([account('Sapphire Visa', '-0.00')])).toEqual(['$0.00'])
  })
})
