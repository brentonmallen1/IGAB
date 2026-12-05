import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu } from '../ContextMenu/ContextMenu'
import { popOverlay, pushOverlay } from '../../../utils/overlayStack'
import { FloatingSelectionBar } from './FloatingSelectionBar'

/**
 * Escape clears a selection, and one press does one thing. Every case below
 * is a surface that sits on top of a selection in the app and has its own use
 * for the key.
 */

function Bar({ onClose, children }: { onClose: () => void; children?: React.ReactNode }) {
  return (
    <>
      <FloatingSelectionBar label="3 selected" onClose={onClose}>
        <FloatingSelectionBar.Button onClick={() => {}}>Delete</FloatingSelectionBar.Button>
      </FloatingSelectionBar>
      {children}
    </>
  )
}

const escape = () => userEvent.keyboard('{Escape}')

describe('FloatingSelectionBar Escape', () => {
  it('clears the selection', async () => {
    const onClose = vi.fn()
    render(<Bar onClose={onClose} />)
    await escape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stops listening once the bar is gone', async () => {
    const onClose = vi.fn()
    const { unmount } = render(<Bar onClose={onClose} />)
    unmount()
    await escape()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves the selection while the key is cancelling something typed', async () => {
    const onClose = vi.fn()
    render(
      <Bar onClose={onClose}>
        <input aria-label="Memo" />
      </Bar>
    )
    await userEvent.click(screen.getByLabelText('Memo'))
    await escape()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves the selection when the editor it was typed in closes on that key', async () => {
    // The inline row editor unmounts on Escape, so by the time the key
    // reaches the bar nothing editable has focus. What mattered is where the
    // key started.
    const onClose = vi.fn()
    function Editor() {
      const [open, setOpen] = useState(true)
      // flushSync: outside a test React commits a key handler's update
      // before the key leaves its root; `act` would hold it until after.
      return open ? (
        <input
          aria-label="Amount"
          onKeyDown={(e) => e.key === 'Escape' && flushSync(() => setOpen(false))}
        />
      ) : null
    }
    render(
      <Bar onClose={onClose}>
        <Editor />
      </Bar>
    )
    await userEvent.click(screen.getByLabelText('Amount'))
    await escape()
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  describe('under a dialog or sheet', () => {
    const overlay = Symbol('dialog')
    afterEach(() => popOverlay(overlay))

    it('leaves the selection: the key closes what is on top', async () => {
      const onClose = vi.fn()
      render(<Bar onClose={onClose} />)
      pushOverlay(overlay)
      await escape()
      expect(onClose).not.toHaveBeenCalled()
    })

    it('leaves the selection when that press is what closes it', async () => {
      // The overlay pops itself in its own handler, before the key reaches
      // the bar — depth is read on the way down, not on the way up.
      const onClose = vi.fn()
      function Dialog() {
        useEffect(() => {
          pushOverlay(overlay)
          const onKey = (e: KeyboardEvent) => e.key === 'Escape' && popOverlay(overlay)
          document.addEventListener('keydown', onKey)
          return () => document.removeEventListener('keydown', onKey)
        }, [])
        return null
      }
      render(
        <Bar onClose={onClose}>
          <Dialog />
        </Bar>
      )
      await escape()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('an open context menu takes the first press, the selection the second', async () => {
    // ContextMenu used to close on Escape and let the key through: one press
    // shut the row menu and dropped the selection it had been opened on.
    const onClose = vi.fn()
    function Page() {
      const [menu, setMenu] = useState(true)
      return (
        <Bar onClose={onClose}>
          {menu && (
            <ContextMenu
              items={[{ id: 'approve', label: 'Approve' }]}
              onSelect={() => {}}
              onClose={() => setMenu(false)}
              anchor={{ x: 100, y: 100 }}
            />
          )}
        </Bar>
      )
    }
    render(<Page />)
    expect(screen.getByRole('menuitem', { name: 'Approve' })).toBeTruthy()

    await escape()
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await escape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a popover that stops the key keeps the selection', async () => {
    // The move-money popover and the multi-month sheet: document listeners in
    // the bubble phase that close themselves and claim the press.
    const onClose = vi.fn()
    const closePopover = vi.fn()
    function Popover() {
      useEffect(() => {
        function onKey(e: KeyboardEvent) {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          closePopover()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [])
      return null
    }
    render(
      <Bar onClose={onClose}>
        <Popover />
      </Bar>
    )
    await escape()
    expect(closePopover).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a handler that prevented the default keeps the selection', async () => {
    const onClose = vi.fn()
    function Claimer() {
      useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && e.preventDefault()
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [])
      return null
    }
    render(
      <Bar onClose={onClose}>
        <Claimer />
      </Bar>
    )
    await escape()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('other keys do nothing', async () => {
    const onClose = vi.fn()
    render(<Bar onClose={onClose} />)
    await userEvent.keyboard('{Enter}a')
    expect(onClose).not.toHaveBeenCalled()
  })
})
