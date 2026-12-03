import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settings = vi.hoisted(() => ({
  value: [] as { key: string; value: string; is_set?: boolean }[],
}))
const update = vi.hoisted(() =>
  vi.fn((_: { key: string; value: string }): Promise<unknown> => Promise.resolve({}))
)
vi.mock('../../api/settings', () => ({
  useSettings: () => ({ data: settings.value }),
  useUpdateSetting: () => ({ mutateAsync: update, isPending: false }),
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: { error: toastError } }))
const check = vi.hoisted(() => ({
  mutate: vi.fn(),
  data: undefined as unknown,
  isPending: false,
  isError: false,
  error: null,
}))
vi.mock('../../api/ai', () => ({ useCheckWebLoader: () => check }))

import { AIWebSettings } from './AIWebSettings'

// As the server serves them: every setting present, defaults included.
const served = (over: Record<string, string> = {}) =>
  Object.entries({
    ai_web_enabled: 'false',
    ai_web_flaresolverr_enabled: 'false',
    ai_web_flaresolverr_host: '',
    ai_web_flaresolverr_port: '8191',
    ai_web_browser_enabled: 'false',
    ai_web_browser_address: '',
    ai_web_browser_token: '',
    ai_web_screenshots: 'false',
    ...over,
  }).map(([key, value]) => ({ key, value }))

beforeEach(() => {
  settings.value = served()
  update.mockReset()
  update.mockResolvedValue({})
  toastError.mockClear()
  check.mutate.mockReset()
  check.data = undefined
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
    expect(screen.getAllByRole('switch')).toHaveLength(3)
    expect(screen.queryByLabelText('FlareSolverr address')).not.toBeInTheDocument()

    settings.value = served({ ai_web_enabled: 'true', ai_web_flaresolverr_enabled: 'true' })
    rerender(<AIWebSettings />)
    expect(screen.getByLabelText('FlareSolverr address')).toHaveValue('')
    expect(screen.getByLabelText('FlareSolverr port')).toHaveValue('8191')
    expect(screen.getByText(/Until a host is set, FlareSolverr is skipped/)).toBeInTheDocument()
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

describe('the browser', () => {
  const on = (over: Record<string, string> = {}) =>
    served({ ai_web_enabled: 'true', ai_web_browser_enabled: 'true', ...over })

  it('lists the ways a page is loaded, in the order they are tried', () => {
    settings.value = served({ ai_web_enabled: 'true' })
    render(<AIWebSettings />)
    const items = screen.getAllByRole('listitem').map((li) => li.textContent ?? '')
    expect(items[0]).toMatch(/headless browser/)
    expect(items[1]).toMatch(/FlareSolverr/)
    expect(items[2]).toMatch(/Directly from this server/)
  })

  it('saves an address and a token together', async () => {
    settings.value = on()
    render(<AIWebSettings />)
    fireEvent.change(screen.getByLabelText('Browser address'), {
      target: { value: 'ws://obscura.lan:9222' },
    })
    fireEvent.change(screen.getByLabelText('Browser token'), { target: { value: 'secret' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0])
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    expect(update).toHaveBeenCalledWith({
      key: 'ai_web_browser_address',
      value: 'ws://obscura.lan:9222',
    })
    expect(update).toHaveBeenCalledWith({ key: 'ai_web_browser_token', value: 'secret' })
  })

  it('never shows a saved token, only that there is one, and can forget it', () => {
    settings.value = on().map((s) =>
      s.key === 'ai_web_browser_token' ? { ...s, is_set: true } : s
    )
    render(<AIWebSettings />)
    const token = screen.getByLabelText('Browser token')
    expect(token).toHaveValue('')
    expect(token).toHaveAttribute('placeholder', 'Token saved — type to replace')
    fireEvent.click(screen.getByRole('button', { name: 'Forget token' }))
    expect(update).toHaveBeenCalledWith({ key: 'ai_web_browser_token', value: '' })
  })

  it('takes a token typed and cleared again as leaving the saved one alone', async () => {
    settings.value = on().map((s) =>
      s.key === 'ai_web_browser_token' ? { ...s, is_set: true } : s
    )
    render(<AIWebSettings />)
    const token = screen.getByLabelText('Browser token')
    fireEvent.change(token, { target: { value: 'oops' } })
    fireEvent.change(token, { target: { value: '' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[0])
    await waitFor(() => expect(check.mutate).toHaveBeenCalledWith('browser'))
    expect(update).not.toHaveBeenCalled()
  })

  it('saves what was typed before testing it', async () => {
    settings.value = on()
    render(<AIWebSettings />)
    fireEvent.change(screen.getByLabelText('Browser address'), {
      target: { value: 'http://chrome.lan:9222' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[0])
    await waitFor(() => expect(check.mutate).toHaveBeenCalledWith('browser'))
    expect(update).toHaveBeenCalledWith({
      key: 'ai_web_browser_address',
      value: 'http://chrome.lan:9222',
    })
  })

  it('does not test an address the server refused', async () => {
    settings.value = on()
    update.mockRejectedValue({ isAxiosError: true, response: { data: { detail: 'no' } } })
    render(<AIWebSettings />)
    fireEvent.change(screen.getByLabelText('Browser address'), { target: { value: 'nowhere' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Test' })[0])
    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(check.mutate).not.toHaveBeenCalled()
  })

  it('says how the test went', () => {
    settings.value = on({ ai_web_browser_address: 'ws://obscura.lan:9222' })
    check.data = { ok: true, via: 'browser', seconds: 1.2, title: 'Wikipedia', message: null }
    const { rerender } = render(<AIWebSettings />)
    expect(screen.getByRole('status')).toHaveTextContent('Loaded “Wikipedia” in 1.2 s')

    check.data = {
      ok: false,
      via: 'browser',
      seconds: null,
      title: null,
      message: 'No address is set.',
    }
    rerender(<AIWebSettings />)
    expect(screen.getByRole('status')).toHaveTextContent('No address is set.')
  })
})

describe('pictures of pages', () => {
  it('are offered only with the browser on, since only it can take one', () => {
    settings.value = served({ ai_web_enabled: 'true' })
    const { rerender } = render(<AIWebSettings />)
    expect(screen.queryByText('Keep a picture of each page read')).not.toBeInTheDocument()
    settings.value = served({ ai_web_enabled: 'true', ai_web_browser_enabled: 'true' })
    rerender(<AIWebSettings />)
    fireEvent.click(screen.getByRole('switch', { name: /Keep a picture of each page read/ }))
    expect(update).toHaveBeenCalledWith({ key: 'ai_web_screenshots', value: 'true' })
  })
})
