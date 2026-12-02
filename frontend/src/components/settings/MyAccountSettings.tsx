import { useState } from 'react'
import toast from 'react-hot-toast'
import { useCurrentUser, useUpdateMe } from '../../api/auth'
import { apiErrorMessage } from '../../api/client'
import { COACH_PROMISE, toneWording } from './coachTones'

/**
 * What is one's own to change: the name one goes by, and how direct the
 * assistant is when a purchase is being weighed.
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

  async function save(change: { display_name?: string; coach_tone?: string }) {
    try {
      await update.mutateAsync(change)
      // Picking a tone must not throw away a name still being typed.
      if (change.display_name !== undefined) setNameDraft(null)
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  if (!me) return null
  const tone = toneWording(me.coach_tone)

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

      <div className="settings-row">
        <div>
          <label className="settings-row__label" htmlFor="my-coach-tone">
            When you are weighing a purchase
          </label>
          <div className="settings-row__desc">
            {tone.desc} {COACH_PROMISE}
          </div>
        </div>
        <select
          id="my-coach-tone"
          className="settings-select"
          value={me.coach_tone}
          disabled={update.isPending}
          onChange={(e) => void save({ coach_tone: e.target.value })}
        >
          {me.coach_tones.map((t) => (
            <option key={t} value={t}>
              {toneWording(t).label}
            </option>
          ))}
        </select>
      </div>
    </>
  )
}
