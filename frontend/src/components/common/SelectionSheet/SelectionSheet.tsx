import { useMemo, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { SearchInput } from '../../ui'
import { BottomSheet } from '../BottomSheet/BottomSheet'
import { OptionHint, type ComboboxOption } from '../Combobox/Combobox'
import './SelectionSheet.css'

/** A Combobox option; its `hint` and `hintTone` (a distance, an envelope's
 *  Available) are drawn right-aligned here too. */
export type SelectionSheetOption = ComboboxOption

export interface SelectionSheetSection {
  label: string
  options: SelectionSheetOption[]
}

interface Props {
  open: boolean
  onClose: () => void
  title: string
  options: SelectionSheetOption[]
  /** The current pick; null is the None row. Undefined is a question not
   *  answered yet — nothing is marked, not even None, which would otherwise
   *  read as already chosen. */
  value: string | null | undefined
  onChange: (id: string | null) => void
  onCreateNew?: (query: string) => Promise<ComboboxOption | void> | void
  /** Pinned group(s) rendered above the full list (e.g. "Nearby" / "Recent" payees) */
  topSection?: SelectionSheetSection | SelectionSheetSection[]
  placeholder?: string
  /** Adds an explicit "None" row that selects null (e.g. "No category") */
  allowNone?: boolean
  noneLabel?: string
}

/**
 * Mobile replacement for the Combobox dropdown: a full-height sheet with a
 * sticky search field and large grouped rows. The keyboard never occludes the
 * input because it anchors to the top.
 */
export function SelectionSheet({
  open,
  onClose,
  title,
  options,
  value,
  onChange,
  onCreateNew,
  topSection,
  placeholder = 'Search…',
  allowNone = false,
  noneLabel = 'None',
}: Props) {
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  // The sheet stays mounted while closed, so the search is cleared on every
  // close, picked or not; a search left behind reopened as a filtered list.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open) setQuery('')
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter((o) => o.label.toLowerCase().includes(q))
  }, [options, query])

  const grouped = useMemo(() => {
    const groups = new Map<string, SelectionSheetOption[]>()
    for (const o of filtered) {
      const key = o.group ?? ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(o)
    }
    return Array.from(groups.entries())
  }, [filtered])

  const exactMatch = filtered.some((o) => o.label.toLowerCase() === query.trim().toLowerCase())
  const showCreate = !!onCreateNew && query.trim().length > 0 && !exactMatch

  function pick(id: string | null) {
    onChange(id)
    onClose()
  }

  async function handleCreate() {
    if (!onCreateNew || creating) return
    setCreating(true)
    try {
      const created = await onCreateNew(query.trim())
      if (created) pick(created.id)
      else onClose()
    } finally {
      setCreating(false)
    }
  }

  function renderOption(o: SelectionSheetOption) {
    return (
      <button
        key={o.id}
        data-raw-control="option"
        className="selection-sheet__option"
        onClick={() => pick(o.id)}
      >
        <span className="selection-sheet__option-label">{o.label}</span>
        <OptionHint option={o} />
        {o.id === value && <Check size={16} className="selection-sheet__check" />}
      </button>
    )
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={title}
      height="full"
      historyKey={`select-${title}`}
    >
      <div className="selection-sheet">
        <div className="selection-sheet__search">
          <SearchInput
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            aria-label={placeholder}
          />
        </div>

        <div className="selection-sheet__list">
          {showCreate && (
            <button
              data-raw-control="option"
              className="selection-sheet__option selection-sheet__option--create"
              onClick={handleCreate}
              disabled={creating}
            >
              <Plus size={16} />
              <span>{creating ? 'Creating…' : `Create "${query.trim()}"`}</span>
            </button>
          )}

          {allowNone && !query && (
            <button
              data-raw-control="option"
              className="selection-sheet__option"
              onClick={() => pick(null)}
            >
              <span className="selection-sheet__option-label selection-sheet__option-label--muted">
                {noneLabel}
              </span>
              {value === null && <Check size={16} className="selection-sheet__check" />}
            </button>
          )}

          {(() => {
            const sections = (
              Array.isArray(topSection) ? topSection : topSection ? [topSection] : []
            ).filter((s) => s.options.length > 0)
            const showSections = !query && sections.length > 0
            return (
              <>
                {showSections &&
                  sections.map((s) => (
                    <div key={s.label}>
                      <div className="selection-sheet__group-label">{s.label}</div>
                      {s.options.map(renderOption)}
                    </div>
                  ))}

                {grouped.map(([group, opts]) => (
                  <div key={group || '__ungrouped__'}>
                    {group ? (
                      <div className="selection-sheet__group-label">{group}</div>
                    ) : (
                      // Pinned sections need a divider before the ungrouped full
                      // list, or the repeated entries read as duplicates
                      showSections && <div className="selection-sheet__group-label">All</div>
                    )}
                    {opts.map(renderOption)}
                  </div>
                ))}
              </>
            )
          })()}

          {filtered.length === 0 && !showCreate && (
            <div className="selection-sheet__empty">No matches</div>
          )}
        </div>
      </div>
    </BottomSheet>
  )
}
