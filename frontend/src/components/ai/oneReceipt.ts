import { isPdfAttachment } from '../../api/attachments'

/**
 * What one receipt can be read from, said at pick time: up to the served
 * `receipt_max_views` photos, or a single PDF. The server decides it
 * (`_receipt_photos` in backend/.../api/v1/ai_jobs.py) and refuses the rest;
 * this keeps a picker from offering what it will refuse. Shared by the
 * desktop scan tab and the phone's "One receipt" choice.
 */

const isPdf = (file: File) => isPdfAttachment({ content_type: file.type })

/** Why these files cannot be one receipt, or null when they can. */
export function oneReceiptRefusal(files: readonly File[], maxViews: number): string | null {
  if (files.length > 1 && files.some(isPdf)) return 'A PDF is read on its own, not with photos'
  if (files.length > maxViews) return `One receipt is read from up to ${maxViews} photos`
  return null
}

/** How many more photos these files can take as one receipt: none for a PDF. */
export function photosLeft(files: readonly File[], maxViews: number): number {
  return files.some(isPdf) ? 0 : Math.max(0, maxViews - files.length)
}
