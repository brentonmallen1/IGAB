/** The Dispensable report's response — backend `DispensableResponse`
 *  (`api/v1/schemas/report.py`). Its own module because `index.ts` is at its
 *  file-length budget. */

/** One window's Dispensable figures — backend `domain.dispensable.Figures`. */
export interface DispensableFigures {
  /** Spent, net of refunds. */
  total: number
  /** Transactions that spent: a split is one purchase, a refund none. */
  purchases: number
  refunds: number
  average_purchase: number | null
}

export interface DispensableMonth {
  month: string
  total: number
  purchases: number
  assigned: number
  /** The tagged envelopes' Available at the month's end, added up. */
  left: number
  /** What the envelopes went negative by, money saved earlier included. */
  over: number
  /** The month is still running: the month so far. */
  partial: boolean
  /** `left` is walked: the budget page states none this far back. */
  estimated: boolean
}

export interface DispensableCategory {
  category_id: string
  name: string
  group_name: string
  total: number
  /** Null when the report has no previous window. */
  previous_total: number | null
  purchases: number
  assigned: number
  /** Null for a deleted category. */
  left: number | null
  over: number
}

export interface DispensablePayee {
  /** Null for the line of rows that name no payee. */
  payee_id: string | null
  name: string | null
  total: number
  previous_total: number | null
  purchases: number
  average_purchase: number | null
}

/** One transaction, its Dispensable split lines together. */
export interface DispensablePurchase {
  transaction_id: string
  account_id: string
  date: string
  payee_name: string | null
  memo: string | null
  category_ids: string[]
  category_names: string[]
  amount: number
}

/** What went to envelopes tagged Dispensable over whole months, and whether
 *  it stayed within what they held — backend `services/dispensable.py`.
 *  `monthly`, `categories` and `payees` each add up to `current.total`. */
export interface DispensableReport {
  /** The dates read: the months the chosen range touches. */
  start_date: string
  end_date: string
  clamped: boolean
  /** Live envelopes tagged Dispensable. Zero is the empty state. */
  tagged_category_count: number
  current: DispensableFigures
  /** Null when any of the previous window falls before the budget's first
   *  month, which is not a stretch of zero spending. */
  previous_start: string | null
  previous_end: string | null
  previous: DispensableFigures | null
  /** Per complete month; null when none is over yet. */
  average_month: number | null
  assigned: number
  /** The last month's `left`. */
  left: number
  over: number
  months_over: number
  /** Oldest first, every month of the window. */
  monthly: DispensableMonth[]
  categories: DispensableCategory[]
  payees: DispensablePayee[]
  /** Largest first. */
  purchases: DispensablePurchase[]
}
