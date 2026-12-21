import type { DispensableReport } from '../../../types'

/** A May with April before it: less spent, more small purchases. Invented
 *  figures, round enough to check by hand. */
export function dispensableReport(over: Partial<DispensableReport> = {}): DispensableReport {
  return {
    start_date: '2026-05-01',
    end_date: '2026-05-31',
    clamped: false,
    tagged_category_count: 3,
    small_purchase_limit: 20,
    current: {
      total: 240,
      purchases: 16,
      average_purchase: 15,
      small_count: 12,
      small_total: 96,
    },
    previous_start: '2026-03-31',
    previous_end: '2026-04-30',
    previous: {
      total: 300,
      purchases: 16,
      average_purchase: 18.75,
      small_count: 10,
      small_total: 80,
    },
    yearly_pace: 2825.81,
    categories: [
      {
        category_id: 'c-coffee',
        name: 'Coffee',
        group_name: 'Everyday',
        total: 140,
        previous_total: 100,
        purchases: 12,
      },
      {
        category_id: 'c-takeout',
        name: 'Takeout',
        group_name: 'Everyday',
        total: 100,
        previous_total: 200,
        purchases: 4,
      },
    ],
    repeat_payees: [
      { payee_id: 'p-cafe', name: 'Corner Cafe', purchases: 9, total: 54 },
      { payee_id: 'p-kiosk', name: 'Station Kiosk', purchases: 3, total: 21 },
    ],
    monthly: [
      { month: '2026-04-01', total: 300, partial: false },
      { month: '2026-05-01', total: 240, partial: false },
      { month: '2026-06-01', total: 0, partial: true },
    ],
    ...over,
  }
}
