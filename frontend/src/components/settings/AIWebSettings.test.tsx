import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({ value: [] as { key: string; value: string }[] }))
const update = vi.hoisted(() =>
  vi.fn((_: { key: string; value: string }): Promise<unknown> => Promise.resolve({}))
)
vi.mock('../../api/settings', () => ({
  useSettings: () => ({ data: settings.value }),
  useUpdateSetting: () => ({ mutateAsync: update, isPending: false }),
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: { error: toastError } }))

import { AIWebSettings } from './AIWebSettings'

// As the server serves them: every setting present, defaults included.
const served = (over: Record<string, string> = {}) =>
  Object.entries({
    ai_web_enabled: 'false',
    ai_web_flaresolverr_enabled: 'false',
    ai_web_flaresolverr_host: '',
    ai_web_flaresolverr_port: '8191',
    ...over,
  }).map(([key, value]) => ({ key, value }))

beforeEach(() => {
  settings.value = served()
  update.mockReset()
  update.mockResolvedValue({})
  toastError.mockClear()
})

describe('AIWebSettings', () => {
  it('is off as shipped, with nothing else to set', () => {
    render(<AIWebSettings />)
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.getByRole('switch')).not.toBeChecked()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('says what switching it on lets out of the house', () => {
    render(<AIWebSettings />)
    expect(screen.getByText(/Only pasted links; it cannot search/)).toBeInTheDocument()
    expect(screen.getByText(/nothing about you or your budget/)).toBeInTheDocument()
  })

  it('switches on with one setting', () => {
    render(<AIWebSettings />)
    fireEvent.click(screen.getByRole('switch'))
    expect(update).toHaveBeenCalledWith({ key: 'ai_web_enabled', value: 'true' })
  })

  it('offers the proxy only once link reading is on, and its address only once it is', () => {
    settings.value = served({ ai_web_enabled: 'true' })
    const { rerender } = render(<AIWebSettings />)
    expect(screen.getAllByRole('switch')).toHaveLength(2)
    expect(screen.queryByLabelText('FlareSolverr address')).not.toBeInTheDocument()

    settings.value = served({ ai_web_enabled: 'true', ai_web_flaresolverr_enabled: 'true' })
    rerender(<AIWebSettings />)
    expect(screen.getByLabelText('FlareSolverr address')).toHaveValue('')
    expect(screen.getByLabelText('FlareSolverr port')).toHaveValue('8191')
    expect(screen.getByText(/Until a host is set, pages are loaded directly/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('saves only what was changed', async () => {
    settings.value = served({ ai_web_enabled: 'true', ai_web_flaresolverr_enabled: 'true' })
    render(<AIWebSettings />)
    fireEvent.change(screen.getByLabelText('FlareSolverr address'), {
      target: { value: ' flaresolverr.lan ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        key: 'ai_web_flaresolverr_host',
        value: 'flaresolverr.lan',
      })
    )
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('keeps a host the server refused, so it can be corrected', async () => {
    settings.value = served({ ai_web_enabled: 'true', ai_web_flaresolverr_enabled: 'true' })
    update.mockRejectedValue({
      isAxiosError: true,
      response: { data: { detail: 'ai_web_flaresolverr_host must be a host name alone' } },
    })
    render(<AIWebSettings />)
    const input = screen.getByLabelText('FlareSolverr address')
    fireEvent.change(input, { target: { value: 'http://flaresolverr.lan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(input).toHaveValue('http://flaresolverr.lan')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
})
