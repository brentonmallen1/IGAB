import { useState } from 'react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import { Button, Field, Input, LockedValue } from '../../ui'

export type KeySource = 'budget' | 'environment' | 'none'

interface Props {
  source: KeySource
  /** Why a key cannot be stored on this budget, or null. */
  storeProblem: string | null
  /** What each source reads as, and the hint under it. */
  states: Record<KeySource, { shown: string; hint: string }>
  pending: boolean
  /** Saves a key, or removes the budget's with null. */
  save: (apiKey: string | null) => Promise<unknown>
}

/**
 * A service's API key on a value-checking Settings panel: which key is in
 * use (never the key itself), and Add / Replace / Remove. Shared by
 * Property values and Car values; the key is a credential, so saving it is
 * never a recorded change.
 */
export function ProviderKeyField({ source, storeProblem, states, pending, save }: Props) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const state = states[source]

  async function submit(apiKey: string | null) {
    try {
      await save(apiKey)
      setEditing(false)
      setText('')
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the key'))
    }
  }

  return (
    <Field label="API key" hint={state.hint} className="settings-field">
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-sm"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) submit(text.trim())
          }}
        >
          <Input
            className="min-w-0 flex-1"
            type="password"
            autoComplete="off"
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste the key"
          />
          <Button type="submit" variant="primary" busy={pending}>
            Save
          </Button>
          <Button onClick={() => setEditing(false)}>Cancel</Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-sm">
          <LockedValue className="min-w-0 flex-1">{state.shown}</LockedValue>
          <Button disabled={!!storeProblem} onClick={() => setEditing(true)}>
            {source === 'budget' ? 'Replace' : 'Add a key'}
          </Button>
          {source === 'budget' && (
            <Button variant="danger" busy={pending} onClick={() => submit(null)}>
              Remove
            </Button>
          )}
        </div>
      )}
    </Field>
  )
}
