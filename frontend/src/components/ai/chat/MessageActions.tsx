import { useEffect, useState } from 'react'
import { Check, Copy, Pencil, RotateCcw } from 'lucide-react'
import { Button } from '../../ui'

/**
 * The small row of actions under a message: copy it, and for a question put
 * it back in the box to edit, for the latest answer ask its question again.
 *
 * Icon buttons named by aria-label, with the word shown beside the icon so a
 * touch screen, where a title never appears, still says what each does.
 */
export function MessageActions({
  text,
  onEdit,
  onAskAgain,
}: {
  text: string
  /** Put this question back in the composer. */
  onEdit?: () => void
  /** Send the question this answered again, for a fresh answer. */
  onAskAgain?: () => void
}) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const t = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(t)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // No clipboard (an insecure origin, a denied permission): nothing to
      // claim, and the text is still there to select.
    }
  }

  return (
    <div className="chat-msg__actions">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => void copy()}
        aria-label={copied ? 'Copied' : 'Copy'}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
      {onEdit && (
        <Button variant="ghost" size="sm" onClick={onEdit} aria-label="Edit this question">
          <Pencil aria-hidden />
          Edit
        </Button>
      )}
      {onAskAgain && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onAskAgain}
          aria-label="Ask again for a new answer"
        >
          <RotateCcw aria-hidden />
          Ask again
        </Button>
      )}
    </div>
  )
}
