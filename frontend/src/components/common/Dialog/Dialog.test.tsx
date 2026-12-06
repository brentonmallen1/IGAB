import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Dialog } from './Dialog'
import { Button } from '../../ui'

const isMobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useMediaQuery', () => ({
  useIsMobile: () => isMobile.value,
  useIsTouch: () => isMobile.value,
}))

function Item() {
  return (
    <Dialog
      title="Trekking poles"
      eyebrow="Trailhead Outfitters"
      description="trailhead.example/poles"
      headerActions={<Button size="sm">Edit</Button>}
      onClose={() => {}}
      historyKey="item"
      width="lg"
    >
      body
    </Dialog>
  )
}

/** A header that says more than its title (the wishlist's item, bought and
 *  let-go dialogs): an eyebrow, a description and controls, on a desktop in
 *  the header and on a phone at the top of the sheet's body. */
describe('Dialog header', () => {
  beforeEach(() => {
    window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia
    window.history.replaceState(null, '', '/')
  })
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('on a desktop puts all three in the header, the title still the name', () => {
    isMobile.value = false
    const { container } = render(<Item />)
    const dialog = screen.getByRole('dialog', { name: 'Trekking poles' })
    const head = container.ownerDocument.querySelector('.dialog__head')!
    expect(head).toHaveClass('dialog__head--stacked')
    expect(within(head as HTMLElement).getByText('Trailhead Outfitters')).toBeInTheDocument()
    expect(within(head as HTMLElement).getByText('trailhead.example/poles')).toBeInTheDocument()
    expect(within(head as HTMLElement).getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(within(dialog).getByRole('heading', { name: 'Trekking poles' })).toBeInTheDocument()
  })

  it('without them is the plain header it always was', () => {
    isMobile.value = false
    render(
      <Dialog title="Plain" onClose={() => {}} historyKey="plain" width="md">
        body
      </Dialog>
    )
    const head = document.querySelector('.dialog__head')!
    expect(head).not.toHaveClass('dialog__head--stacked')
    expect(document.querySelector('.dialog__titles')).toBeNull()
  })

  it('on a phone opens the body with them, under the sheet title', () => {
    isMobile.value = true
    render(<Item />)
    const intro = document.querySelector('.dialog__intro') as HTMLElement
    expect(intro).not.toBeNull()
    expect(within(intro).getByText('Trailhead Outfitters')).toBeInTheDocument()
    expect(within(intro).getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })
})
