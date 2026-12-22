import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SelectionSheet, type SelectionSheetOption } from './SelectionSheet'

const options: SelectionSheetOption[] = [
  { id: 'acc-checking', label: 'Harborstone Checking' },
  { id: 'acc-hysa', label: 'Cascade Point HYSA' },
  { id: 'acc-visa', label: 'Sapphire Visa' },
]

function sheet(open: boolean) {
  return (
    <SelectionSheet
      open={open}
      onClose={() => {}}
      title="To account"
      options={options}
      value={undefined}
      onChange={() => {}}
    />
  )
}

describe('SelectionSheet', () => {
  beforeEach(() => {
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia
    // A sheet from a previous test leaves its history entry behind.
    window.history.replaceState(null, '', '/')
  })

  it('reopens on the full list after closing with a search typed and nothing picked', () => {
    // The sheet stays mounted with an `open` prop, so a search left in it
    // used to come back: the next open showed only the matches.
    const { rerender } = render(sheet(true))
    fireEvent.change(screen.getByLabelText('Search…'), {
      target: { value: 'Sapphire' },
    })
    expect(screen.queryByText('Harborstone Checking')).toBeNull()

    rerender(sheet(false))
    rerender(sheet(true))

    expect(screen.getByLabelText('Search…')).toHaveValue('')
    for (const o of options) expect(screen.getByText(o.label)).toBeInTheDocument()
  })
})
