import { useCallback, useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import { useFinishReconciliation } from '../../api/reconciliation'
import { useUIStore } from '../../stores/uiStore'
import { fromCents, toCents } from '../../utils/money'
import { useUndoToast } from '../../utils/toastUndo'

/** Why neither a finish nor an adjustment is on offer while a possible
 *  duplicate is waiting: the server refuses both, and this is its reason. */
export const HELD_FOR_REVIEW =
  'Settle the possible duplicates first — until then this balance counts them twice'

/**
 * Finishing a reconciliation: the request, what a refusal says, ending the
 * session, and the toast that can take it back.
 *
 * One implementation for the two places that finish. The status bar finishes
 * once a difference has been worked off; the opening question finishes
 * directly when the answer is "yes, it matches" — there is no difference to
 * work off, and sending the person to a bar whose only button says "Finish
 * reconciling" asked them to confirm what they had just said.
 *
 * The toast carries Undo because the direct path removed the second look.
 * `latest` is right here: finishing is one change-log batch and it is the
 * newest thing in the log at the moment the toast is shown (see useUndoToast
 * for why that is checked again on click).
 */
export function useFinishReconcile(budgetId: string | null, accountId: string) {
  const finish = useFinishReconciliation(budgetId, accountId)
  const { cancelReconciliation } = useUIStore()
  const notify = useUndoToast(accountId)
  const [error, setError] = useState<string | null>(null)
  const { mutateAsync } = finish

  const run = useCallback(
    async (statementBalance: number, adjustmentTransactionId: string | null) => {
      setError(null)
      try {
        await mutateAsync({
          // Through cents: the API's Money type rejects a float's twelfth
          // decimal place, and a balance that arrived as a string or a sum
          // may carry one.
          statement_balance: fromCents(toCents(statementBalance)),
          adjustment_transaction_id: adjustmentTransactionId,
        })
      } catch (err) {
        // A sync can queue a pair between the last status read and the
        // click; the server's 409 says so in its own words.
        setError(apiErrorMessage(err, 'Could not finish reconciling'))
        return
      }
      cancelReconciliation()
      notify('Reconciled', 'latest')
    },
    [mutateAsync, cancelReconciliation, notify]
  )

  return { finish: run, isPending: finish.isPending, error, setError }
}
