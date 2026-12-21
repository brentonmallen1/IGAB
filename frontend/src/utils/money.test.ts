import { describe, expect, it } from 'vitest'
import {
  PRIVACY_MASK,
  formatMoneyWithOptions,
  formatMoneyTick,
  moneyOrDash,
  NO_FIGURE,
  parseAmountInput,
  signedMoney,
  sumToCents,
  sumAmounts,
  toCents,
} from './money'

describe('parseAmountInput', () => {
  it('parses plain decimal amounts', () => {
    expect(parseAmountInput('12.34')).toBe(12.34)
    expect(parseAmountInput('0.01')).toBe(0.01)
    expect(parseAmountInput('100')).toBe(100)
    expect(parseAmountInput('0')).toBe(0)
  })

  it('parses partial decimals as typed', () => {
    expect(parseAmountInput('12.')).toBe(12)
    expect(parseAmountInput('.5')).toBe(0.5)
    expect(parseAmountInput('12.3')).toBe(12.3)
  })

  it('treats a single comma with 1-2 trailing digits as a decimal comma', () => {
    expect(parseAmountInput('12,34')).toBe(12.34)
    expect(parseAmountInput('12,3')).toBe(12.3)
    expect(parseAmountInput('0,99')).toBe(0.99)
  })

  it('treats commas as grouping when a dot is present or 3 digits follow', () => {
    expect(parseAmountInput('1,234.56')).toBe(1234.56)
    expect(parseAmountInput('1,234')).toBe(1234)
    expect(parseAmountInput('1,234,567')).toBe(1234567)
    expect(parseAmountInput('12,345,678.90')).toBe(12345678.9)
  })

  it('ignores currency symbols and whitespace', () => {
    expect(parseAmountInput('$12.34')).toBe(12.34)
    expect(parseAmountInput(' 12.34 ')).toBe(12.34)
    expect(parseAmountInput('€1,234.56')).toBe(1234.56)
    expect(parseAmountInput('kr 100')).toBe(100)
  })

  it('returns NaN for empty or unparseable input', () => {
    expect(parseAmountInput('')).toBeNaN()
    expect(parseAmountInput('   ')).toBeNaN()
    expect(parseAmountInput('.')).toBeNaN()
    expect(parseAmountInput('abc')).toBeNaN()
    expect(parseAmountInput('1.2.3')).toBeNaN()
  })

  it('rejects negative input — sign is carried by the outflow/inflow field, not the value', () => {
    expect(parseAmountInput('-12.34')).toBeNaN()
    expect(parseAmountInput('12-34')).toBeNaN()
  })

  it('round-trips to exact cents through toCents', () => {
    expect(toCents(parseAmountInput('12.34'))).toBe(1234)
    expect(toCents(parseAmountInput('12,34'))).toBe(1234)
    expect(toCents(parseAmountInput('1,234.56'))).toBe(123456)
    expect(toCents(parseAmountInput('0.1'))).toBe(10)
    expect(toCents(parseAmountInput('999.99'))).toBe(99999)
  })

  it('handles float-hostile values exactly in cents', () => {
    // 1.005 is stored as 1.00499… in IEEE 754, so a third decimal rounds down;
    // real inputs are 2-decimal, this documents the sub-cent edge deterministically
    expect(toCents(parseAmountInput('1.005'))).toBe(100)
    expect(toCents(parseAmountInput('10.999'))).toBe(1100)
    // The classic 999.99 - 999.89 case stays exact when done in cents
    expect(toCents(parseAmountInput('999.99')) - toCents(parseAmountInput('999.89'))).toBe(10)
  })
})

describe('editor amount semantics', () => {
  // Mirrors TransactionEditor.handleSubmit: NaN coalesces to 0, outflow wins
  function editorAmount(outflow: string, inflow: string): number {
    const outflowVal = parseAmountInput(outflow) || 0
    const inflowVal = parseAmountInput(inflow) || 0
    return outflowVal > 0 ? -outflowVal : inflowVal
  }

  it('outflow produces a negative amount', () => {
    expect(editorAmount('12.34', '')).toBe(-12.34)
  })

  it('inflow produces a positive amount', () => {
    expect(editorAmount('', '45.00')).toBe(45)
  })

  it('empty fields produce zero, not NaN', () => {
    expect(editorAmount('', '')).toBe(0)
  })

  it('unparseable input degrades to zero, never NaN into the ledger', () => {
    expect(editorAmount('abc', '')).toBe(0)
    expect(editorAmount('1.2.3', '')).toBe(0)
  })

  it('split totals still validate in integer cents', () => {
    const totalCents = Math.abs(toCents(parseAmountInput('10.00') || 0))
    expect(sumToCents(['3.33', '3.33', '3.34'])).toBe(totalCents)
    expect(sumToCents(['3.33', '3.33', '3.33'])).not.toBe(totalCents)
  })
})

describe('moneyOrDash', () => {
  const fmt = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

  it('shows a dash for a figure that does not exist, null or undefined', () => {
    // An income category's balance (null) and a pending row's running balance
    // (undefined) are gaps; `?? 0` would print them as $0.00.
    expect(moneyOrDash(null, fmt)).toBe(NO_FIGURE)
    expect(moneyOrDash(undefined, fmt)).toBe(NO_FIGURE)
    expect(NO_FIGURE).toBe('—')
  })

  it('formats a zero as money, because zero is a figure', () => {
    expect(moneyOrDash(0, fmt)).toBe('$0.00')
  })

  it('formats negatives and positives through the formatter it is given', () => {
    expect(moneyOrDash(-12.5, fmt)).toBe('-$12.50')
    expect(moneyOrDash(1200, fmt)).toBe('$1,200.00')
    // Privacy mode passes a masking formatter; the dash reveals no amount.
    expect(moneyOrDash(1200, () => '$••••')).toBe('$••••')
  })
})

describe('signedMoney', () => {
  const fmt = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

  it('always carries a sign on a figure that moved', () => {
    expect(signedMoney(5, fmt)).toBe('+$5.00')
    expect(signedMoney(-1200, fmt)).toBe('−$1,200.00')
  })

  it('gives zero no sign — the money explorer printed it as a loss', () => {
    // moveAnswer.ts kept its own copy that read `value > 0 ? '+' : '−'`, so a
    // move that saved nothing said "−$0.00".
    expect(signedMoney(0, fmt)).toBe('$0.00')
  })

  it('gives a masked figure no sign — privacy mode hides which way money moved', () => {
    // It printed "−$••••" and "+$••••": the digits hidden, the direction not.
    const masked = () => `$${PRIVACY_MASK}`
    expect(signedMoney(-1200, masked)).toBe('$••••')
    expect(signedMoney(5, masked)).toBe('$••••')
  })
})

describe('formatMoneyTick', () => {
  it('drops the cents from a whole tick', () => {
    expect(formatMoneyTick(250000, 'USD', 'comma_dot')).toBe('$250,000')
    expect(formatMoneyTick(-1500, 'USD', 'comma_dot')).toBe('-$1,500')
    expect(formatMoneyTick(0, 'USD', 'comma_dot')).toBe('$0')
  })

  it('in every number format', () => {
    expect(formatMoneyTick(250000, 'EUR', 'dot_comma')).toBe('€250.000')
    expect(formatMoneyTick(250000, 'EUR', 'space_comma')).toBe('€250 000')
  })

  it('keeps cents a tick really has, so a small scale does not read $1, $1, $2', () => {
    expect(formatMoneyTick(1.25, 'USD', 'comma_dot')).toBe('$1.25')
    expect(formatMoneyTick(2.5, 'EUR', 'dot_comma')).toBe('€2,50')
  })
})

describe('sumAmounts', () => {
  it('adds in cents — the register’s float reduce said 0.09999999999990905', () => {
    // TransactionTable totalled a selection with `sum + t.amount`, and so did
    // the drill-down footer, the arrival summary, the overspent-last-month
    // pill and the income split. Nine sums, one rule.
    expect(sumAmounts([999.99, -999.89])).toBe(0.1)
    expect(sumAmounts([0.1, 0.2])).toBe(0.3)
  })

  it('keeps the sign of a mixed list', () => {
    expect(sumAmounts([-182.4, 12.99, -23.85])).toBe(-193.26)
  })

  it('is zero for nothing selected', () => {
    expect(sumAmounts([])).toBe(0)
  })

  it('reads canonical server strings too', () => {
    expect(sumAmounts(['10.10', '-0.10'])).toBe(10)
  })
})
