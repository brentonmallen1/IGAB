import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({ value: [] as { key: string; value: string }[] }))
const update = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
vi.mock('../../api/settings', () => ({
  useSettings: () => ({ data: settings.value }),
  useUpdateSetting: () => ({ mutateAsync: update, isPending: false }),
}))

import { AIActionSettings } from './AIActionSettings'

const on = { key: 'ai_actions_enabled', value: 'true' }

beforeEach(() => {
  settings.value = []
  update.mockClear()
})

describe('AIActionSettings', () => {
  it('is off as shipped, with nothing else to set', () => {
    render(<AIActionSettings />)
    expect(screen.getByRole('switch')).not.toBeChecked()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('switches on with one setting', () => {
    render(<AIActionSettings />)
    fireEvent.click(screen.getByRole('switch'))
    expect(update).toHaveBeenCalledWith({ key: 'ai_actions_enabled', value: 'true' })
  })

  it('asks every time for every kind until told otherwise', () => {
    settings.value = [on]
    render(<AIActionSettings />)
    const selects = screen.getAllByRole('combobox')
    expect(selects).toHaveLength(3)
    for (const select of selects) expect(select).toHaveValue('ask')
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('saves a kind under its own key', () => {
    settings.value = [on]
    render(<AIActionSettings />)
    fireEvent.change(screen.getByLabelText('Cover an overspent envelope'), {
      target: { value: 'never' },
    })
    expect(update).toHaveBeenCalledWith({ key: 'ai_action_cover_overspending', value: 'never' })
  })

  it.each(['always', 'ask_once'])('warns once a kind is set to %s', (mode) => {
    settings.value = [on, { key: 'ai_action_move_money', value: mode }]
    render(<AIActionSettings />)
    expect(screen.getByRole('note')).toHaveTextContent('without a confirmation in front of you')
  })
})
