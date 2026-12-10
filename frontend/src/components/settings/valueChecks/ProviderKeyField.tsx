import { useState } from 'react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import type { KeySource } from '../../../types'
import { Banner, Button, Field, Input, LockedValue } from '../../ui'

interface Props {
  source: KeySource
  /** Why a key cannot be stored on this budget, or null. */
  storeProblem: string | null
  /** The server's variable for its own key ("CAR_API_KEY"). */
  envVar: string
  /** Where to get a key, said when there is none. */
  getOne: string
  pending: boolean
  /** Saves a key, or removes the budget's with null. */
  save: (apiKey: string | null) => Promise<unknown>
}

/** Which key is in use, and the hint under it. */
function keyState(source: KeySource, envVar: string, getOne: string) {
  switch (source) {
    case 'budget':
      return {
        shown: 'Saved on this budget',
        hint: 'Stored encrypted and never shown again. Replace it, or remove it to use the server’s.',
      }
    case 'environment':
      return {
        shown: `The server’s key (${envVar})`,
        hint: 'A key saved here is used for this budget instead.',
      }
    case 'none':
      return { shown: 'No key', hint: getOne }
  }
}

/**
 * A service's API key on a value-checking Settings panel: which key is in
 * use (never the key itself), and Add / Replace / Remove, with why a key
 * cannot be stored here when it cannot. Shared by
 * Property values and Car values; the key is a credential, so saving it is
 * never a recorded change.
 */
export function ProviderKeyField({ source, storeProblem, envVar, getOne, pending, save }: Props) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const state = keyState(source, envVar, getOne)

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
    <>
      {storeProblem && (
        <Banner tone="warning" title="A key cannot be saved on this budget">
          {storeProblem}
        </Banner>
      )}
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
    </>
  )
}
