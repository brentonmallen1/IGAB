import type { NumberFormat } from '../types'

const SEPARATORS: Record<NumberFormat, [string, string]> = {
  comma_dot: [',', '.'],
  dot_comma: ['.', ','],
  space_comma: [' ', ','],
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  CAD: 'CA$',
  AUD: 'A$',
  CHF: 'CHF ',
  SEK: 'kr ',
  NOK: 'kr ',
  DKK: 'kr ',
  PLN: 'zł',
  CZK: 'Kč',
  INR: '₹',
  CNY: '¥',
  KRW: '₩',
  BRL: 'R$',
  MXN: 'MX$',
}

export function getCurrencySymbol(code: string): string {
  return CURRENCY_SYMBOLS[code] ?? `${code} `
}

function formatNumberWithSeparators(absAmount: number, numberFormat: NumberFormat): string {
  const [thousands, decimal] = SEPARATORS[numberFormat]
  const [intPart, decPart] = absAmount.toFixed(2).split('.')
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousands)
  return `${formattedInt}${decimal}${decPart}`
}

/** Format a number as currency string with configurable format */
export function formatMoneyWithOptions(
  amount: number,
  currencyCode: string,
  numberFormat: NumberFormat
): string {
  const sign = amount < 0 ? '-' : ''
  const symbol = getCurrencySymbol(currencyCode)
  const formatted = formatNumberWithSeparators(Math.abs(amount), numberFormat)
  return `${sign}${symbol}${formatted}`
}

/**
 * A chart axis tick: whole currency units when the tick is whole, cents only
 * when it has them. Axes drew "$250,000.00" on every gridline — a column of
 * zeros in the widest part of the chart. A tick that genuinely falls between
 * cents ($1.25 on a small scale) keeps them rather than reading as a
 * duplicate "$1".
 */
export function formatMoneyTick(
  amount: number,
  currencyCode: string,
  numberFormat: NumberFormat
): string {
  const full = formatMoneyWithOptions(amount, currencyCode, numberFormat)
  return Number.isInteger(amount) ? full.slice(0, -3) : full
}

/** Format amount without currency symbol, with configurable format */
export function formatAmountWithOptions(amount: number, numberFormat: NumberFormat): string {
  const sign = amount < 0 ? '-' : ''
  const formatted = formatNumberWithSeparators(Math.abs(amount), numberFormat)
  return `${sign}${formatted}`
}

/** Format a number as currency string (e.g. 1234.56 → "$1,234.56") - legacy API */
export function formatMoney(amount: number, currencyCode = 'USD', locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currencyCode,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

/** Format amount without currency symbol - legacy API */
export function formatAmount(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

/**
 * Parse a formatted money string back to a number.
 * Returns NaN for unparseable input — callers must guard with isNaN rather
 * than silently writing $0 into the ledger.
 */
export function parseMoney(value: string): number {
  const cleaned = value.replace(/[^0-9.-]/g, '')
  if (cleaned === '') return NaN
  return parseFloat(cleaned)
}

/**
 * Resolve a typed number's comma into either grouping or a decimal point.
 *
 * The one implementation of the separator conventions. It was written twice —
 * here and in the expression tokenizer's literal parser — and the copies
 * returned different things (a float, and integer cents), so "1,250" was
 * $1,250 through one and $1.00 through the other. A split leg and the same
 * leg with "+0" appended disagreed by a factor of 1250.
 *
 * - "1,234" / "1,234.56" → grouping, commas dropped
 * - "12,34" → decimal comma (1–2 trailing digits)
 */
export function normalizeSeparators(trimmed: string): string {
  const commas = (trimmed.match(/,/g) ?? []).length
  if (commas === 0) return trimmed
  if (trimmed.includes('.')) return trimmed.replace(/,/g, '')
  if (commas === 1 && /,\d{1,2}$/.test(trimmed)) return trimmed.replace(',', '.')
  return trimmed.replace(/,/g, '')
}

/**
 * Parse a user-typed amount from a free-text/decimal-keyboard input into a
 * non-negative number. Handles both separator conventions:
 * - "12,34" (decimal comma, 1–2 digits after) → 12.34
 * - "1,234" / "1,234.56" (comma grouping) → 1234 / 1234.56
 * Currency symbols and spaces are ignored. Returns NaN for unparseable input
 * and for negative input — outflow/inflow fields carry sign structurally.
 */
export function parseAmountInput(value: string): number {
  const trimmed = value.trim()
  if (trimmed === '') return NaN
  if (trimmed.includes('-')) return NaN
  const cleaned = normalizeSeparators(trimmed).replace(/[^0-9.]/g, '')
  if (cleaned === '' || cleaned === '.' || (cleaned.match(/\./g) ?? []).length > 1) return NaN
  return parseFloat(cleaned)
}

/**
 * Parse a decimal string the SERVER sent — never a user keystroke.
 *
 * API amounts are canonical: plain `-1234.56`, already rounded, no grouping
 * separators and no locale. `parseFloat` is correct for those and wrong for
 * anything a person typed, where `parseFloat("1.234,56")` is `1.234` and
 * `parseFloat("1,234.56")` is `1`. Use `parseAmountInput` for typed values.
 *
 * This exists so the two cases are told apart at the call site rather than
 * looking identical — the lint rule that bans bare `parseFloat` points here.
 */
export function parseApiDecimal(value: string | number): number {
  return typeof value === 'number' ? value : parseFloat(value)
}

// ── Cents-integer arithmetic ──────────────────────────────────────────────────
// All client-side money math goes through integer cents: IEEE 754 makes
// 999.99 - 999.89 !== 0.10, so float compares on sums are never safe.
// The backend (Decimal end-to-end) stays authoritative; these helpers only
// keep client-side validation in agreement with it.

/** Convert a decimal amount (or amount string) to integer cents. NaN-safe. */
export function toCents(amount: number | string): number {
  const n = typeof amount === 'string' ? parseFloat(amount) : amount
  if (isNaN(n)) return NaN
  return Math.round(n * 100)
}

/** Convert integer cents back to a decimal amount. */
export function fromCents(cents: number): number {
  return cents / 100
}

/** Sum a list of amount strings (form inputs) exactly, in cents. */
export function sumToCents(amounts: Array<number | string>): number {
  return amounts.reduce<number>((sum, a) => {
    const c = toCents(a)
    return sum + (isNaN(c) ? 0 : c)
  }, 0)
}

/** The total of some served amounts, summed in cents: a float reduce made
 *  999.99 + -999.89 come to 0.09999999999990905, which no total should say.
 *  The one way client code adds amounts for display — a selection, a list's
 *  footer, a report's column. */
export function sumAmounts(amounts: Array<number | string>): number {
  return fromCents(sumToCents(amounts))
}

export function isNegative(amount: number): boolean {
  return amount < 0
}

export function isPositive(amount: number): boolean {
  return amount > 0
}

/** Returns CSS class based on sign */
export function amountClass(amount: number): string {
  if (amount < 0) return 'amount-negative'
  if (amount > 0) return 'amount-positive'
  return 'amount-zero'
}

/** Privacy-mode mask: sign and digits hidden, so overspending can't be inferred.
 *
 * Lives here rather than in `useFormatters` because pure modules need it too —
 * the Plan vs Reality matrix and the Seasonality heatmap render their own cell
 * labels, and both printed real amounts straight through privacy mode.
 */
export const PRIVACY_MASK = '••••'

/** "+$1,200" / "−$1,200": a figure that can go either way, its sign spelled
 *  out. Zero has no sign — it is "$0.00", never "−$0.00". One spelling: the
 *  Guide's money explorer kept a copy that printed zero as a loss, and the
 *  savings-modes example guarded around it. */
export function signedMoney(amount: number, formatMoney: (n: number) => string): string {
  if (amount === 0) return formatMoney(0)
  return `${amount > 0 ? '+' : '−'}${formatMoney(Math.abs(amount))}`
}

/** What a money cell shows when there is no figure. */
export const NO_FIGURE = '—'

/**
 * A money figure that may not exist — an income category's balance, a
 * baseline with no days to average, a pending row's running balance. Null
 * and undefined are a gap, never $0.00: a zero would say the money was
 * counted and came to nothing. One spelling, because the pattern was written
 * inline at fourteen call sites, two of which promised they could not disagree.
 */
export function moneyOrDash(
  amount: number | null | undefined,
  format: (amount: number) => string
): string {
  return amount === null || amount === undefined ? NO_FIGURE : format(amount)
}
