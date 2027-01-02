import { useEffect } from 'react'
import { useAppStore } from '../stores/appStore'
import { useReportStore } from '../stores/reportStore'

/** Follow the calendar when the app comes back into view: each store decides
 *  whether to move (`followToday`), this only says when to ask. */
export function useFollowTodayOnResume() {
  const followMonth = useAppStore((s) => s.followToday)
  const followPeriod = useReportStore((s) => s.followToday)
  useEffect(() => {
    const followToday = () => {
      followMonth()
      followPeriod()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') followToday()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', followToday)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', followToday)
    }
  }, [followMonth, followPeriod])
}
