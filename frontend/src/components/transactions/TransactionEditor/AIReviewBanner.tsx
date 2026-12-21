import { RefreshCw, Split } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { type AIJob, useReprocessAIJob } from '../../../api/aiJobs'
import { useFormatters } from '../../../hooks/useFormatters'
import { categoryOverruledNote, draftCheckNotes, unresolvedCategoryNote } from '../../ai/draftNotes'
import { CardEndingNotice } from '../../ai/CardEndingNotice'
import { ReadNotes } from '../../ai/ReadNotes'
import { AddReceiptPhoto } from '../../ai/AddReceiptPhoto'
import { jobFailure } from './scanFailure'
import { FailureDetails } from '../../ai/FailureDetails'
import { Banner, Button } from '../../ui'
import { transactionHref } from '../../../utils/transactionHref'

interface Props {
  job: AIJob
  budgetId: string
  /** How many lines the AI suggests splitting the row into, when the offer
   *  stands (two or more lines, and the row is not split already); null
   *  hides it. */
  splitOffer: number | null
  onApplySplit: () => void
  /** Leaving for another row: the editor closes itself. */
  onNavigate: () => void
}

/** The review banner over an AI-drafted row: where it came from and how
 *  sure the model was, or — when the job failed — the specific reason and a
 *  retry. Its own component so the editor holds the form, not every banner
 *  the form can carry. */
export function AIReviewBanner({ job, budgetId, splitOffer, onApplySplit, onNavigate }: Props) {
  const reprocess = useReprocessAIJob(budgetId)
  const navigate = useNavigate()
  const formatters = useFormatters()
  const overruled = categoryOverruledNote(job.result?.draft)
  // As of the scan, so only while the row still waits for review: once it
  // is approved the question has been answered.
  const twin = job.needs_review ? job.result?.already_entered : undefined
  const checkNotes = draftCheckNotes(job.result?.draft, formatters)
  const failure = job.status === 'error' ? jobFailure(job) : null
  const isError = job.status === 'error'
  // A failed read is wrong; a read that failed a check, or that looks
  // already entered, asks for a look; otherwise it is the AI's own draft,
  // in the accent (its icon is the sparkle).
  const tone = isError ? 'negative' : checkNotes.length > 0 || twin ? 'warning' : 'accent'
  const unresolved = unresolvedCategoryNote(job.result?.draft)
  const rescan = isError || (job.kind === 'receipt' && job.needs_review)
  return (
    <Banner
      tone={tone}
      title={
        // The specific reason, not just "it failed": the headline, then what
        // to do, then — only when asked — the evidence. A model without
        // vision and an unreadable photo produce the same stub, and only one
        // of them is fixable in System → AI.
        isError ? undefined : (
          <>
            AI extracted from {job.kind === 'receipt' ? 'receipt' : 'text'}
            {job.result?.draft
              ? ` · ${Math.round((job.result.draft.confidence ?? 0) * 100)}% confidence`
              : ''}
          </>
        )
      }
      actions={
        (rescan || splitOffer !== null) && (
          <>
            {/* A failed read is tried again; a finished receipt can be
                scanned again too — after turning its photo upright in the
                viewer, say, which is the copy the scan reads. */}
            {rescan && (
              <Button
                size="sm"
                busy={reprocess.isPending}
                onClick={() => reprocess.mutate(job.id)}
                title={
                  isError
                    ? undefined
                    : 'Reads the attached photo again. Turn it upright in the photo viewer first if it’s sideways.'
                }
              >
                <RefreshCw aria-hidden />
                {isError ? 'Try again' : 'Scan again'}
              </Button>
            )}
            {/* Another photo of the same receipt, read with the ones it
                has — offered wherever Scan again is. */}
            {rescan && <AddReceiptPhoto job={job} budgetId={budgetId} />}
            {splitOffer !== null && (
              <Button size="sm" onClick={onApplySplit}>
                <Split aria-hidden />
                Apply suggested split ({splitOffer})
              </Button>
            )}
          </>
        )
      }
    >
      {isError ? (
        failure && <FailureDetails failure={failure} variant="banner" />
      ) : (
        <div className="txn-editor__ai-notes">
          <ul>
            {/* A description's words are its receipt: what the row is checked
              against, shown where the image would be. */}
            {job.kind === 'nl_parse' && job.payload.text && <li>You said: “{job.payload.text}”</li>}
            {/* A field the read failed a check on, named with what was read:
              the confidence is already capped, but a number does not say
              which field to look at. */}
            {checkNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
            {twin && (
              <li>
                This receipt looks already entered: the same amount on{' '}
                {formatters.formatDate(twin.date)}. If it’s the same one, delete this copy.{' '}
                <Button
                  variant="link"
                  onClick={() => {
                    onNavigate()
                    navigate(
                      transactionHref({ id: twin.transaction_id, account_id: twin.account_id })
                    )
                  }}
                >
                  Show the other one
                </Button>
              </li>
            )}
            {overruled && <li>{overruled}</li>}
            {unresolved && <li>{unresolved}</li>}
          </ul>
          <CardEndingNotice job={job} budgetId={budgetId} canMove={false} />
          <ReadNotes result={job.result} />
        </div>
      )}
    </Banner>
  )
}
