import { useRef } from 'react'
import { ImagePlus } from 'lucide-react'
import toast from 'react-hot-toast'
import { type AIJob, useAddReceiptViews } from '../../api/aiJobs'
import { acceptAttachable } from '../../api/attachments'
import { apiErrorMessage } from '../../api/client'
import { Button } from '../ui'

/**
 * "Add a photo and read again": another view of the same receipt, read with
 * the ones it already has and checked against them — never a second
 * transaction. Offered while the server says the scan takes more
 * (`AIJob.views_left`, the rule `/views` accepts by), for at most that many.
 */
export function AddReceiptPhoto({ job, budgetId }: { job: AIJob; budgetId: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const addViews = useAddReceiptViews(budgetId)
  const left = job.views_left
  if (left <= 0) return null

  async function add(files: File[]) {
    const accepted = acceptAttachable(files)
    if (accepted.length === 0) return
    if (accepted.length > left) {
      toast.error(`This receipt takes ${left} more photo${left === 1 ? '' : 's'}`)
      return
    }
    try {
      await addViews.mutateAsync({ jobId: job.id, files: accepted })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Could not add the photo'))
    }
  }

  return (
    <>
      <Button
        size="sm"
        busy={addViews.isPending}
        onClick={() => inputRef.current?.click()}
        title="Add another photo of this receipt and read them together"
      >
        {!addViews.isPending && <ImagePlus aria-hidden />}
        Add a photo
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple={left > 1}
        aria-label="Another photo of this receipt"
        onChange={(e) => {
          void add(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
        style={{ display: 'none' }}
      />
    </>
  )
}
