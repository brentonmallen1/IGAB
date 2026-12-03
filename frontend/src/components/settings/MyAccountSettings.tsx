import { useState } from 'react'
import toast from 'react-hot-toast'
import { useCurrentUser, useUpdateMe } from '../../api/auth'
import { apiErrorMessage } from '../../api/client'
import type { MeChange } from '../../api/auth'
import { AssistantVoicePicker } from './AssistantVoicePicker'

/**
 * What is one's own to change: the name one goes by, and how the
 * assistant talks to them — its personality, and how direct it is when a
 * purchase is being weighed.
 *
 * For everyone, not only an admin. The name is what the assistant calls a
 * person and how it tells whose envelopes are whose, so each person has to be
 * able to set their own — the Users panel can do it for them, but only an
 * admin can open that.
 */
export function MyAccountSettings() {
  const { data: me } = useCurrentUser()
  const update = useUpdateMe()
  // Null until typed in: the field shows the served name, and a local edit
  // wins until it is saved and the server catches up.
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const name = nameDraft ?? me?.display_name ?? ''

  async function save(change: MeChange) {
    try {
      await update.mutateAsync(change)
      // Picking a tone must not throw away a name still being typed.
      if (change.display_name !== undefined) setNameDraft(null)
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  if (!me) return null

  return (
    <>
      <div className="settings-row">
        <div>
          <label className="settings-row__label" htmlFor="my-display-name">
            Your name
          </label>
          <div className="settings-row__desc">
            What you are called here, and by the assistant. It treats envelopes and groups with your
            first name in the title as yours.
          </div>
        </div>
        <div className="ai-settings__inline">
          <input
            id="my-display-name"
            type="text"
            className="settings-input"
            value={name}
            maxLength={100}
            placeholder={me.email}
            autoComplete="name"
            onChange={(e) => setNameDraft(e.target.value)}
          />
          <button
            className="settings-btn settings-btn--secondary"
            onClick={() => void save({ display_name: name })}
            disabled={nameDraft === null || update.isPending}
          >
            Save
          </button>
        </div>
      </div>

      <AssistantVoicePicker
        me={me}
        saving={update.isPending}
        onSave={(change) => void save(change)}
      />
    </>
  )
}
