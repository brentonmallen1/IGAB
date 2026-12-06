/**
 * User administration affordances: the env-managed admin must never be
 * offered a password reset (the API would refuse and boot would revert it),
 * you cannot deactivate yourself, and everyone else gets both actions.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedUser } from '../../../api/users'
import { AccessChangeError } from '../../../api/budgetMembers'

const USERS: ManagedUser[] = [
  {
    id: 'u-admin',
    email: 'admin@home.local',
    display_name: 'Admin',
    is_admin: true,
    is_active: true,
    is_env_admin: true,
    can_change_admin: false,
  },
  {
    id: 'u-partner',
    email: 'partner@home.local',
    display_name: 'Partner',
    is_admin: false,
    is_active: true,
    is_env_admin: false,
    can_change_admin: true,
  },
  {
    id: 'u-old',
    email: 'old@home.local',
    display_name: null,
    is_admin: false,
    is_active: false,
    is_env_admin: false,
    can_change_admin: false,
  },
]

const updateUser = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
const createUser = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
vi.mock('../../../api/users', () => ({
  useUsers: () => ({ data: USERS, isLoading: false }),
  useCreateUser: () => ({ mutateAsync: createUser, isPending: false }),
  useUpdateUser: () => ({ mutateAsync: updateUser, isPending: false }),
}))

// The admin owns Household and Trip fund; Partner uses Household; the
// deactivated account is on nothing.
vi.mock('../../../api/budgets', () => ({
  useBudgets: () => ({
    data: [
      { id: 'b-home', name: 'Household', role: 'owner' },
      { id: 'b-trip', name: 'Trip fund', role: 'owner' },
    ],
  }),
}))
const changeAccess = vi.hoisted(() => vi.fn((_: unknown): Promise<void> => Promise.resolve()))
const membersState = vi.hoisted(() => ({ isLoading: false, isError: false }))
vi.mock('../../../api/budgetMembers', async (importOriginal) => ({
  AccessChangeError: (await importOriginal<typeof import('../../../api/budgetMembers')>())
    .AccessChangeError,
  useMembersOfBudgets: () => ({
    ...membersState,
    byBudget: {
      'b-home': [
        { user_id: 'u-admin', email: 'admin@home.local', display_name: 'Admin', role: 'owner' },
        { user_id: 'u-partner', email: 'partner@home.local', display_name: null, role: 'member' },
      ],
      'b-trip': [
        { user_id: 'u-admin', email: 'admin@home.local', display_name: 'Admin', role: 'owner' },
      ],
    },
  }),
  useChangeBudgetAccess: () => ({ mutateAsync: changeAccess, isPending: false }),
}))
vi.mock('../../../stores/appStore', () => ({
  useAppStore: (pick: (s: { currentBudgetId: string }) => unknown) =>
    pick({ currentBudgetId: 'b-trip' }),
}))
vi.mock('../../../api/auth', () => ({
  useCurrentUser: () => ({ data: USERS[0] }),
}))

const confirm = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve(true)))
vi.mock('../../../stores/confirmStore', () => ({ confirmAsync: confirm }))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: toastError } }))

import { UsersPanel } from './UsersPanel'

describe('UsersPanel', () => {
  it('shows the env note instead of a reset button for the bootstrap admin', () => {
    render(<UsersPanel />)
    expect(screen.getByText('managed by ADMIN_PASSWORD')).toBeInTheDocument()
    // Exactly two reset buttons: partner + deactivated user, never the admin
    expect(screen.getAllByRole('button', { name: /reset .*password/i })).toHaveLength(2)
  })

  it('never offers deactivation of the signed-in user', () => {
    render(<UsersPanel />)
    const deactivate = screen.getAllByRole('button', { name: /deactivate|reactivate/i })
    // admin (me) gets none; partner gets Deactivate; old gets Reactivate
    expect(deactivate).toHaveLength(2)
  })

  describe('admin rights', () => {
    beforeEach(() => {
      updateUser.mockClear()
      confirm.mockClear()
      confirm.mockResolvedValue(true)
    })

    it('is offered exactly where the server says it may be changed', () => {
      render(<UsersPanel />)
      // The server's verdict: not me, not the env admin, not the deactivated.
      expect(screen.getAllByRole('button', { name: /make admin|remove admin/i })).toHaveLength(1)
    })

    it('grants admin after a confirmation that says what it allows', async () => {
      render(<UsersPanel />)
      await userEvent.click(screen.getByRole('button', { name: 'Make admin' }))
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Make Partner an admin?', confirmLabel: 'Make admin' })
      )
      expect(updateUser).toHaveBeenCalledWith({ id: 'u-partner', is_admin: true })
    })

    it('changes nothing when the confirmation is declined', async () => {
      confirm.mockResolvedValue(false)
      render(<UsersPanel />)
      await userEvent.click(screen.getByRole('button', { name: 'Make admin' }))
      expect(updateUser).not.toHaveBeenCalled()
    })

    it('offers removal for someone who is already an admin', async () => {
      USERS[1].is_admin = true
      try {
        render(<UsersPanel />)
        await userEvent.click(screen.getByRole('button', { name: 'Remove admin' }))
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }))
        expect(updateUser).toHaveBeenCalledWith({ id: 'u-partner', is_admin: false })
      } finally {
        USERS[1].is_admin = false
      }
    })
  })

  describe('renaming', () => {
    beforeEach(() => updateUser.mockClear())
    // A dialog that closes steps the browser history back, a tick later. Let
    // that land here, or it arrives in the next test and closes the dialog
    // that test has just opened — which is how this failed under a full run.
    afterEach(async () => {
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    })

    it('is offered for every account, yourself and the bootstrap admin included', () => {
      // The admin here is both. It had no way to be given a name, so the
      // assistant could only call its one user "Admin".
      render(<UsersPanel />)
      expect(screen.getAllByRole('button', { name: 'Rename' })).toHaveLength(USERS.length)
    })

    it('saves the new name, trimmed', async () => {
      render(<UsersPanel />)
      await userEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0])
      // In the dialog: the add-user form below has its own Display name.
      const input = await within(await screen.findByRole('dialog')).findByLabelText('Display name')
      expect(input).toHaveValue('Admin')
      await userEvent.clear(input)
      await userEvent.type(input, '  Jane Doe ')
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(updateUser).toHaveBeenCalledWith({ id: 'u-admin', display_name: 'Jane Doe' })
    })

    it('starts empty for an account that goes by its email, and can be left so', async () => {
      render(<UsersPanel />)
      await userEvent.click(screen.getAllByRole('button', { name: 'Rename' })[2])
      // Found, not got: the dialog mounts a tick after the click under load.
      expect(
        await within(await screen.findByRole('dialog')).findByLabelText('Display name')
      ).toHaveValue('')
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(updateUser).toHaveBeenCalledWith({ id: 'u-old', display_name: '' })
    })
  })

  it('marks deactivated accounts', () => {
    render(<UsersPanel />)
    expect(screen.getByText('deactivated')).toBeInTheDocument()
  })
})

/**
 * A new person used to sign in to an empty budget list, and the only way to
 * give them one was a budget card's Sharing menu. Each row now says which
 * budgets a person has, and the admin can change that here.
 */
describe('UsersPanel budget access', () => {
  beforeEach(async () => {
    await new Promise((r) => setTimeout(r, 0))
    window.history.replaceState(null, '')
    changeAccess.mockClear()
    createUser.mockClear()
  })
  afterEach(async () => {
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
  })

  it("lists each person's budgets, marking the ones they own", () => {
    render(<UsersPanel />)
    expect(screen.getByText('Household · owner')).toBeInTheDocument()
    expect(screen.getByText('Trip fund · owner')).toBeInTheDocument()
    // Partner's: a member, so no "owner".
    expect(screen.getAllByText('Household', { selector: '.users-panel__budget' })).toHaveLength(1)
  })

  it('warns about an active person with no budgets', () => {
    USERS[2].is_active = true
    try {
      render(<UsersPanel />)
      expect(
        screen.getByText('None yet. old@home.local will see an empty budget list.')
      ).toBeInTheDocument()
    } finally {
      USERS[2].is_active = false
    }
  })

  it('does not warn about a deactivated account with none', () => {
    render(<UsersPanel />)
    expect(screen.queryByText(/will see an empty budget list/)).not.toBeInTheDocument()
    expect(screen.getByText('None')).toBeInTheDocument()
  })

  it('offers Budget access only for other active people', () => {
    render(<UsersPanel />)
    expect(screen.getAllByRole('button', { name: 'Budget access' })).toHaveLength(1)
  })

  describe('while the member lists are not all in', () => {
    afterEach(() => {
      membersState.isLoading = false
      membersState.isError = false
    })

    // The dialog snapshots the lists when it opens; one still loading would
    // show its budget unticked, and ticking it would 409.
    it('holds Budget access while they load', () => {
      membersState.isLoading = true
      render(<UsersPanel />)
      expect(screen.getByRole('button', { name: 'Budget access' })).toBeDisabled()
    })

    it('holds Budget access when one failed, and says the budgets are unknown', () => {
      membersState.isError = true
      render(<UsersPanel />)
      expect(screen.getByRole('button', { name: 'Budget access' })).toBeDisabled()
      // Partner's Household still shows (that list was read); the account with
      // nothing read is not told it has nothing.
      expect(screen.queryByText(/will see an empty budget list/)).not.toBeInTheDocument()
      expect(screen.getByText("Couldn't be read. Try again later.")).toBeInTheDocument()
    })
  })

  describe('a save that fails', () => {
    beforeEach(() => {
      toastError.mockClear()
    })
    afterEach(() => {
      changeAccess.mockReset()
      changeAccess.mockImplementation(() => Promise.resolve())
    })

    async function trySwap() {
      render(<UsersPanel />)
      await userEvent.click(screen.getByRole('button', { name: 'Budget access' }))
      const dialog = await screen.findByRole('dialog', { name: 'Budgets Partner can use' })
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Household' }))
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Trip fund' }))
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    }

    // Trip fund was added, then removing Household failed. The dialog used to
    // stay open on its first snapshot, so Save again re-sent Trip fund: a 409.
    it('part way: says what went through and closes', async () => {
      const refused = { response: { data: { detail: 'Member not found' } } }
      changeAccess.mockImplementation(() =>
        Promise.reject(new AccessChangeError(['b-trip'], 'b-home', refused))
      )
      await trySwap()
      expect(toastError).toHaveBeenCalledWith(
        'Changed Trip fund. Household was not changed: Member not found'
      )
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Budgets Partner can use' })
        ).not.toBeInTheDocument()
      )
    })

    it('before anything went through: stays open so Save can be tried again', async () => {
      changeAccess.mockImplementation(() =>
        Promise.reject(new AccessChangeError([], 'b-trip', new Error('Network Error')))
      )
      await trySwap()
      // No server detail (a dropped connection): the plain fallback.
      expect(toastError).toHaveBeenCalledWith('Trip fund was not changed: the request failed')
      expect(screen.getByRole('dialog', { name: 'Budgets Partner can use' })).toBeInTheDocument()
    })
  })

  it('saves only what changed', async () => {
    render(<UsersPanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Budget access' }))
    const dialog = await screen.findByRole('dialog', { name: 'Budgets Partner can use' })
    const home = within(dialog).getByRole('checkbox', { name: 'Household' })
    const trip = within(dialog).getByRole('checkbox', { name: 'Trip fund' })
    expect(home).toBeChecked()
    expect(trip).not.toBeChecked()
    await userEvent.click(home)
    await userEvent.click(trip)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(changeAccess).toHaveBeenCalledWith({
      userId: 'u-partner',
      add: ['b-trip'],
      remove: ['b-home'],
    })
  })

  it('sends nothing on Cancel', async () => {
    render(<UsersPanel />)
    await userEvent.click(screen.getByRole('button', { name: 'Budget access' }))
    const dialog = await screen.findByRole('dialog', { name: 'Budgets Partner can use' })
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Trip fund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(changeAccess).not.toHaveBeenCalled()
  })

  it('adds someone with the budget you are in ticked to start', async () => {
    render(<UsersPanel />)
    const canUse = screen.getByRole('group', { name: 'Can use' })
    expect(within(canUse).getByRole('checkbox', { name: 'Trip fund' })).toBeChecked()
    expect(within(canUse).getByRole('checkbox', { name: 'Household' })).not.toBeChecked()
    await userEvent.click(within(canUse).getByRole('checkbox', { name: 'Household' }))
    await userEvent.type(screen.getByLabelText('Email'), 'sam@example.com')
    await userEvent.type(screen.getByLabelText('Initial password'), 'longenough')
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }))
    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'sam@example.com',
        budget_ids: ['b-trip', 'b-home'],
      })
    )
  })
})

/**
 * Set password was disabled until eight characters were typed, with nothing
 * saying why. It is enabled now and answers a short password in the footer.
 */
describe('UsersPanel reset-password dialog', () => {
  beforeEach(async () => {
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    window.history.replaceState(null, '')
    updateUser.mockClear()
  })

  async function openReset() {
    render(<UsersPanel />)
    await userEvent.click(screen.getAllByRole('button', { name: /reset .*password/i })[0])
  }

  it('is a shared dialog form with a labelled password field', async () => {
    await openReset()
    const input = screen.getByLabelText('New password')
    expect(input.closest('form')).toHaveClass('dialog-form')
    // Named by a visible <label> (the shared Field), not a placeholder.
    expect(screen.getByText('New password').tagName).toBe('LABEL')
    expect(screen.getByRole('button', { name: 'Set password' })).toHaveAttribute(
      'data-variant',
      'primary'
    )
  })

  it('keeps Set password enabled and refuses a short password on submit', async () => {
    await openReset()
    await userEvent.type(screen.getByLabelText('New password'), 'short')
    const submit = screen.getByRole('button', { name: 'Set password' })
    expect(submit).toBeEnabled()
    await userEvent.click(submit)
    expect(screen.getByText('Use at least 8 characters')).toHaveClass('dialog-form__error')
    expect(updateUser).not.toHaveBeenCalled()
  })

  it('sets a long-enough password', async () => {
    await openReset()
    await userEvent.type(screen.getByLabelText('New password'), 'longenough')
    await userEvent.click(screen.getByRole('button', { name: 'Set password' }))
    expect(updateUser).toHaveBeenCalledWith({ id: 'u-partner', password: 'longenough' })
  })
})
