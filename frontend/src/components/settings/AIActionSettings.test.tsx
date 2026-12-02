import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({ value: [] as { key: string; value: string }[] }))
const update = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
vi.mock('../../api/settings', () => ({
  useSettings: () => ({ data: settings.value }),
  useUpdateSetting: () => ({ mutateAsync: update, isPending: false }),
}))

const trust = vi.hoisted(() => ({ value: 'confirm' }))
vi.mock('../../api/ai', () => ({ useAIStatus: () => ({ data: { chat_trust: trust.value } }) }))

import { AIActionSettings } from './AIActionSettings'

// As the server serves them: every setting present, defaults included.
const served = (over: Record<string, string> = {}) =>
  Object.entries({
    ai_actions_enabled: 'true',
    ai_action_move_money: 'ask',
    ai_action_set_assigned: 'ask',
    ai_action_cover_overspending: 'ask',
    ai_action_add_wish: 'ask',
    ...over,
  }).map(([key, value]) => ({ key, value }))

beforeEach(() => {
  settings.value = served({ ai_actions_enabled: 'false' })
  trust.value = 'confirm'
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
    settings.value = served()
    render(<AIActionSettings />)
    const selects = screen.getAllByRole('combobox')
    expect(selects).toHaveLength(4)
    for (const select of selects) expect(select).toHaveValue('ask')
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('saves a kind under its own key', () => {
    settings.value = served()
    render(<AIActionSettings />)
    fireEvent.change(screen.getByLabelText('Cover an overspent envelope'), {
      target: { value: 'never' },
    })
    expect(update).toHaveBeenCalledWith({ key: 'ai_action_cover_overspending', value: 'never' })
  })

  it('shows each kind at the mode it is served', () => {
    settings.value = served({ ai_action_set_assigned: 'never', ai_action_move_money: 'always' })
    render(<AIActionSettings />)
    expect(screen.getByLabelText('Move money between envelopes')).toHaveValue('always')
    expect(screen.getByLabelText("Set an envelope's assigned amount")).toHaveValue('never')
  })

  it("warns on the server's verdict, not on a rule of its own", () => {
    settings.value = served()
    trust.value = 'unasked'
    render(<AIActionSettings />)
    expect(screen.getByRole('note')).toHaveTextContent('without a confirmation in front of you')
  })

  it('does not warn while the server says every change waits', () => {
    // Even with a loose mode on screen: the verdict is what will happen.
    settings.value = served({ ai_action_move_money: 'always' })
    trust.value = 'confirm'
    render(<AIActionSettings />)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})
