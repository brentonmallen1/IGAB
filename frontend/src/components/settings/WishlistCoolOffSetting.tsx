import { useState } from 'react'
import { useSetWishlistSettings, useWishlist } from '../../api/wishlist'
import { Field, Input } from '../ui'
import { parseCoolOffDays } from '../wishlist/wishForm'

interface Props {
  budgetId: string
  /** The wishlist is switched off: the default is kept, not editable. */
  disabled?: boolean
}

/**
 * Settings › Guide: how long a new item cools off unless it is given its own.
 * Whole days, 0 to the served limit; saved on leaving the field or Enter, as
 * a recorded change, so ⌘Z puts the old default back. An item already on the
 * list keeps its own cool-off. A settings row like its neighbours
 * (`settings-field`, `settings-control` in SettingsShell.css).
 */
export function WishlistCoolOffSetting({ budgetId, disabled = false }: Props) {
  const { data } = useWishlist(budgetId)
  const save = useSetWishlistSettings(budgetId)
  const stored = data?.settings.cooling_days
  const max = data?.limits.max_cooling_days
  const [text, setText] = useState(stored === undefined ? '' : String(stored))
  const [shown, setShown] = useState(stored)
  const [error, setError] = useState<string | null>(null)

  // The stored default whenever it changes underneath — it loads, a save
  // lands, or an undo puts the old one back. Adjusted while rendering, as
  // React suggests for state that follows a prop, rather than in an effect.
  if (stored !== shown) {
    setShown(stored)
    setText(stored === undefined ? '' : String(stored))
  }

  if (stored === undefined || max === undefined) return null

  const commit = () => {
    const parsed = parseCoolOffDays(text, max)
    if (parsed.error !== null) {
      setError(parsed.error)
      return
    }
    setError(null)
    if (parsed.days !== stored) save.mutate({ cooling_days: parsed.days })
  }

  return (
    <Field
      inline="desktop"
      className="settings-field"
      label="Default cool-off"
      hint={`Days a new item waits before you decide, 0 to ${max}. 0 means no wait. An item already on the list keeps its own.`}
      error={error}
    >
      <Input
        inputMode="numeric"
        className="settings-control"
        value={text}
        disabled={disabled || save.isPending}
        onChange={(e) => {
          setText(e.target.value)
          if (error) setError(null)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
    </Field>
  )
}
