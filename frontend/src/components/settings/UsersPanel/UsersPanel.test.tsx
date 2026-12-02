/**
 * User administration affordances: the env-managed admin must never be
 * offered a password reset (the API would refuse and boot would revert it),
 * you cannot deactivate yourself, and everyone else gets both actions.
 */
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedUser } from '../../../api/users'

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
vi.mock('../../../api/users', () => ({
  useUsers: () => ({ data: USERS, isLoading: false }),
  useCreateUser: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateUser: () => ({ mutateAsync: updateUser, isPending: false }),
}))
vi.mock('../../../api/auth', () => ({
  useCurrentUser: () => ({ data: USERS[0] }),
}))

const confirm = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve(true)))
vi.mock('../../../stores/confirmStore', () => ({ confirmAsync: confirm }))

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
      const input = await screen.findByLabelText('Display name')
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
      expect(await screen.findByLabelText('Display name')).toHaveValue('')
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
    expect(input.closest('label')).toHaveClass('dialog-form__field')
    expect(screen.getByRole('button', { name: 'Set password' })).toHaveClass(
      'dialog-btn',
      'dialog-btn--primary'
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
