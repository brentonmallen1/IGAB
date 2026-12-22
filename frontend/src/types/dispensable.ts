/** The Dispensable report's response — backend `DispensableResponse`
 *  (`api/v1/schemas/report.py`). Its own module because `index.ts` is at its
 *  file-length budget. */

/** One window's Dispensable figures — backend `domain.dispensable.Figures`. */
export interface DispensableFigures {
  /** Spent, net of refunds. */
  total: number
  /** Baskets that spent: a split is one purchase, a refund none. */
  purchases: number
  average_purchase: number | null
  /** Purchases strictly under `small_purchase_limit`, and what they came to. */
  small_count: number
  small_total: number
}

export interface DispensableCategory {
  category_id: string
  name: string
  group_name: string
  total: number
  /** Null when the report has no previous window. */
  previous_total: number | null
  purchases: number
}

export interface DispensablePayee {
  payee_id: string
  name: string
  purchases: number
  total: number
}

export interface DispensableMonth {
  month: string
  total: number
  /** The month runs past the window's end: the month so far. */
  partial: boolean
}

/** What went to envelopes tagged Dispensable over a window, beside the
 *  equal-length window before it — backend `services/dispensable.py`. The
 *  changes between the two are the page's to draw. */
export interface DispensableReport {
  start_date: string
  end_date: string
  clamped: boolean
  /** Live categories tagged Dispensable. Zero is the empty state. */
  tagged_category_count: number
  small_purchase_limit: number
  current: DispensableFigures
  /** Null when any of the previous window falls before the budget's first
   *  month, which is not a stretch of zero spending. */
  previous_start: string | null
  previous_end: string | null
  previous: DispensableFigures | null
  yearly_pace: number
  categories: DispensableCategory[]
  /** Payees bought from more than once in the window, the top ten. */
  repeat_payees: DispensablePayee[]
  /** Twelve months ending with the window's last, from the budget's first. */
  monthly: DispensableMonth[]
}
