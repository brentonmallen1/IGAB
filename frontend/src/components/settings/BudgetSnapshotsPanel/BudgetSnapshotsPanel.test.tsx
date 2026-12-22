/**
 * Replacing a budget is the most destructive thing in Settings, and the only
 * thing standing in front of it is typing the budget's name. These pin that
 * gate across the move from a hand-rolled overlay to common/Dialog.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SnapshotInspection } from '../../../api/budgetSnapshots'

const hooks = vi.hoisted(() => ({
  restore: vi.fn(),
  files: [] as {
    name: string
    size_bytes: number
    modified_at: string
    scheduled?: boolean
  }[],
  settings: [] as { key: string; value: string }[],
}))

vi.mock('../../../api/budgetSnapshots', () => ({
  useBudgetSnapshots: () => ({ data: hooks.files, isLoading: false }),
  useCreateBudgetSnapshot: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteBudgetSnapshot: () => ({ mutate: vi.fn() }),
  useImportSnapshot: () => ({ mutate: vi.fn(), isPending: false }),
  useRestoreSnapshot: () => ({ mutateAsync: hooks.restore, isPending: false }),
  downloadBudgetExport: vi.fn(),
  downloadKeptSnapshot: vi.fn(),
  downloadSnapshotNow: vi.fn(),
  inspectSnapshot: vi.fn(async () => INSPECTION),
  tooLargeMessage: () => null,
}))

// The panel reads two job-written settings (when the schedule last ran, and
// what it reported) and renders the interval controls from the same source.
vi.mock('../../../api/settings', () => ({
  useSettings: () => ({ data: hooks.settings }),
  useUpdateSetting: () => ({ mutateAsync: vi.fn() }),
}))

import { BudgetSnapshotsPanel } from './BudgetSnapshotsPanel'

const NOW = '2026-09-18T02:00:00Z'

const INSPECTION: SnapshotInspection = {
  format: 'igab-budget-snapshot',
  format_version: 1,
  alembic_revision: 'a1b2c3d4e5f6',
  app_version: '2026.08.30',
  exported_at: '2026-08-30T10:00:00Z',
  budget_name: 'Household',
  source_budget_id: 'b1',
  row_counts: { transactions: 120, categories: 30 },
  attachments_omitted: 0,
  ok: true,
  refusals: [],
  warnings: [],
}

beforeEach(async () => {
  // Overlays balance their history entry with a deferred history.back(); drain
  // it so a stale pop cannot close the next test's dialog.
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
  window.history.replaceState(null, '')
  hooks.restore.mockReset()
  hooks.restore.mockResolvedValue({ attachments_dropped: 0 })
  hooks.files = []
})

async function openRestoreDialog() {
  render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  await userEvent.upload(input, new File(['x'], 'household.igab.zip', { type: 'application/zip' }))
  await userEvent.click(await screen.findByRole('button', { name: /Replace/ }))
}

const replaceBtn = () => screen.getByRole('button', { name: 'Replace this budget' })

describe('restoring a budget from a file', () => {
  // The button is enabled throughout, like every dialog's confirm; the gate is
  // that pressing it runs nothing and says why until the name matches.
  const refusal = 'Type “Household” exactly to confirm'

  it('refuses until the budget name is typed exactly', async () => {
    await openRestoreDialog()
    expect(replaceBtn()).toBeEnabled()
    await userEvent.click(replaceBtn())
    expect(screen.getByText(refusal)).toHaveClass('dialog-form__error')

    await userEvent.type(screen.getByLabelText('Budget name'), 'Househol')
    await userEvent.click(replaceBtn())
    expect(hooks.restore).not.toHaveBeenCalled()
    expect(screen.getByText(refusal)).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Budget name'), 'd')
    expect(screen.queryByText(refusal)).toBeNull()
    await userEvent.click(replaceBtn())
    expect(hooks.restore).toHaveBeenCalledTimes(1)
  })

  it('is case-sensitive — a near miss is still a miss', async () => {
    await openRestoreDialog()
    await userEvent.type(screen.getByLabelText('Budget name'), 'household')
    await userEvent.click(replaceBtn())
    expect(hooks.restore).not.toHaveBeenCalled()
    expect(screen.getByText(refusal)).toBeInTheDocument()
  })

  it('draws its footer in the shared dialog buttons, the confirm as danger', async () => {
    await openRestoreDialog()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute(
      'data-variant',
      'secondary'
    )
    expect(replaceBtn()).toHaveAttribute('data-variant', 'danger')
    // The shared CheckboxField: named by its sentence.
    expect(
      screen.getByRole('checkbox', { name: 'Save a snapshot of the current state first' })
    ).toBeInTheDocument()
  })

  it('passes the typed name and the pre-snapshot choice through', async () => {
    await openRestoreDialog()
    await userEvent.type(screen.getByLabelText('Budget name'), 'Household')
    await userEvent.click(replaceBtn())
    expect(hooks.restore).toHaveBeenCalledWith(
      expect.objectContaining({ confirmName: 'Household', preSnapshot: true })
    )
  })

  it('offers to snapshot the current state first, ticked by default', async () => {
    await openRestoreDialog()
    const box = screen.getByRole('checkbox')
    expect(box).toBeChecked()
    await userEvent.click(box)
    await userEvent.type(screen.getByLabelText('Budget name'), 'Household')
    await userEvent.click(replaceBtn())
    expect(hooks.restore).toHaveBeenCalledWith(expect.objectContaining({ preSnapshot: false }))
  })

  it('cancelling runs nothing', async () => {
    await openRestoreDialog()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(hooks.restore).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Budget name')).toBeNull()
  })
})

describe('the snapshots panel layout', () => {
  it('groups its actions rather than stacking four look-alike rows', async () => {
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    const titles = [...document.querySelectorAll('.settings-subsection__title')].map(
      (n) => n.textContent
    )
    expect(titles).toEqual(['Download a copy', 'Snapshots on the server', 'Restore from a file'])
  })

  it('draws every action as the shared Button — a bare .settings-btn once painted nothing', () => {
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    const buttons = [...document.querySelectorAll('button')]
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) expect(b).toHaveAttribute('data-variant')
  })

  it('reports a kept snapshot’s size through the one formatter', () => {
    hooks.files = [
      {
        name: 'household-2026-08-30.igab.zip',
        size_bytes: 3 * 1024 ** 3,
        modified_at: '2026-08-30T10:00:00Z',
      },
    ]
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    // The panel's own copy stopped at MB and would have said "3072.0 MB".
    expect(screen.getByText('3.00 GB')).toBeInTheDocument()
    // One button to a cell, or they do not line up (see backupsTable.test.ts).
    const cells = [...document.querySelectorAll('tbody td.bkp-table__action')]
    expect(cells.map((c) => c.querySelectorAll('button').length)).toEqual([1, 1])
  })
})

describe('automatic snapshots', () => {
  beforeEach(() => {
    hooks.files = []
    hooks.settings = []
  })

  it('marks the ones the schedule wrote', () => {
    // The badge is what says which files retention may delete: a snapshot
    // someone asked for is never pruned.
    hooks.files = [
      {
        name: 'household-20260903-020000-auto.igab.zip',
        size_bytes: 120,
        modified_at: NOW,
        scheduled: true,
      },
      { name: 'household-20260815-134500.igab.zip', size_bytes: 120, modified_at: NOW },
    ]
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    expect(screen.getAllByText('auto')).toHaveLength(1)
  })

  it('says when the schedule last ran', () => {
    hooks.settings = [{ key: 'snapshot_last_auto_at', value: '2026-09-18T02:00:00Z' }]
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    expect(screen.getByText(/Last automatic snapshot/)).toBeInTheDocument()
  })

  it('says out loud when the last run failed', () => {
    // A backup that has been silently failing for six weeks is worse than no
    // backup, because it was believed.
    hooks.settings = [
      { key: 'snapshot_last_auto_at', value: '2026-09-18T02:00:00Z' },
      { key: 'snapshot_last_auto_error', value: 'No space left on device' },
    ]
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    expect(screen.getByText(/No space left on device/)).toBeInTheDocument()
  })

  it('stays quiet when the schedule has never run', () => {
    render(<BudgetSnapshotsPanel budgetId="b1" budgetName="Household" />)
    expect(screen.queryByText(/Last automatic snapshot/)).not.toBeInTheDocument()
  })
})
