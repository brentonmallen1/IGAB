import { Info } from 'lucide-react'
import type { AIJobResult } from '../../api/aiJobs'
import { useFormatters } from '../../hooks/useFormatters'
import { readNotes, viewNotes } from './draftNotes'
import './ReadNotes.css'

/** What differed from the default in how this read was made — a retry, the
 *  thinking fallback, a Thinking setting that isn't Auto, several photos
 *  compared — as quiet pills. Renders nothing for an ordinary read, so the
 *  usual case stays clean. */
export function ReadNotes({ result }: { result: AIJobResult | null | undefined }) {
  const { formatMoney } = useFormatters()
  const notes = [
    ...viewNotes(result?.read, result?.crosscheck, formatMoney),
    ...readNotes(result?.read),
  ]
  if (notes.length === 0) return null
  return (
    <ul className="read-notes" aria-label="How this was read">
      {notes.map((note) => (
        <li key={note} className="read-notes__pill">
          <Info size={11} aria-hidden="true" />
          {note}
        </li>
      ))}
    </ul>
  )
}
