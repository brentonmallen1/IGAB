import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../stores/appStore'
import { useReportStore } from '../stores/reportStore'
import { useFollowTodayOnResume } from './useFollowTodayOnResume'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 30, 23))
})
afterEach(() => vi.useRealTimers())

it('moves the budget month and the report period when the app comes back', () => {
  useAppStore.getState().setSelectedMonth('2026-09-01')
  useReportStore
    .getState()
    .setFilters({ startDate: '2026-01-01', endDate: '2026-09-30', datePreset: 'year-to-date' })
  renderHook(() => useFollowTodayOnResume())
  vi.setSystemTime(new Date(2026, 9, 1, 8))
  window.dispatchEvent(new Event('focus'))
  expect(useAppStore.getState().selectedMonth).toBe('2026-10-01')
  expect(useReportStore.getState().filters.endDate).toBe('2026-10-01')
})
