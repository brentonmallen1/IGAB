import { useRef, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { useFocusTrap } from '../../../hooks/useFocusTrap'
import { AnchoredPanel } from './AnchoredPanel'

/**
 * The panel is portalled to the end of <body>, so Tab from its button went on
 * through the page and never reached what was in it.
 */
function Harness() {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button ref={ref} onClick={() => setOpen((o) => !o)}>
        Period
      </button>
      <button>Next on the page</button>
      <AnchoredPanel
        anchorRef={ref}
        open={open}
        onClose={() => setOpen(false)}
        label="Choose a period"
        width={200}
      >
        <button>Last Month</button>
      </AnchoredPanel>
    </>
  )
}

const opened = async () => {
  const user = userEvent.setup()
  render(<Harness />)
  await user.tab()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
  return user
}

describe('AnchoredPanel from the keyboard', () => {
  it('takes focus on opening, so Tab reaches its first control', async () => {
    const user = await opened()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Last Month' })).toHaveFocus()
  })

  it('gives focus back to its button on Escape', async () => {
    const user = await opened()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Period' })).toHaveFocus()
  })

  it('leaves focus where a press outside put it', async () => {
    const user = await opened()
    await user.click(screen.getByRole('button', { name: 'Next on the page' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Next on the page' })).toHaveFocus()
  })

  it('keeps the focus when the button is in a dialog, whose trap would take it back', async () => {
    function Dialog() {
      const ref = useFocusTrap<HTMLDivElement>(undefined, { initialFocus: false })
      return (
        <div ref={ref} tabIndex={-1}>
          <Harness />
        </div>
      )
    }
    const user = userEvent.setup()
    render(<Dialog />)
    screen.getByRole('button', { name: 'Period' }).focus()
    await user.keyboard('{Enter}')
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByRole('dialog', { name: 'Choose a period' })).toHaveFocus()
  })
})
