import { useFormatters } from '../../../hooks/useFormatters'
import { today } from '../../../utils/dates'
import { periodHeading } from '../overviewMetrics'

/** `periodHeading` in the page's own date format, read against today. */
export function usePeriodHeading(): (start: string, end: string) => string {
  const { formatMonthShort, formatDayMonth, formatDate } = useFormatters()
  return (start, end) =>
    periodHeading(start, end, today(), formatMonthShort, formatDayMonth, formatDate)
}
