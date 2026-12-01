import { describe, expect, it } from 'vitest'
import {
  MORE_SHEET_NAV,
  SIDEBAR_NAV,
  destinationForPath,
  navDestination,
  navDestinations,
  switcherTarget,
} from './navDestinations'

const ON = { wishlist: true }
const OFF = { wishlist: false }

describe('navDestinations', () => {
  it('lists the sidebar top to bottom', () => {
    expect(navDestinations(SIDEBAR_NAV, ON).map((d) => d.label)).toEqual([
      'Budget',
      'Reports',
      'Guide',
      'Wishlist',
      'Scheduled',
      'Payees',
      'AI Activity',
      'Activity',
      'Import',
      'Settings',
      'System',
    ])
  })

  it('leaves the wishlist out of every surface when the budget switched it off', () => {
    expect(navDestinations(SIDEBAR_NAV, OFF).some((d) => d.id === 'wishlist')).toBe(false)
    expect(navDestinations(MORE_SHEET_NAV, OFF).some((d) => d.id === 'wishlist')).toBe(false)
    expect(navDestinations(SIDEBAR_NAV, OFF)).toHaveLength(SIDEBAR_NAV.length - 1)
  })

  it('gives the More sheet what the tab bar does not already hold', () => {
    const ids = navDestinations(MORE_SHEET_NAV, ON).map((d) => d.id)
    // Budget and Reports are tabs on a phone.
    expect(ids).not.toContain('budget')
    expect(ids).not.toContain('reports')
    // No sidebar section header to reach it from.
    expect(ids).toContain('liabilities')
  })

  it('names one destination the same wherever it is drawn', () => {
    const fromSidebar = navDestinations(SIDEBAR_NAV, ON).find((d) => d.id === 'system')
    const fromSheet = navDestinations(MORE_SHEET_NAV, ON).find((d) => d.id === 'system')
    expect(fromSidebar).toBe(fromSheet)
    expect(fromSidebar).toBe(navDestination('system'))
  })

  it('gives every destination its own path', () => {
    const paths = [...new Set([...SIDEBAR_NAV, ...MORE_SHEET_NAV])].map(
      (id) => navDestination(id).path
    )
    expect(new Set(paths).size).toBe(paths.length)
  })
})

describe('destinationForPath', () => {
  it('finds the page a path is', () => {
    expect(destinationForPath('/budget')?.id).toBe('budget')
    expect(destinationForPath('/ai-activity')?.id).toBe('ai-activity')
  })

  it('finds the page a path is inside of', () => {
    expect(destinationForPath('/system/ai')?.id).toBe('system')
    expect(destinationForPath('/reports/spending')?.id).toBe('reports')
  })

  it('does not confuse Activity with AI Activity, or a prefix with a page', () => {
    expect(destinationForPath('/activity')?.id).toBe('activity')
    expect(destinationForPath('/settings-old')).toBeNull()
  })

  it('is null on a page the nav does not list', () => {
    expect(destinationForPath('/accounts/a1')).toBeNull()
    expect(destinationForPath('/budgets')).toBeNull()
    expect(destinationForPath('/')).toBeNull()
  })
})

describe('switcherTarget', () => {
  it('names the page you are on', () => {
    expect(switcherTarget('/reports').id).toBe('reports')
    expect(switcherTarget('/system/ai').id).toBe('system')
  })

  it('offers Budget from a page the nav does not list', () => {
    expect(switcherTarget('/accounts/a1').id).toBe('budget')
    expect(switcherTarget('/transactions').id).toBe('budget')
  })
})
