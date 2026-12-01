/**
 * The AI button's handler, shared by the merge modal and the Payees editor.
 *
 * Both copies it replaced ended in a bare `.then`: a request that failed
 * rejected into nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { NO_PATTERN_MESSAGE } from './patternCandidates'
import { SUGGEST_FAILED_MESSAGE, usePatternSuggestion } from './usePatternSuggestion'

const mutateAsync = vi.fn()
vi.mock('../../../api/ai', () => ({
  useSuggestRegex: () => ({ mutateAsync, isPending: false }),
}))

const toastError = vi.fn()
vi.mock('react-hot-toast', () => ({
  default: { error: (message: string) => toastError(message) },
}))

function setup(initialPattern = '') {
  return renderHook(() => {
    const [pattern, setPattern] = useState(initialPattern)
    return { pattern, ...usePatternSuggestion('b1', setPattern) }
  })
}

beforeEach(() => {
  mutateAsync.mockReset()
  toastError.mockReset()
})

describe('usePatternSuggestion', () => {
  it('fills an empty input with the first candidate and offers them all', async () => {
    mutateAsync.mockResolvedValue(['^ACH DEPOSIT PAYROLL ', 'PAYROLL'])
    const { result } = setup()
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    expect(result.current.pattern).toBe('^ACH DEPOSIT PAYROLL ')
    expect(result.current.candidates).toEqual(['^ACH DEPOSIT PAYROLL ', 'PAYROLL'])
  })

  it('never overwrites what was typed, and still offers the candidates', async () => {
    mutateAsync.mockResolvedValue(['^ACH DEPOSIT PAYROLL '])
    const { result } = setup('^MINE')
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    expect(result.current.pattern).toBe('^MINE')
    expect(result.current.candidates).toEqual(['^ACH DEPOSIT PAYROLL '])
  })

  it('says so when nothing matched', async () => {
    mutateAsync.mockResolvedValue([])
    const { result } = setup()
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    expect(toastError).toHaveBeenCalledWith(NO_PATTERN_MESSAGE)
    expect(result.current.pattern).toBe('')
  })

  it('says so when the request fails, in the server\'s words where it has any', async () => {
    mutateAsync.mockRejectedValueOnce({ response: { data: { detail: 'AI is switched off' } } })
    const { result } = setup()
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    expect(toastError).toHaveBeenCalledWith('AI is switched off')

    mutateAsync.mockRejectedValueOnce(new Error('timeout of 60000ms exceeded'))
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    expect(toastError).toHaveBeenLastCalledWith(SUGGEST_FAILED_MESSAGE)
  })

  it('forgets its candidates when the editor moves to another payee', async () => {
    mutateAsync.mockResolvedValue(['^ACH'])
    const { result } = setup()
    await act(() => result.current.suggest(['ACH DEPOSIT PAYROLL 88']))
    act(() => result.current.reset())
    expect(result.current.candidates).toEqual([])
  })
})
