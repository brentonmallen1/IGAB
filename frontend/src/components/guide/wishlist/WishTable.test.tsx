import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Wish } from '../../../api/wishlist'
import { useGuideStore } from '../../../stores/guideStore'
import type { WishActions } from './WishCard'

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useMediaQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useMediaQuery')>()),
  useIsMobile: () => mobile.value,
}))

import { WishTable } from './WishTable'

const desk = {
  id: 'w1',
  name: 'Standing desk',
  cost: 420,
  price_seen: null,
  project_id: null,
  wait_reason: null,
  added_on: '2026-10-14',
  cooling_until: null,
  cooling: false,
  is_priority: false,
  funding: {
    mode: 'own',
    category_id: 'c',
    category_name: 'Home Office',
    inherited: false,
    owns_envelope: true,
    target_date: null,
  },
  reach: { state: 'months', months: 2, date: '2027-02-01', ahead_cost: 0, progress: 0.4 },
} as unknown as Wish

function actions(): WishActions {
  return {
    priorityFull: false,
    onTogglePriority: vi.fn(),
    onEdit: vi.fn(),
    onDone: vi.fn(),
    onDrop: vi.fn(),
    onDelete: vi.fn(),
    onOpen: vi.fn(),
  }
}

beforeEach(() => {
  mobile.value = false
  useGuideStore.setState({ wishTableColumns: null })
})

describe('WishTable actions', () => {
  it('on a wide screen: done, pin and edit as buttons, drop and delete behind ⋯', async () => {
    const act = actions()
    render(<WishTable wishes={[desk]} projects={[]} actionsFor={() => act} />)
    const row = screen.getAllByRole('row')[1]
    expect(within(row).getByRole('button', { name: 'Edit Standing desk' })).toBeInTheDocument()
    await userEvent.click(
      within(row).getByRole('button', { name: 'More actions for Standing desk' })
    )
    const items = screen.getAllByRole('menuitem').map((m) => m.textContent)
    expect(items).toEqual(['Drop — decided against it', 'Delete entirely'])
  })

  // The pinned column took half a phone's width with every button in it,
  // leaving the wish's name a sliver.
  it('on a phone: every action behind ⋯, so the name keeps its room', async () => {
    mobile.value = true
    const act = actions()
    render(<WishTable wishes={[desk]} projects={[]} actionsFor={() => act} />)
    const row = screen.getAllByRole('row')[1]
    expect(within(row).queryByRole('button', { name: 'Edit Standing desk' })).toBeNull()
    await userEvent.click(
      within(row).getByRole('button', { name: 'More actions for Standing desk' })
    )
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Done',
      'Pin',
      'Edit',
      'Drop — decided against it',
      'Delete entirely',
    ])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(act.onEdit).toHaveBeenCalled()
  })

  it('closes the Columns menu on Escape and on a press outside it', async () => {
    render(<WishTable wishes={[desk]} projects={[]} actionsFor={() => actions()} />)
    const details = screen.getByText('Columns').closest('details')!
    await userEvent.click(screen.getByText('Columns'))
    expect(details).toHaveAttribute('open')
    await userEvent.keyboard('{Escape}')
    expect(details).not.toHaveAttribute('open')
    await userEvent.click(screen.getByText('Columns'))
    expect(details).toHaveAttribute('open')
    await userEvent.click(screen.getByRole('columnheader', { name: 'Wish' }))
    expect(details).not.toHaveAttribute('open')
  })

  it('opens the wish from its name, and at the price form from Add a price', async () => {
    const act = actions()
    render(<WishTable wishes={[desk]} projects={[]} actionsFor={() => act} />)
    await userEvent.click(screen.getByRole('button', { name: 'Standing desk' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add a price for Standing desk' }))
    expect(vi.mocked(act.onOpen).mock.calls).toEqual([[], ['add']])
  })
})
