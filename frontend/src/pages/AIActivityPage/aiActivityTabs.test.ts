import { describe, expect, it } from 'vitest'
import { AI_ACTIVITY_TABS, aiActivityTabPath, resolveTab } from './aiActivityTabs'

describe('resolveTab', () => {
  it('keeps a known tab', () => {
    expect(resolveTab('calls')).toBe('calls')
    expect(resolveTab('chats')).toBe('chats')
  })

  it('falls back for a tab that no longer exists', () => {
    // The trap ReportsPage hit when a tab was renamed: a stored id with no
    // panel behind it renders blank with no way back.
    expect(resolveTab('jobs')).toBe('scans')
  })

  it('falls back for nothing stored', () => {
    expect(resolveTab(null)).toBe('scans')
    expect(resolveTab(undefined)).toBe('scans')
    expect(resolveTab('')).toBe('scans')
  })
})

describe('aiActivityTabPath', () => {
  it("links a tab on the page's own path, which navDestinations owns", () => {
    // Settings' memory link hard-coded this path a second time.
    expect(aiActivityTabPath('memory')).toBe('/ai-activity?tab=memory')
    expect(aiActivityTabPath('chats')).toBe('/ai-activity?tab=chats')
  })
})

describe('the tab list', () => {
  it('names the tabs, in order', () => {
    expect(AI_ACTIVITY_TABS.map((t) => t.id)).toEqual(['scans', 'chats', 'memory', 'calls'])
  })

  it('gives every tab a sentence explaining itself', () => {
    // The second user of this app is not technical; a bare label is not enough.
    for (const tab of AI_ACTIVITY_TABS) {
      expect(tab.blurb.length).toBeGreaterThan(30)
      expect(tab.blurb.endsWith('.')).toBe(true)
    }
  })

  it('avoids implementation words in the labels', () => {
    const labels = AI_ACTIVITY_TABS.map((t) => t.label.toLowerCase())
    expect(labels).not.toContain('jobs')
    expect(labels).not.toContain('queue')
  })
})
