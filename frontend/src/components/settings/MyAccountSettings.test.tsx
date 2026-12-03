import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const me = vi.hoisted(() => ({
  value: {
    id: 'u1',
    email: 'jane@example.com',
    display_name: 'Jane Doe' as string | null,
    is_admin: false,
    coach_tone: 'gentle',
    coach_tones: ['gentle', 'balanced', 'blunt'],
    assistant_voice: 'warm',
    assistant_voices: ['steady', 'warm', 'playful', 'dry', 'cheer', 'plain'],
    assistant_voice_is_own: false,
  },
}))
const update = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
vi.mock('../../api/auth', () => ({
  useCurrentUser: () => ({ data: me.value }),
  useUpdateMe: () => ({ mutateAsync: update, isPending: false }),
}))

import { MyAccountSettings } from './MyAccountSettings'

beforeEach(() => {
  me.value = {
    ...me.value,
    display_name: 'Jane Doe',
    coach_tone: 'gentle',
    coach_tones: ['gentle', 'balanced', 'blunt'],
    assistant_voice: 'warm',
    assistant_voice_is_own: false,
  }
  update.mockClear()
})

describe('MyAccountSettings', () => {
  it('shows the name you go by and saves a new one', async () => {
    render(<MyAccountSettings />)
    const input = screen.getByLabelText('Your name')
    expect(input).toHaveValue('Jane Doe')
    // Nothing to save until something is typed.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.change(input, { target: { value: 'Jane D.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ display_name: 'Jane D.' }))
  })

  it('shows the email as the name you go by until you set one', () => {
    me.value = { ...me.value, display_name: null }
    render(<MyAccountSettings />)
    expect(screen.getByLabelText('Your name')).toHaveValue('')
    expect(screen.getByPlaceholderText('jane@example.com')).toBeInTheDocument()
  })

  it('can be cleared', async () => {
    render(<MyAccountSettings />)
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ display_name: '' }))
  })

  it('lists the tones it is served, in the order served, the current one picked', () => {
    render(<MyAccountSettings />)
    const group = screen.getByRole('radiogroup', { name: 'How direct' })
    const tones = within(group).getAllByRole('radio')
    expect(tones.map((t) => t.textContent)).toEqual(['Gentle', 'Balanced', 'Blunt'])
    expect(tones[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('saves a tone the moment it is picked', async () => {
    render(<MyAccountSettings />)
    fireEvent.click(screen.getByRole('radio', { name: 'Blunt' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ coach_tone: 'blunt' }))
  })

  it('keeps a name still being typed when a tone is picked', async () => {
    render(<MyAccountSettings />)
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Jane D.' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Blunt' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ coach_tone: 'blunt' }))
    expect(screen.getByLabelText('Your name')).toHaveValue('Jane D.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('says, whatever the tone, that the decision stays yours', () => {
    me.value = { ...me.value, coach_tone: 'blunt' }
    render(<MyAccountSettings />)
    expect(screen.getByText(/never says whether you should buy something/)).toBeInTheDocument()
    expect(screen.getByText(/says it straight/)).toBeInTheDocument()
  })

  it('shows a tone a newer server added by its own name', () => {
    me.value = { ...me.value, coach_tones: ['gentle', 'terse'], coach_tone: 'terse' }
    render(<MyAccountSettings />)
    expect(screen.getByRole('radio', { name: 'terse' })).toBeInTheDocument()
  })

  it('lists the personalities, the household one picked until you pick your own', () => {
    render(<MyAccountSettings />)
    const group = screen.getByRole('radiogroup', { name: 'Personality' })
    expect(within(group).getAllByRole('radio')).toHaveLength(6)
    expect(within(group).getByRole('radio', { name: /^Warm/ })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByText('The household’s, until you pick your own.')).toBeInTheDocument()
  })

  it('saves a personality the moment it is picked, and can go back to the household’s', async () => {
    render(<MyAccountSettings />)
    fireEvent.click(screen.getByRole('radio', { name: /^Dry/ }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ assistant_voice: 'dry' }))

    me.value = { ...me.value, assistant_voice: 'dry', assistant_voice_is_own: true }
    render(<MyAccountSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Use the household’s instead' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ assistant_voice: '' }))
  })

  it('previews the pair on a sample question, and changes with either', () => {
    me.value = { ...me.value, assistant_voice: 'dry', coach_tone: 'blunt' }
    render(<MyAccountSettings />)
    expect(screen.getByText(/Groceries pays, or nobody does/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Tempted' }))
    expect(screen.getByText(/Fun Money says no/)).toBeInTheDocument()
  })
})
