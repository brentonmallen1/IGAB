import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import { useSuggestRegex } from '../../../api/ai'
import { NO_PATTERN_MESSAGE } from './patternCandidates'

export const SUGGEST_FAILED_MESSAGE = 'Could not get a pattern from the AI'

/**
 * The AI button beside a match-pattern input: ask, offer what came back as
 * chips, and fill the input if it is empty.
 *
 * One implementation for the merge modal and the Payees page editor. It was
 * written out in each, and both copies shared the same hole: a bare `.then`,
 * so a request that failed or timed out rejected into nothing and the button
 * simply stopped saying "Thinking…".
 *
 * The first candidate is the one filled in because the server serves them
 * best first — the one that covers the names, claims no other payee and
 * still matches next month's posting (`rank_match_patterns`). Something the
 * person typed is never overwritten; the candidates are still offered beside
 * it.
 */
export function usePatternSuggestion(
  budgetId: string | null,
  setPattern: Dispatch<SetStateAction<string>>
) {
  const suggestRegex = useSuggestRegex(budgetId ?? '')
  const [candidates, setCandidates] = useState<string[]>([])
  const { mutateAsync } = suggestRegex

  const suggest = useCallback(
    async (names: string[]) => {
      let patterns: string[]
      try {
        patterns = await mutateAsync(names)
      } catch (err) {
        toast.error(apiErrorMessage(err, SUGGEST_FAILED_MESSAGE))
        return
      }
      setCandidates(patterns)
      if (patterns.length === 0) {
        toast.error(NO_PATTERN_MESSAGE)
        return
      }
      setPattern((current) => (current.trim() ? current : patterns[0]))
    },
    [mutateAsync, setPattern]
  )

  const reset = useCallback(() => setCandidates([]), [])

  return { candidates, suggest, reset, isPending: suggestRegex.isPending }
}
