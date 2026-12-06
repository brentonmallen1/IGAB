import { useState } from 'react'
import type { MeChange } from '../../api/auth'
import type { User } from '../../types'
import { COACH_PROMISE, toneWording } from './coachTones'
import { SAMPLE_QUESTIONS, sampleAnswer, toneLine, voiceWording } from './assistantVoices'
import { Button, RadioGroup, SegmentedControl } from '../ui'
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
        <div className="voice-picker__set">
          {/* Stays usable while a pick is saving, so focus is never dropped;
              the pick itself waits (see `pick`). */}
          <RadioGroup
            label="Personality"
            value={voice}
            onValueChange={(v) => pick({ assistant_voice: v })}
            options={me.assistant_voices.map((v) => {
              const words = voiceWording(v)
              return { value: v, label: words.label, hint: words.desc }
            })}
          />
          <p className="voice-picker__note">
            {me.assistant_voice_is_own ? (
              <>
                Your own pick.{' '}
                <Button
                  variant="link"
                  disabled={saving}
                  onClick={() => pick({ assistant_voice: '' })}
                >
                  Use the household’s instead
                </Button>
              </>
            ) : (
              'The household’s, until you pick your own.'
            )}
          </p>
        </div>

        <div className="voice-picker__set">
          <span className="voice-picker__legend">How direct it is about money</span>
          <SegmentedControl
            label="How direct"
            fill
            value={tone}
            onValueChange={(t) => pick({ coach_tone: t })}
            options={me.coach_tones.map((t) => ({ value: t, label: toneWording(t).label }))}
          />
          <p className="voice-picker__note">
            {toneLine(tone)} {COACH_PROMISE}
          </p>
        </div>
      </div>

      <div className="voice-picker__preview">
        <div className="voice-picker__preview-head">
          <span className="voice-picker__preview-label">Preview</span>
          <SegmentedControl
            label="Sample question"
            size="sm"
            value={question.id}
            onValueChange={setAsked}
            options={SAMPLE_QUESTIONS.map((q) => ({ value: q.id, label: q.label }))}
          />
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
