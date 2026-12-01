import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { KeyboardEvent } from 'react'
import { useSortableColumns } from './useSortableColumns'

type Key = 'name' | 'count'

describe('useSortableColumns', () => {
  it('starts on the given column in the given direction', () => {
    const { result } = renderHook(() =>
      useSortableColumns<Key>('name', { firstDescending: false })
    )
    expect(result.current.sortKey).toBe('name')
    expect(result.current.sortableProps('name')['aria-sort']).toBe('ascending')
    expect(result.current.sortableProps('count')['aria-sort']).toBeUndefined()
  })

  it('flips the direction when the same column is picked again', () => {
    const { result } = renderHook(() =>
      useSortableColumns<Key>('name', { firstDescending: false })
    )
    act(() => result.current.toggleSort('name'))
    expect(result.current.sortDesc).toBe(true)
    expect(result.current.sortableProps('name')['aria-sort']).toBe('descending')
  })

  it('starts a newly picked column in its first direction, whatever the last one was in', () => {
    const { result } = renderHook(() =>
      useSortableColumns<Key>('name', { firstDescending: false })
    )
    act(() => result.current.toggleSort('name')) // now descending
    act(() => result.current.toggleSort('count'))
    expect(result.current.sortKey).toBe('count')
    expect(result.current.sortDesc).toBe(false)
  })

  it('sorts from the keyboard — the Payees headers could only be clicked', () => {
    const { result } = renderHook(() =>
      useSortableColumns<Key>('name', { firstDescending: true })
    )
    let prevented = 0
    const key = (k: string) =>
      ({ key: k, preventDefault: () => (prevented += 1) }) as unknown as KeyboardEvent
    act(() => result.current.sortableProps('count').onKeyDown(key('Enter')))
    expect(result.current.sortKey).toBe('count')
    act(() => result.current.sortableProps('count').onKeyDown(key(' ')))
    expect(result.current.sortDesc).toBe(false)
    act(() => result.current.sortableProps('count').onKeyDown(key('a')))
    expect(result.current.sortDesc).toBe(false)
    expect(prevented).toBe(2)
    expect(result.current.sortableProps('count').tabIndex).toBe(0)
  })
})
