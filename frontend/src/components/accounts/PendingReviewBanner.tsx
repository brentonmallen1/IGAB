import { usePendingReviewCount, usePendingReviewCountForAccount } from '../../api/transactions'
import { Tooltip } from '../common/Tooltip/Tooltip'
import { Banner, Button } from '../ui'
import { REVIEW_SEARCH, reviewPhrase } from './pendingReview'

interface Props {
  budgetId: string
  accountId?: string
  onView: (search: string) => void
}

export function PendingReviewBanner({ budgetId, accountId, onView }: Props) {
  const budgetCounts = usePendingReviewCount(accountId ? null : budgetId)
  const accountCounts = usePendingReviewCountForAccount(accountId ?? null)
  const counts = accountId ? accountCounts.data : budgetCounts.data

  if (!counts || counts.total === 0) {
    return null
  }

  const tooltipLines: string[] = []
  if (counts.unapproved_only > 0) tooltipLines.push(`${counts.unapproved_only} unapproved`)
  if (counts.uncategorized_only > 0) tooltipLines.push(`${counts.uncategorized_only} need category`)
  if (counts.both > 0) tooltipLines.push(`${counts.both} unapproved + need category`)

  const tooltipContent =
    tooltipLines.length > 0 ? (
      <>
        {tooltipLines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </>
    ) : null

  return (
    <Banner
      tone="info"
      actions={
        <Button size="sm" onClick={() => onView(REVIEW_SEARCH)}>
          View
        </Button>
      }
    >
      <Tooltip content={tooltipContent}>
        <span>{reviewPhrase(counts.total)}.</span>
      </Tooltip>
    </Banner>
  )
}
