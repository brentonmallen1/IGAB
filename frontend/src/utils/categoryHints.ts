/**
 * A category's figure in a picker — its Available, after its name.
 *
 * Every category picker shows balances through these two: the register cell,
 * the transaction editor, the split editors, bulk categorize, quick-add, the
 * AI review row and Move Money. Only quick-add on a phone showed them before,
 * so the others showed bare names while filing money into envelopes.
 *
 * Apart from `categoryPickers.ts` on purpose: that module owns which
 * categories are offered (the server's verdict, read and never re-derived),
 * and pins its exports to keep a client-side eligibility rule out. This one
 * only says how a served figure is drawn.
 */

/** A figure drawn after an option's label — an envelope's Available. */
export interface OptionHint {
  hint: string
  hintTone?: 'negative'
}

/** An option id's hint, or undefined where there is no figure to show. */
export type HintOf = (id: string) => OptionHint | undefined

/**
 * An Available as a picker hint. Undefined where the server gave no figure:
 * the month has not loaded, or the category is an Income one (served
 * `available: null`). Zero is a figure ("$0.00"), never omitted: an empty
 * envelope is worth knowing about before filing into it. Below zero is an
 * overspent envelope and reads as one.
 */
export function availableHint(
  available: number | null | undefined,
  formatMoney: (n: number) => string
): OptionHint | undefined {
  if (available === null || available === undefined) return undefined
  return available < 0
    ? { hint: formatMoney(available), hintTone: 'negative' }
    : { hint: formatMoney(available) }
}

/**
 * Options with each one's hint attached. The one way every category picker
 * shows balances, so the register cell, the editor, the split editors, bulk
 * categorize, quick-add, the AI review row and Move Money cannot format or
 * tone them differently. No `hintOf` leaves the options as they are.
 */
export function withHints<T extends { id: string }>(
  options: T[],
  hintOf: HintOf | undefined
): (T & Partial<OptionHint>)[] {
  if (!hintOf) return options
  return options.map((o) => {
    const h = hintOf(o.id)
    return h ? { ...o, ...h } : o
  })
}
