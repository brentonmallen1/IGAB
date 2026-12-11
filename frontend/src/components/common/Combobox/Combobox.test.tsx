import { fireEvent, render } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Combobox } from './Combobox'

const OPTIONS = Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` }))
const ROW = 20
const VIEW = 40 // two rows visible

/** jsdom has no layout; give the list a real geometry so the follow-scroll
 *  arithmetic in Combobox has something to act on. */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get() {
      const idx = (this as HTMLElement).dataset.optionIndex
      return idx == null ? 0 : Number(idx) * ROW
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => ROW,
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => VIEW,
  })
})
afterAll(() => {
  for (const k of ['offsetTop', 'offsetHeight', 'clientHeight']) {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
  }
})

function setup() {
  const onChange = vi.fn()
  const utils = render(<Combobox value={null} options={OPTIONS} onChange={onChange} autoFocus />)
  const input = utils.container.querySelector('input')!
  const list = document.querySelector<HTMLElement>('.combobox__list')!
  const option = (i: number) => document.querySelector<HTMLElement>(`[data-option-index="${i}"]`)!
  return { ...utils, input, list, option }
}

describe('Combobox highlight scrolling', () => {
  it('follows the highlight for keyboard navigation', () => {
    const { input, list } = setup()
    expect(list.scrollTop).toBe(0)
    for (let i = 0; i < 3; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
    // highlight 3 sits at 60–80px; the 40px viewport must scroll to show it
    expect(list.scrollTop).toBe(3 * ROW + ROW - VIEW)
  })

  it('never scrolls for a pointer hover — hovering an edge option must not creep the list', () => {
    const { list, option } = setup()
    // an option below the fold, exactly what a pointer at the bottom edge touches
    fireEvent.mouseEnter(option(5))
    expect(list.scrollTop).toBe(0)
    expect(option(5).className).toContain('combobox__option--highlighted')
  })

  it('does not scroll on hover even after keyboard navigation has scrolled it', () => {
    const { input, list, option } = setup()
    for (let i = 0; i < 6; i++) fireEvent.keyDown(input, { key: 'ArrowDown' })
    const scrolled = list.scrollTop
    expect(scrolled).toBeGreaterThan(0)
    fireEvent.mouseEnter(option(1)) // above the fold now
    expect(list.scrollTop).toBe(scrolled)
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(list.scrollTop).not.toBe(scrolled)
  })
})

describe('Combobox Tab', () => {
  function setupTab(extra: Partial<React.ComponentProps<typeof Combobox>> = {}) {
    const onChange = vi.fn()
    const onBlurClose = vi.fn()
    const utils = render(
      <Combobox
        value={null}
        options={OPTIONS}
        onChange={onChange}
        onBlurClose={onBlurClose}
        autoFocus
        {...extra}
      />
    )
    const input = utils.container.querySelector('input')!
    return { ...utils, input, onChange, onBlurClose }
  }

  it('after typing, Tab selects the highlighted option instead of discarding it', () => {
    const { input, onChange } = setupTab()
    fireEvent.change(input, { target: { value: 'Option 12' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onChange).toHaveBeenLastCalledWith('o12')
  })

  it('after arrowing, Tab selects the highlighted option', () => {
    const { input, onChange } = setupTab()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onChange).toHaveBeenCalledWith('o2')
  })

  it('an un-engaged Tab keeps the prior value — tabbing through must not pick the first option', () => {
    const { input, onChange, onBlurClose } = setupTab()
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onChange).not.toHaveBeenCalled()
    expect(onBlurClose).toHaveBeenCalled()
  })

  it('with onTabOut, Tab and Shift+Tab hand the direction over and stop the native move', () => {
    const onTabOut = vi.fn()
    const { input, onBlurClose } = setupTab({ onTabOut })
    const forward = fireEvent.keyDown(input, { key: 'Tab' })
    expect(forward).toBe(false) // default prevented
    expect(onTabOut).toHaveBeenLastCalledWith(1)
    fireEvent.keyDown(input, { key: 'ArrowDown' }) // reopen + engage after the close
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
    expect(onTabOut).toHaveBeenLastCalledWith(-1)
    expect(onBlurClose).not.toHaveBeenCalled()
  })

  it('without onTabOut, Tab lets focus move natively', () => {
    const { input } = setupTab()
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true)
  })
})

describe('Combobox opening on a value it already holds', () => {
  function setupHolding(value: string | null = 'o12') {
    const onChange = vi.fn()
    const utils = render(<Combobox value={value} options={OPTIONS} onChange={onChange} />)
    const input = utils.container.querySelector('input')!
    const listed = () => document.querySelectorAll('.combobox__option').length
    return { ...utils, input, onChange, listed }
  }

  it('lists every option, not only the one already chosen', () => {
    // The account picker that "could not be changed": the box opened holding
    // the selection's label and the list was filtered by it.
    const { input, listed } = setupHolding()
    expect(input.value).toBe('Option 12')
    fireEvent.focus(input)
    expect(listed()).toBe(OPTIONS.length)
  })

  it('narrows only once something is typed', () => {
    const { input, listed } = setupHolding()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Option 2' } })
    // Option 2 and Option 20–29.
    expect(listed()).toBe(11)
  })

  it('lists everything again the next time it opens', () => {
    const { input, listed } = setupHolding()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Option 2' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(listed()).toBe(OPTIONS.length)
  })

  it('opens on the current choice, so Enter straight away keeps it', () => {
    const { input, onChange } = setupHolding()
    fireEvent.focus(input)
    expect(document.querySelector('.combobox__option--highlighted')?.textContent).toBe('Option 12')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('o12')
    expect(onChange).not.toHaveBeenCalledWith('o0')
  })

  it('selects the label on focus so the first keystroke replaces it', () => {
    const { input } = setupHolding()
    fireEvent.focus(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Option 12'.length])
  })

  it('opens at the top when nothing is chosen', () => {
    const { input } = setupHolding(null)
    fireEvent.focus(input)
    expect(document.querySelector('.combobox__option--highlighted')?.textContent).toBe('Option 0')
  })
})

describe('Combobox whose options arrive after it', () => {
  // The wishlist item opened from a link mounted its envelope picker before
  // the categories had loaded, and read "No envelope" for an item that had
  // one: the text was set once, when there was no option to name.
  it('names the chosen option once it is there', () => {
    const { getByRole, rerender } = render(
      <Combobox value="c-fun" options={[]} onChange={() => {}} placeholder="No envelope" />
    )
    expect(getByRole('combobox')).toHaveValue('')
    rerender(
      <Combobox
        value="c-fun"
        options={[{ id: 'c-fun', label: 'Entertainment' }]}
        onChange={() => {}}
        placeholder="No envelope"
      />
    )
    expect(getByRole('combobox')).toHaveValue('Entertainment')
  })
})

describe('Combobox option hints', () => {
  const HINTED = [
    { id: 'g', label: 'Groceries', hint: '$240.00' },
    { id: 'd', label: 'Dining Out', hint: '-$12.50', hintTone: 'negative' as const },
    { id: 'p', label: 'Paycheck' },
  ]

  function open() {
    const utils = render(<Combobox value={null} options={HINTED} onChange={vi.fn()} autoFocus />)
    const hintOf = (label: string) => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('.combobox__option')).find(
        (o) => o.querySelector('.combobox__option-label')?.textContent === label
      )
      return row?.querySelector<HTMLElement>('.combobox__option-hint') ?? null
    }
    return { input: utils.container.querySelector('input')!, hintOf }
  }

  it('draws the figure after the name, toned when overspent', () => {
    const { hintOf } = open()
    expect(hintOf('Groceries')?.textContent).toBe('$240.00')
    expect(hintOf('Groceries')?.className).not.toContain('negative')
    expect(hintOf('Dining Out')?.className).toContain('combobox__option-hint--negative')
    expect(hintOf('Paycheck')).toBeNull()
  })

  it('searches the name only, never the figure', () => {
    const { input } = open()
    fireEvent.change(input, { target: { value: '240' } })
    expect(document.querySelectorAll('.combobox__option')).toHaveLength(0)
    fireEvent.change(input, { target: { value: 'groc' } })
    expect(document.querySelectorAll('.combobox__option')).toHaveLength(1)
  })
})
