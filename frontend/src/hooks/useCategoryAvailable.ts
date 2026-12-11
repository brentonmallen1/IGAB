import { useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { budgetMonthQuery, useBudgetMonth } from '../api/budgets'
import { useFormatters } from './useFormatters'
import { balancesByCategory } from '../utils/categoryBalances'
import { availableHint, type HintOf, type OptionHint } from '../utils/categoryHints'
import { addMonths } from '../utils/dates'
import type { CategoryBalance } from '../types'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Each category's Available for the month the transaction is dated in — not
 * the month the budget page happens to be showing, and not today's: a receipt
 * entered on the 1st for the 30th belongs to last month's envelope.
 *
 * Every category picker reads its balances here: quick-add, the register
 * cell, the transaction editor, the split editors, bulk categorize, the AI
 * review row and Move Money. `date` is any day in the month wanted.
 *
 * Every figure here is the server's. Nothing adds the transaction to a
 * balance: the "after" of a save is read back from the refetched month, so a
 * card's envelope, a rollover or a future-dated row says whatever the server
 * decided it says.
 *
 * `budgetId` null keeps the month unfetched: the picker is closed, the
 * account is a tracking account whose rows carry no category, or there is no
 * one month to ask for.
 */
export function useCategoryAvailable(budgetId: string | null, date: string) {
  const qc = useQueryClient()
  const { formatMoney } = useFormatters()
  // A cleared date input is '' — no month to ask for, rather than "NaN-NaN-01".
  const month = ISO_DATE.test(date) ? addMonths(date, 0) : null
  const { data } = useBudgetMonth(month ? budgetId : null, month ?? '')
  const balances = useMemo(() => balancesByCategory(data), [data])

  /** The category's Available as a picker hint (`availableHint`), or
   *  undefined where there is no figure to show. */
  const hintOf: HintOf = useCallback(
    (categoryId: string): OptionHint | undefined =>
      availableHint(balances.get(categoryId)?.available, formatMoney),
    [balances, formatMoney]
  )

  /** "$240.00", or undefined — the bare figure, for a line that says
   *  "Available …" itself. */
  const hintFor = useCallback(
    (categoryId: string | null): string | undefined =>
      categoryId ? hintOf(categoryId)?.hint : undefined,
    [hintOf]
  )

  /** Ready to Assign for the month, for a picker that offers it as a source. */
  const readyToAssignHint = useMemo(
    () => availableHint(data?.to_be_assigned, formatMoney),
    [data, formatMoney]
  )

  /**
   * The category's balance as the server has it now. Called after the create
   * mutation resolves, whose onSuccess has already invalidated (and, for this
   * observed month, refetched) every budget month — so `fetchQuery` hands back
   * that refetch, or fetches if the entry was not being watched. Null when it
   * cannot say: never a stale or guessed figure.
   */
  const readServerBalance = useCallback(
    async (categoryId: string): Promise<CategoryBalance | null> => {
      if (!budgetId || !month) return null
      try {
        const fresh = await qc.fetchQuery(budgetMonthQuery(budgetId, month))
        return balancesByCategory(fresh).get(categoryId) ?? null
      } catch {
        return null
      }
    },
    [qc, budgetId, month]
  )

  return { balances, hintOf, hintFor, readyToAssignHint, readServerBalance }
}
