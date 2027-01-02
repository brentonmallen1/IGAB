import { describe, expect, it } from 'vitest'
import { CHART_COLORS, chartColor, COLOR_NEGATIVE, FLOW_COLORS } from './chartColors'

describe('chartColor', () => {
  it('assigns the themed slots in order', () => {
    CHART_COLORS.forEach((c, i) => expect(chartColor(i)).toBe(c))
  })

  it('repeats the palette rather than greying the tail', () => {
    // It used to return one flat "Other" grey past the eighth series, which
    // made Cost of Living's ninth group indistinguishable from its twelfth —
    // and, while the chart also capped its bars at eight, invisible entirely.
    expect(chartColor(CHART_COLORS.length)).toBe(CHART_COLORS[0])
    expect(chartColor(CHART_COLORS.length + 3)).toBe(CHART_COLORS[3])
  })

  it('never returns undefined, however many series a budget has', () => {
    for (let i = 0; i < 100; i++) expect(chartColor(i)).toMatch(/^var\(--chart-\d\)$/)
  })
})

describe('FLOW_COLORS', () => {
  it('keeps red for the part of spending an envelope did not have', () => {
    // Income vs Expenses and Burn Rate drew all spending red, so red meant
    // nothing on the tabs where it did mean overspent.
    const red = Object.entries(FLOW_COLORS).filter(([, c]) => c === COLOR_NEGATIVE)
    expect(red.map(([name]) => name)).toEqual(['overspent'])
  })

  it('gives the figures drawn together a colour each', () => {
    const { income, spent, saved, debtPayments, line, overspent, assigned, available } = FLOW_COLORS
    for (const chart of [
      [income, spent, saved, debtPayments, line],
      [spent, overspent, assigned, available],
    ])
      expect(new Set(chart).size).toBe(chart.length)
  })
})
