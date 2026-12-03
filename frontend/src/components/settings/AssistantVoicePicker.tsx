import { useState } from 'react'
import type { MeChange } from '../../api/auth'
import type { User } from '../../types'
import { COACH_PROMISE, toneWording } from './coachTones'
import { SAMPLE_QUESTIONS, sampleAnswer, toneLine, voiceWording } from './assistantVoices'
import './AssistantVoicePicker.css'

/**
 * How the assistant talks to you: its personality, and how direct it is
 * about money. Both are yours alone; the preview shows the pair together on
 * a few everyday questions, written by hand to show the register.
 */
export function AssistantVoicePicker({
  me,
  saving,
  onSave,
}: {
  me: User
  saving: boolean
  onSave: (change: MeChange) => void
}) {
  const [asked, setAsked] = useState(SAMPLE_QUESTIONS[0].id)
  const question = SAMPLE_QUESTIONS.find((q) => q.id === asked) ?? SAMPLE_QUESTIONS[0]
  const voice = me.assistant_voice
  const tone = me.coach_tone
  // A pick while one is saving waits for it rather than racing it.
  const pick = (change: MeChange) => {
    if (!saving) onSave(change)
  }

  return (
    <section className="voice-picker" aria-label="Your assistant">
      <div className="voice-picker__choices">
        <fieldset className="voice-picker__set">
          <legend className="voice-picker__legend">Personality</legend>
          <div className="voice-picker__list" role="radiogroup" aria-label="Personality">
            {me.assistant_voices.map((v) => {
              const words = voiceWording(v)
              const on = v === voice
              return (
                <label
                  key={v}
                  className={`voice-picker__voice ${on ? 'voice-picker__voice--on' : ''}`}
                >
                  {/* Native radios: one tab stop and the arrow keys, as a
                      radio group should, and they stay usable while a pick
                      is saving so focus is never dropped. */}
                  <input
                    type="radio"
                    name="assistant-voice"
                    className="voice-picker__radio"
                    value={v}
                    checked={on}
                    onChange={() => pick({ assistant_voice: v })}
                  />
                  <span className="voice-picker__dot" aria-hidden />
                  <span className="voice-picker__text">
                    <span className="voice-picker__name">{words.label}</span>
                    <span className="voice-picker__desc">{words.desc}</span>
                  </span>
                </label>
              )
            })}
          </div>
          <p className="voice-picker__note">
            {me.assistant_voice_is_own ? (
              <>
                Your own pick.{' '}
                <button
                  type="button"
                  className="guide-link-button"
                  disabled={saving}
                  onClick={() => pick({ assistant_voice: '' })}
                >
                  Use the household’s instead
                </button>
              </>
            ) : (
              'The household’s, until you pick your own.'
            )}
          </p>
        </fieldset>

        <fieldset className="voice-picker__set">
          <legend className="voice-picker__legend">How direct it is about money</legend>
          <div className="voice-picker__tones" role="radiogroup" aria-label="How direct">
            {me.coach_tones.map((t) => (
              <label
                key={t}
                className={`voice-picker__tone ${t === tone ? 'voice-picker__tone--on' : ''}`}
              >
                <input
                  type="radio"
                  name="coach-tone"
                  className="voice-picker__radio"
                  value={t}
                  checked={t === tone}
                  onChange={() => pick({ coach_tone: t })}
                />
                {toneWording(t).label}
              </label>
            ))}
          </div>
          <p className="voice-picker__note">
            {toneLine(tone)} {COACH_PROMISE}
          </p>
        </fieldset>
      </div>

      <div className="voice-picker__preview">
        <div className="voice-picker__preview-head">
          <span className="voice-picker__preview-label">Preview</span>
          <div className="voice-picker__asks" role="group" aria-label="Sample question">
            {SAMPLE_QUESTIONS.map((q) => (
              <button
                key={q.id}
                type="button"
                aria-pressed={q.id === question.id}
                className={`voice-picker__ask ${q.id === question.id ? 'voice-picker__ask--on' : ''}`}
                onClick={() => setAsked(q.id)}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
        <div className="voice-picker__chat" aria-live="polite">
          <p className="voice-picker__you">{question.question}</p>
          <p className="voice-picker__answer">{sampleAnswer(question.id, voice, tone)}</p>
          <p className="voice-picker__facts">{question.facts}</p>
        </div>
      </div>
    </section>
  )
}
