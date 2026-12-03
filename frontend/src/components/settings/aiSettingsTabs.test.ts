import { describe, expect, it } from 'vitest'
import { AI_SETTINGS_TABS, resolveAITab } from './aiSettingsTabs'

describe('aiSettingsTabs', () => {
  it('says what each tab is for', () => {
    for (const t of AI_SETTINGS_TABS) expect(t.blurb.length).toBeGreaterThan(20)
  })

  it('an unknown tab is the first, never a blank panel', () => {
    expect(resolveAITab('coach')).toBe('coach')
    expect(resolveAITab('prompts')).toBe('connection')
    expect(resolveAITab(null)).toBe('connection')
  })
})
