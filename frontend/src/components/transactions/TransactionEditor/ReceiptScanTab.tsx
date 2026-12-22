import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { ImagePlus, Upload, X, Sparkles, FileText } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENT_LABEL,
  acceptAttachable,
  isAttachableFile,
} from '../../../api/attachments'
import { useSubmitReceipt } from '../../../api/aiJobs'
import { useAIStatus } from '../../../api/ai'
import { oneReceiptRefusal, photosLeft } from '../../ai/oneReceipt'
import { queuedMessage, WAITS_FOR_AN_ACCOUNT } from '../../ai/queuedMessage'
import './ReceiptScanTab.css'
import { Button, IconButton } from '../../ui'
import { apiErrorMessage } from '../../../api/client'
import { AI_SETTINGS_HREF } from '../../../pages/SettingsPage/settingsSections'

/** `files`: the photos of ONE receipt, every one a view of it. The server
 *  reads each and compares them; it is never several receipts here. */
type Stage = { kind: 'pick' } | { kind: 'preview'; files: File[] }

interface Props {
  budgetId: string
  /** Resolved account (fixed or picked in the editor); null when unpicked —
   *  the receipt then waits in AI Activity until a person chooses one. */
  accountId: string | null
  /** AI is configured. Not whether the model answers right now: the scan is
   *  queued and the worker retries, as on the phone. */
  aiEnabled: boolean
  /** Queued: the editor is done. */
  onQueued: () => void
  /** Called before navigating away (Settings). */
  onClose: () => void
}

/**
 * Scan a receipt from the desktop editor — the same hand-off as the phone's
 * Scan button. The receipt is queued and the editor closes; the row turns up
 * in the register to review (the AI badge's watch refreshes it), or, with no
 * account chosen, waits in AI Activity. It used to sit here polling the job
 * and open a review editor when it finished, which is waiting on the model
 * all the same.
 */
export function ReceiptScanTab({ budgetId, accountId, aiEnabled, onQueued, onClose }: Props) {
  const submitReceipt = useSubmitReceipt(budgetId)
  // Unknown until the status loads: take the photos, and the server says
  // if they are too many.
  const maxViews = useAIStatus().data?.receipt_max_views ?? Infinity
  const [stage, setStage] = useState<Stage>({ kind: 'pick' })
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Object URLs for the preview thumbnails
  const previewUrls = useMemo(
    () => (stage.kind === 'preview' ? stage.files.map((f) => URL.createObjectURL(f)) : []),
    [stage]
  )
  useEffect(() => {
    return () => previewUrls.forEach((url) => URL.revokeObjectURL(url))
  }, [previewUrls])

  /** More photos of the same receipt, after any already chosen. Refused
   *  whole, with the reason, when they cannot all be one receipt. */
  const addFiles = useCallback(
    (files: Iterable<File>) => {
      const accepted = acceptAttachable(files)
      if (accepted.length === 0) return
      const next = [...(stage.kind === 'preview' ? stage.files : []), ...accepted]
      const refusal = oneReceiptRefusal(next, maxViews)
      if (refusal) toast.error(refusal)
      else setStage({ kind: 'preview', files: next })
    },
    [stage, maxViews]
  )

  // Clipboard paste handler — only active while this tab is mounted
  useEffect(() => {
    if (!aiEnabled) return
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.files ?? []).filter(isAttachableFile)
      if (files.length === 0) return
      e.preventDefault()
      addFiles(files)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [aiEnabled, addFiles])

  function removeFile(index: number) {
    setStage((prev) => {
      if (prev.kind !== 'preview') return prev
      const files = prev.files.filter((_, i) => i !== index)
      return files.length ? { kind: 'preview', files } : { kind: 'pick' }
    })
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    addFiles(e.dataTransfer.files)
  }

  async function handleScan() {
    if (stage.kind !== 'preview') return
    try {
      await submitReceipt.mutateAsync({ files: stage.files, accountId })
      toast.success(queuedMessage('receipt', 1, !accountId), { duration: 6000 })
      onQueued()
    } catch (err: unknown) {
      // Nothing was queued: the photo stays in the preview to try again.
      toast.error(apiErrorMessage(err, 'Failed to queue receipt'))
    }
  }

  // AI not set up: explanatory empty state
  if (!aiEnabled) {
    return (
      <div className="receipt-scan">
        <div className="receipt-scan__empty">
          <Sparkles size={20} />
          <p>Receipt scanning requires a configured Ollama server.</p>
          <Link to={AI_SETTINGS_HREF} className="receipt-scan__link" onClick={onClose}>
            Configure AI in System settings
          </Link>
        </div>
      </div>
    )
  }

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept={ATTACHMENT_ACCEPT}
      multiple
      aria-label="Receipt photos"
      onChange={(e) => {
        addFiles(Array.from(e.target.files ?? []))
        e.target.value = ''
      }}
      style={{ display: 'none' }}
    />
  )

  // Preview state (photos chosen, ready to scan)
  if (stage.kind === 'preview') {
    const several = stage.files.length > 1
    return (
      <div className="receipt-scan">
        <div
          className={`receipt-scan__previews ${several ? 'receipt-scan__previews--several' : ''}`}
        >
          {stage.files.map((file, i) => (
            <div key={previewUrls[i]} className="receipt-scan__preview">
              {file.type === 'application/pdf' ? (
                <div className="receipt-scan__preview-pdf">
                  <FileText size={32} />
                  <span className="receipt-scan__preview-name">{file.name}</span>
                </div>
              ) : (
                <img
                  src={previewUrls[i]}
                  alt={several ? `Receipt photo ${i + 1}` : 'Receipt preview'}
                  className="receipt-scan__preview-img"
                />
              )}
              <IconButton
                label={several ? `Remove photo ${i + 1}` : 'Remove receipt'}
                icon={<X />}
                noTooltip
                className="receipt-scan__preview-remove"
                onClick={() => removeFile(i)}
              />
            </div>
          ))}
        </div>
        {photosLeft(stage.files, maxViews) > 0 && (
          <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
            <ImagePlus aria-hidden />
            Add another photo of this receipt
          </Button>
        )}
        {fileInput}
        <Button
          variant="primary"
          className="receipt-scan__submit"
          onClick={handleScan}
          busy={submitReceipt.isPending}
        >
          {!submitReceipt.isPending && <Sparkles aria-hidden />}
          Scan receipt
        </Button>
        <span className="receipt-scan__hint">
          {several && 'Every photo is read and checked against the others. '}
          {accountId
            ? "It's read in the background and turns up in your transactions to review."
            : WAITS_FOR_AN_ACCOUNT}
        </span>
      </div>
    )
  }

  // Pick state (drop zone)
  return (
    <div className="receipt-scan">
      <div
        className={`receipt-scan__drop-zone ${dragOver ? 'receipt-scan__drop-zone--active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
      >
        <Upload size={20} aria-hidden />
        {/* The zone takes a click and a drop; the button is how a keyboard
            gets to the picker — a clickable div is not in the Tab order. */}
        <Button
          size="sm"
          onClick={(e) => {
            e.stopPropagation()
            fileInputRef.current?.click()
          }}
        >
          Choose a receipt
        </Button>
        <span>{dragOver ? 'Drop receipt to scan' : 'or drag or paste one here'}</span>
        <span className="receipt-scan__hint">
          Image or PDF, max {MAX_ATTACHMENT_LABEL}. Several photos of a long receipt are read as
          one.
        </span>
        {fileInput}
      </div>
    </div>
  )
}
