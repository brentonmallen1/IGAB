import { useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import { useImportSummary } from '../../../api/imports'
import { Button } from '../../ui'
import { ImportReviewDialog } from './ImportReviewDialog'

/**
 * Reopen the import review on demand.
 *
 * The same dialog the gate opens after an import, reached deliberately. It is
 * worth having for a budget that never saw one: everything imported before the
 * review existed carries the tags the importer guessed and nothing has ever
 * shown them, and a budget built by hand has no tags at all — the suggestions
 * are the only reason its Essentials report is empty.
 */
export function ImportReviewButton({ budgetId }: { budgetId: string | null }) {
  const [open, setOpen] = useState(false)
  const { data } = useImportSummary(budgetId)

  if (!budgetId) return null

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <ClipboardCheck aria-hidden />
        Review tags
      </Button>
      {open && (
        <ImportReviewDialog
          budgetId={budgetId}
          summary={data?.summary ?? null}
          loansNeedingTerms={data?.liabilities_needing_terms ?? []}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
