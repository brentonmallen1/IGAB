import { useRef } from 'react'
import { ImagePlus } from 'lucide-react'
import toast from 'react-hot-toast'
import { useAIStatus } from '../../api/ai'
import { type AIJob, useAddReceiptViews } from '../../api/aiJobs'
import { acceptAttachable } from '../../api/attachments'
import { apiErrorMessage } from '../../api/client'
import { Button } from '../ui'

/** Whether a scan can take another photo of its receipt: a finished image
 *  scan below the served cap. A PDF is a receipt's only view. */
function canAddReceiptPhoto(job: AIJob, maxViews: number | undefined): boolean {
  return (
    job.kind === 'receipt' &&
    (job.status === 'done' || job.status === 'error' || job.status === 'unplaced') &&
    job.payload.content_type !== 'application/pdf' &&
    (maxViews === undefined || job.attachment_ids.length < maxViews)
  )
}

/**
 * "Add a photo and read again": another view of the same receipt, read with
 * the ones it already has and checked against them — never a second
 * transaction. Renders nothing when the scan can't take one.
 */
export function AddReceiptPhoto({ job, budgetId }: { job: AIJob; budgetId: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const maxViews = useAIStatus().data?.receipt_max_views
  const addViews = useAddReceiptViews(budgetId)
  if (!canAddReceiptPhoto(job, maxViews)) return null

  async function add(files: File[]) {
    const accepted = acceptAttachable(files)
    if (accepted.length === 0) return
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
        multiple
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
