/**
 * Options for a query whose every fetch spends something outside this app: a
 * request on the SimpleFIN bridge's daily quota, a model generation. The app
 * refetches what is on screen when the window regains focus (App.tsx); a
 * metered query fetches only when someone opens it or asks, and a failure is
 * not retried because the failed request was spent too.
 *
 * The list of hooks that must spread this is pinned in meteredQuery.test.tsx.
 * Queries that only read this app's database do not use it.
 */
export const METERED_QUERY = {
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
} as const
