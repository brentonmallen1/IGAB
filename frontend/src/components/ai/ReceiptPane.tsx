import { useState } from 'react'
import { ExternalLink, Maximize2, ReceiptText } from 'lucide-react'
import { useAttachmentUrl } from '../../api/attachments'
import { Lightbox } from '../attachments/Lightbox'
import './ReceiptPane.css'
import { Button, IconButton } from '../ui'

interface Props {
  attachmentId: string
  /** MIME of the stored attachment — PDFs render via the browser's native
   * viewer (iframe) instead of the image pipeline. */
  contentType?: string | null
  alt?: string
  /** A one-line button in place of the pane — for a phone, where a pane
   * pinned above the form left too little room to edit it. Tapping it opens
   * the same full-screen view the pane's expand button does. */
  compact?: boolean
}

/**
 * Zoomable receipt beside the review form. Images: scrollable inline view,
 * tap expands to the full Lightbox with pinch zoom. PDFs: embedded native
 * viewer with an open-in-tab affordance. `compact` swaps the pane for a
 * button that goes straight to that full view.
 */
export function ReceiptPane({
  attachmentId,
  contentType = null,
  alt = 'Receipt',
  compact = false,
}: Props) {
  const { data: url } = useAttachmentUrl(attachmentId)
  const [expanded, setExpanded] = useState(false)
  const isPdf = contentType === 'application/pdf'

  if (compact) {
    return (
      <>
        <Button
          className="receipt-pane__compact"
          disabled={!url}
          onClick={() => (isPdf ? window.open(url, '_blank') : setExpanded(true))}
        >
          <ReceiptText aria-hidden />
          {url ? 'View receipt' : 'Loading receipt…'}
          {isPdf && <ExternalLink aria-hidden />}
        </Button>
        {expanded && url && <Lightbox src={url} alt={alt} onClose={() => setExpanded(false)} />}
      </>
    )
  }

  if (!url) {
    return <div className="receipt-pane receipt-pane--loading" aria-label="Loading receipt" />
  }

  if (isPdf) {
    return (
      <div className="receipt-pane">
        <IconButton
          variant="secondary"
          size="sm"
          className="receipt-pane__expand"
          label="Open PDF in new tab"
          icon={<ExternalLink />}
          onClick={() => window.open(url, '_blank')}
        />
        <iframe className="receipt-pane__pdf" src={url} title={alt} />
      </div>
    )
  }

  return (
    <>
      <div className="receipt-pane">
        <IconButton
          variant="secondary"
          size="sm"
          className="receipt-pane__expand"
          label="Expand receipt"
          icon={<Maximize2 />}
          onClick={() => setExpanded(true)}
        />
        <div className="receipt-pane__scroll">
          <img
            src={url}
            alt={alt}
            className="receipt-pane__image"
            onClick={() => setExpanded(true)}
          />
        </div>
      </div>
      {expanded && <Lightbox src={url} alt={alt} onClose={() => setExpanded(false)} />}
    </>
  )
}
