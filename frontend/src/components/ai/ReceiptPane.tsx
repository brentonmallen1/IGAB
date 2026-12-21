import { useState } from 'react'
import { ExternalLink, Maximize2, ReceiptText } from 'lucide-react'
import { useAttachmentUrl } from '../../api/attachments'
import { Lightbox } from '../attachments/Lightbox'
import './ReceiptPane.css'
import { Button, IconButton, SegmentedControl } from '../ui'

interface Props {
  /** The receipt's photos, in order — every one a view of the same receipt.
   *  More than one gets a switch to pick which is shown. */
  attachmentIds: string[]
  /** MIME of the stored attachment — PDFs render via the browser's native
   * viewer (iframe) instead of the image pipeline. A PDF is only ever a
   * scan's one view. */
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
export function ReceiptPane({ attachmentIds, ...rest }: Props) {
  const [shown, setShown] = useState(0)
  const index = Math.min(shown, attachmentIds.length - 1)
  if (attachmentIds.length < 2) return <OnePhoto attachmentId={attachmentIds[0]} {...rest} />
  return (
    <div className="receipt-pane__views">
      <SegmentedControl
        size="sm"
        label="Receipt photo"
        value={String(index)}
        onValueChange={(v) => setShown(Number(v))}
        options={attachmentIds.map((_, i) => ({
          value: String(i),
          label: `Photo ${i + 1}`,
        }))}
      />
      <OnePhoto
        key={attachmentIds[index]}
        attachmentId={attachmentIds[index]}
        {...rest}
        alt={`${rest.alt ?? 'Receipt'}, photo ${index + 1} of ${attachmentIds.length}`}
      />
    </div>
  )
}

function OnePhoto({
  attachmentId,
  contentType = null,
  alt = 'Receipt',
  compact = false,
}: Omit<Props, 'attachmentIds'> & { attachmentId: string }) {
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
