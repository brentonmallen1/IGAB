import { useState } from 'react'
import type { MergeKeep, Transaction } from '../../../types'
import { Dialog } from '../../common/Dialog/Dialog'
import type { NamedCategory } from '../../../utils/categoryLabels'
import { MergePair } from '../MergePair/MergePair'
import { pairLabels } from '../MergePair/mergePicks'
import { useMergeResult } from '../MergePair/useMergeResult'
import { Button } from '../../ui'

interface Props {
  budgetId: string
  transactions: [Transaction, Transaction]
  payeeMap: ReadonlyMap<string, string>
  accountMap: ReadonlyMap<string, string>
  categoryLabels: ReadonlyMap<string, NamedCategory>
  /** Both rows are on one account (`mayOfferMerge`); is it on budget? The
   *  category reads by the register's rule, which needs to know. */
  accountOnBudget: boolean
  /** Merge, with the picks the preview was showing. */
  onConfirm: (keep: MergeKeep) => void
  onCancel: () => void
  isPending: boolean
  /** Why the server refused the merge itself. The preview catches most
   *  refusals before the click, but the rows can change under an open
   *  dialog, and a Merge button that does nothing is what swallowing this
   *  looked like. */
  error?: string | null
}

/**
 * Merge two selected rows.
 *
 * This used to ask one question — which row to keep — and answer none: it
 * showed the two rows and a badge, and left the reader to work out what the
 * merged transaction would say. With a split on one side the category read
 * as simply dropped, under a note about lines having to "add up". It shows
 * the result now (`MergePair`, the server's own preview) and asks about the
 * only things that are a choice: the fields the two rows disagree on.
 *
 * Which row survives is no longer asked. It is the server's decision
 * (`choose_survivor`) and it changes nothing a person can see — every value
 * either carries over or is picked here.
 */
export function MergePreviewModal({
  budgetId,
  transactions,
  payeeMap,
  accountMap,
  categoryLabels,
  accountOnBudget,
  onConfirm,
  onCancel,
  isPending,
  error,
}: Props) {
  const [first, second] = transactions
  const [keep, setKeep] = useState<MergeKeep>({})
  const result = useMergeResult(budgetId, [first.id, second.id], keep)

  return (
    <Dialog
      title="Merge transactions"
      onClose={onCancel}
      historyKey="merge-preview"
      // Two cards side by side and the result under them: a pair read across.
      width="lg"
      footer={
        <div className="dialog-actions">
          {error && <span className="dialog-form__error">{error}</span>}
          <div className="dialog-actions__end">
            <Button onClick={onCancel} disabled={isPending}>
              Cancel
            </Button>
            <Button
              busy={isPending}
              variant="primary"
              onClick={() => onConfirm(keep)}
              // Nothing to merge into until the server has said what the
              // result is, and nothing at all when it has said no.
              disabled={!result.ready}
            >
              Merge
            </Button>
          </div>
        </div>
      }
    >
      <MergePair
        rows={transactions}
        labels={pairLabels(first, second)}
        preview={result.preview}
        refusal={result.refusal}
        keep={keep}
        onKeepChange={setKeep}
        payeeMap={payeeMap}
        accountMap={accountMap}
        categoryLabels={categoryLabels}
        accountOnBudget={accountOnBudget}
      />
    </Dialog>
  )
}
