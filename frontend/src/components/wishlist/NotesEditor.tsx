import { Bold, Italic, Link2, List } from 'lucide-react'
import { useRef } from 'react'
import { Field, IconButton, Textarea } from '../ui'
import { applySyntax, type MarkdownSyntax } from './markdownSyntax'

const TOOLS: { kind: MarkdownSyntax; label: string; icon: React.ReactNode }[] = [
  { kind: 'bold', label: 'Bold', icon: <Bold /> },
  { kind: 'italic', label: 'Italic', icon: <Italic /> },
  { kind: 'list', label: 'List', icon: <List /> },
  { kind: 'link', label: 'Link', icon: <Link2 /> },
]

interface Props {
  value: string
  onChange: (next: string) => void
  maxLength: number
  /** The Field's label; hidden where a section heading already names it. */
  label?: string
  hideLabel?: boolean
  autoFocus?: boolean
}

/**
 * Notes, written in Markdown: a textarea with four buttons that put the
 * syntax around the selection (`markdownSyntax.ts`). Shown back through the
 * shared Markdown renderer, the one the AI chat uses.
 */
export function NotesEditor({
  value,
  onChange,
  maxLength,
  label = 'Notes',
  hideLabel = false,
  autoFocus,
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)

  const apply = (kind: MarkdownSyntax) => {
    const box = ref.current
    if (!box) return
    const out = applySyntax(value, box.selectionStart, box.selectionEnd, kind)
    onChange(out.text)
    // After React writes the new value: put the selection where it says.
    requestAnimationFrame(() => {
      box.focus()
      box.setSelectionRange(out.start, out.end)
    })
  }

  const toolbar = (
    <div role="toolbar" aria-label="Formatting" className="flex gap-2xs">
      {TOOLS.map((t) => (
        <IconButton
          key={t.kind}
          size="sm"
          variant="ghost"
          label={t.label}
          icon={t.icon}
          // Keep the selection: a button press would otherwise take focus
          // from the textarea before the click reads where it was.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => apply(t.kind)}
        />
      ))}
    </div>
  )
  const box = (
    <Textarea
      ref={ref}
      rows={5}
      value={value}
      maxLength={maxLength}
      placeholder="Markdown works"
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
    />
  )

  // The buttons ride on the label's line; where a section heading names the
  // notes instead, they head the box.
  if (!hideLabel) {
    return (
      <Field label={label} action={toolbar}>
        {box}
      </Field>
    )
  }
  return (
    <div className="flex flex-col gap-2xs">
      {toolbar}
      <Field label={label} hideLabel>
        {box}
      </Field>
    </div>
  )
}
