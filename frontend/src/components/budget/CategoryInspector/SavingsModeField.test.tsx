/**
 * "Counts as saved: while it’s in the budget / when it leaves the budget" — on savings
 * categories only, checked from the served role, saved through the category
 * update so the change log can undo it.
 */
import { render as rtlRender, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCategory } from '../../../test-utils/factories'
import type { Category } from '../../../types'

const update = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  isError: false,
  error: null as unknown,
}))

vi.mock('../../../api/categories', () => ({
  useUpdateCategory: () => update,
}))

import { SavingsModeField } from './SavingsModeField'

/** Rendered inside a router: the surface links into the Guide. */
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter })

function show(over: Partial<Category> = {}, tagKeys: string[] = ['savings']) {
  return render(
    <SavingsModeField
      category={makeCategory({ id: 'cat-1', savings_role: 'sent_out', ...over })}
      budgetId="b1"
      tagKeys={tagKeys}
    />
  )
}

const sentOut = () => screen.getByRole('radio', { name: /when it leaves the budget/ })
const keptHere = () => screen.getByRole('radio', { name: /while it’s in the budget/ })

beforeEach(() => {
  update.mutate.mockReset()
  update.isPending = false
  update.isError = false
  update.error = null
})

describe('SavingsModeField', () => {
  it('renders nothing for a category that is not a savings category', () => {
    const { container } = show({ savings_role: 'none' }, [])
    expect(container).toBeEmptyDOMElement()
  })

  it('asks the question as a group, checked from the served role', () => {
    show({ savings_role: 'kept_here' })
    expect(screen.getByRole('radiogroup', { name: 'Counts as saved:' })).toBeInTheDocument()
    expect(keptHere()).toBeChecked()
    expect(sentOut()).not.toBeChecked()
  })

  it('says what each choice does', () => {
    show()
    expect(sentOut()).toHaveAccessibleDescription(
      'Anything that leaves this envelope counts as saved — a transfer to an off-budget account or a payment anywhere IGAB doesn’t track; assigning doesn’t.'
    )
    expect(keptHere()).toHaveAccessibleDescription(
      'What this envelope holds is saved, whichever on-budget account the money sits in; spending from it lowers your savings.'
    )
  })

  // Native radios grouped by a name built from the category id, so two of
  // these on one page could not share a choice. RadioGroup scopes each group
  // itself: two categories' fields keep their own answers.
  it('keeps two categories apart', () => {
    render(
      <>
        <SavingsModeField
          category={makeCategory({ id: 'cat-1', savings_role: 'sent_out' })}
          budgetId="b1"
          tagKeys={['savings']}
        />
        <SavingsModeField
          category={makeCategory({ id: 'cat-2', savings_role: 'kept_here' })}
          budgetId="b1"
          tagKeys={['savings']}
        />
      </>
    )
    const [first, second] = screen.getAllByRole('radiogroup')
    expect(within(first).getByRole('radio', { name: /when it leaves/ })).toBeChecked()
    expect(within(second).getByRole('radio', { name: /while it’s in/ })).toBeChecked()
    const ids = screen.getAllByRole('radio').map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('marks the served role as the default when nothing is stored, with no reset', () => {
    show({ savings_mode: null, savings_role: 'kept_here' })
    expect(keptHere()).toHaveAccessibleName('while it’s in the budget (default)')
    expect(sentOut()).toHaveAccessibleName('when it leaves the budget')
    expect(screen.queryByRole('button', { name: 'Use default' })).not.toBeInTheDocument()
  })

  it('drops the marker and offers "Use default" once a mode is chosen', async () => {
    show({ savings_mode: 'kept_here', savings_role: 'kept_here' })
    expect(keptHere()).toHaveAccessibleName('while it’s in the budget')

    await userEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(update.mutate).toHaveBeenCalledWith({ id: 'cat-1', savings_mode: null })
  })

  it('selecting a mode sends savings_mode through the category update', async () => {
    show()
    await userEvent.click(keptHere())
    expect(update.mutate).toHaveBeenCalledWith({ id: 'cat-1', savings_mode: 'kept_here' })
  })

  it('moves between the choices with the keyboard', async () => {
    show()
    sentOut().focus()
    // Held down, as a real key press is: the group moves focus on the next
    // tick and checks what it lands on only while the arrow is still down.
    await userEvent.keyboard('{ArrowDown>}')
    await vi.waitFor(() =>
      expect(update.mutate).toHaveBeenCalledWith({ id: 'cat-1', savings_mode: 'kept_here' })
    )
    await userEvent.keyboard('{/ArrowDown}')
  })

  it.each([['savings'], ['emergency_fund']])(
    'says a %s and Long-term expense category counts as savings',
    (key) => {
      show({}, [key, 'long_term_expense'])
      expect(
        screen.getByText(
          'Also tagged Long-term expense: it counts as savings, not as a sinking fund.'
        )
      ).toBeInTheDocument()
    }
  )

  it('says nothing about sinking funds otherwise', () => {
    show()
    expect(screen.queryByText(/sinking fund/)).not.toBeInTheDocument()
  })

  it('is disabled while saving and says when a save failed', () => {
    update.isPending = true
    update.isError = true
    update.error = new Error('nope')
    show()
    expect(sentOut()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save how this category counts')
  })

  it('links to how the two modes count', () => {
    show()
    expect(screen.getByRole('link', { name: /How this counts/ })).toHaveAttribute(
      'href',
      '/guide?tab=aside#savings-modes'
    )
  })
})
