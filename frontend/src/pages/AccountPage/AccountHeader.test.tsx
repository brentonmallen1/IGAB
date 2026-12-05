/**
 * The account header stated its working balance twice.
 *
 * Once inside the fold control and once as the `=` term of the equation —
 * same value, same 22px/700, three lines apart, differing only in the casing
 * of the label. It survived because this page had no component test of any
 * kind: a dozen hooks deep, nothing mounted it, and nothing could see that
 * two render sites had converged on one number.
 *
 * So the header is its own prop-driven component now, and these hold
 * the rule that replaced the duplication: the working balance appears exactly
 * ONCE, and which spelling you get is the fold.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import { DETAIL_ID } from './AccountBalances'
import { AccountHeader } from './AccountHeader'

vi.mock('../../hooks/useMediaQuery', () => ({
  useIsMobile: () => false,
  useIsTouch: () => false,
}))

const money = (n: number) =>
  `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2 })}`

function draw(
  collapsed: boolean,
  onToggle = vi.fn(),
  figures = { balance: 8243.24, clearedBalance: 8253.9, unclearedBalance: -10.66 }
) {
  const { container } = render(
    <MemoryRouter initialEntries={['/accounts/acc-1']}>
      <AccountHeader
        name="Checking"
        {...figures}
        collapsed={collapsed}
        onToggle={onToggle}
        formatMoney={money}
        pills={<span>On budget</span>}
        actions={<button type="button">Reconcile</button>}
      />
    </MemoryRouter>
  )
  return container
}

const toggleIn = (c: HTMLElement) => within(c).getByRole('button', { name: /account details/ })

/** Every rendering of the working balance that a person can actually see. */
const visibleWorking = (container: HTMLElement) => {
  const detail = container.querySelector(`#${DETAIL_ID}`)!
  const hidden = detail.classList.contains('account-page__balances--collapsed')
  return [...container.querySelectorAll('.account-page__balance-value')].filter(
    (el) => el.textContent === '$8,243.24' && !(hidden && detail.contains(el))
  )
}

describe('the working balance is stated once', () => {
  it('folded: once, as the headline', () => {
    const c = draw(true)
    expect(visibleWorking(c)).toHaveLength(1)
    // The parts are hidden when folded. Asserted as the class, not with
    // toBeVisible: jsdom loads no stylesheet, so a class-driven display:none
    // is invisible to it — see themes/overlayBounds.test.ts for the same
    // reason applied to geometry.
    expect(c.querySelector(`#${DETAIL_ID}`)).toHaveClass('account-page__balances--collapsed')
  })

  it('open: once, as the result of the equation', () => {
    const c = draw(false)
    expect(visibleWorking(c)).toHaveLength(1)
    const detail = c.querySelector(`#${DETAIL_ID}`) as HTMLElement
    expect(within(detail).getByText('Cleared')).toBeInTheDocument()
    expect(within(detail).getByText('Uncleared')).toBeInTheDocument()
    // and it is the `=` term, not a second headline above it
    expect(c.querySelector('.account-page__balance-item--working')).toBeTruthy()
  })

  it.each([true, false])('never both (collapsed=%s)', (collapsed) => {
    // The regression this file exists for. If the headline ever renders
    // alongside the equation again, this is the line that fails.
    expect(visibleWorking(draw(collapsed))).toHaveLength(1)
  })
})

describe('the fold control does not move', () => {
  it.each([true, false])('is the last thing on the title row (collapsed=%s)', (collapsed) => {
    // The control used to lead the figures, which put it on the header's top
    // row when folded and its second row when open — it changed rows when you
    // pressed it, which reads as a glitch however correct it is. It now ends
    // the title row in both states, and the equation is in the body under
    // it. Geometry is measured in Chrome; what a test can hold is placement.
    const c = draw(collapsed)
    const toggle = toggleIn(c)
    const titleRow = toggle.closest('[data-slot="title-row"]')!
    expect(titleRow).toBeTruthy()
    const meta = titleRow.lastElementChild!
    expect(meta.lastElementChild!.contains(toggle)).toBe(true)
    expect(c.querySelector(`#${DETAIL_ID}`)!.closest('[data-slot="body"]')).toBeTruthy()
  })

  it('carries only the chevron, so its width does not change with the state', () => {
    // Folded it used to wrap the balance too, which made it a different shape
    // in each state — the other half of why it read as jumping.
    for (const collapsed of [true, false]) {
      const c = draw(collapsed)
      const toggle = toggleIn(c)
      expect(toggle.textContent).toBe('')
    }
  })

  it.each([true, false])(
    'says what it controls, and that target is mounted either way (collapsed=%s)',
    (collapsed) => {
      // aria-controls pointing at an unmounted node is a broken relationship,
      // which is why the detail block is hidden by class rather than removed.
      const c = draw(collapsed)
      const btn = toggleIn(c)
      expect(btn).toHaveAttribute('aria-expanded', String(!collapsed))
      expect(btn).toHaveAttribute('aria-controls', DETAIL_ID)
      expect(c.querySelector(`#${DETAIL_ID}`)).toBeTruthy()
    }
  )

  it('is named, since it is an icon with no text of its own', () => {
    draw(true)
    expect(screen.getByRole('button', { name: 'Show account details' })).toBeInTheDocument()
  })

  it('toggles', () => {
    const onToggle = vi.fn()
    draw(true, onToggle)
    fireEvent.click(screen.getByRole('button', { name: 'Show account details' }))
    expect(onToggle).toHaveBeenCalledOnce()
  })
})

describe('folded, the cleared balance rides beside the working balance', () => {
  /** Every rendering of the cleared balance that a person can actually see. */
  const visibleCleared = (container: HTMLElement) => {
    const detail = container.querySelector(`#${DETAIL_ID}`)!
    const hidden = detail.classList.contains('account-page__balances--collapsed')
    return [...container.querySelectorAll('.account-page__balance-value')].filter(
      (el) => el.textContent === '$8,253.90' && !(hidden && detail.contains(el))
    )
  }

  it('folded: Working is the headline and Cleared sits beside it, smaller', () => {
    const c = draw(true)
    const headline = c.querySelector('.account-page__balance-headline') as HTMLElement
    expect(within(headline).getByText('Working balance')).toBeInTheDocument()
    expect(within(headline).getByText('Cleared')).toBeInTheDocument()
    expect(within(headline).getByText('$8,253.90')).toHaveClass(
      'account-page__balance-value--secondary'
    )
    // Working comes first: it is the figure you navigate by.
    const values = [...headline.querySelectorAll('.account-page__balance-value')]
    expect(values.map((v) => v.textContent)).toEqual(['$8,243.24', '$8,253.90'])
  })

  it.each([true, false])('is stated once either way (collapsed=%s)', (collapsed) => {
    // Open, the headline goes and Cleared is the equation's first term — the
    // same once-only rule the working balance keeps.
    expect(visibleCleared(draw(collapsed))).toHaveLength(1)
  })

  it('takes the same sign colour as the equation', () => {
    const container = draw(true, vi.fn(), {
      balance: -120,
      clearedBalance: -80,
      unclearedBalance: -40,
    })
    const headline = container.querySelector('.account-page__balance-headline') as HTMLElement
    expect(within(headline).getByText('-$80.00')).toHaveClass('negative')
    expect(within(headline).getByText('-$120.00')).toHaveClass('negative')
  })
})
