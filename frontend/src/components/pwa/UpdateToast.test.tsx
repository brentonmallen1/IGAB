import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import toast, { Toaster } from 'react-hot-toast'
import { UpdateToast } from './UpdateToast'

const sw = vi.hoisted(() => ({ onNeedReload: undefined as (() => void) | undefined }))
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: { onNeedReload?: () => void }) => {
    sw.onNeedReload = options.onNeedReload
    return {}
  },
}))

describe('UpdateToast', () => {
  afterEach(() => {
    act(() => toast.remove())
    vi.unstubAllGlobals()
  })

  it('asks before reloading when a new build takes over', () => {
    // autoUpdate reloads the open page itself unless onNeedReload is given;
    // a money app must not lose a half-typed entry to that.
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    render(
      <>
        <Toaster />
        <UpdateToast />
      </>
    )
    expect(sw.onNeedReload).toBeTypeOf('function')
    act(() => sw.onNeedReload!())

    expect(screen.getByText('A new version of IGAB is loaded.')).toBeInTheDocument()
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(reload).toHaveBeenCalledOnce()
  })
})
