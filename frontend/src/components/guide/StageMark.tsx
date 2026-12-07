import { Check, MinusCircle } from 'lucide-react'
import type { StageId } from '../../content/roadmap'
import { useSetGuideStep } from '../../api/guide'
import { Button } from '../ui'

/**
 * "Mark done" / "Skip" on a roadmap stage, and the quiet line that replaces
 * them once pressed.
 *
 * The mark is the blunt instrument for what detection cannot see — weighing a
 * Roth against a Traditional is judgement, not arithmetic. It wins: a marked
 * stage shows the mark and never a health marker, however the numbers read.
 * Undo returns the stage to undecided. Rendered as a sibling of the stage's
 * header button, never inside it — nested buttons are not HTML.
 */
export function StageMark({
  budgetId,
  stageId,
  mark,
  showControls = true,
}: {
  budgetId: string
  stageId: StageId
  mark?: 'done' | 'skipped'
  /** Offer the buttons. A collapsed row shows only an existing mark. */
  showControls?: boolean
}) {
  const setStep = useSetGuideStep(budgetId)
  type State = 'done' | 'skipped' | null
  const save = (state: State) => setStep.mutate({ stageId, state })
  // The spinner goes on the button that was pressed; its siblings wait.
  const pressed = (state: State) => setStep.isPending && setStep.variables?.state === state
  const waiting = (state: State) => setStep.isPending && setStep.variables?.state !== state
  const error = setStep.isError && <span className="guide-stage__mark-error">Couldn’t save</span>

  if (mark) {
    return (
      <div className="guide-stage__mark">
        <span className={`guide-stage__marked guide-stage__marked--${mark}`}>
          {mark === 'done' ? (
            <Check size={12} aria-hidden />
          ) : (
            <MinusCircle size={12} aria-hidden />
          )}
          {mark === 'done' ? 'you marked this done' : 'you skipped this'}
        </span>
        <Button variant="link" size="sm" onClick={() => save(null)} busy={pressed(null)}>
          Undo
        </Button>
        {error}
      </div>
    )
  }

  if (!showControls) return null

  return (
    <div className="guide-stage__mark guide-stage__mark--quiet">
      <Button
        variant="link"
        size="sm"
        onClick={() => save('done')}
        busy={pressed('done')}
        disabled={waiting('done')}
      >
        Mark done
      </Button>
      <span aria-hidden>·</span>
      <Button
        variant="link"
        size="sm"
        onClick={() => save('skipped')}
        busy={pressed('skipped')}
        disabled={waiting('skipped')}
      >
        Skip
      </Button>
      {error}
    </div>
  )
}
