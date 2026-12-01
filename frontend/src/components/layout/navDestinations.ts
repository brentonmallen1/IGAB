import {
  BarChart2,
  CalendarClock,
  Compass,
  Heart,
  History,
  Landmark,
  LayoutDashboard,
  Server,
  Settings,
  Sparkles,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { SETTINGS_PAGES } from '../../pages/SettingsPage/settingsSections'

/**
 * Where the app's navigation goes: one list of destinations, and which of
 * them each surface offers.
 *
 * It was written out three times — the sidebar's NavLinks, the phone's More
 * sheet and the command palette — and a fourth was about to join them (the
 * switcher the sidebar shows once its nav has scrolled away). The copies had
 * already drifted in the usual small ways: the palette drew Budget with a
 * wallet and System with the Settings cog, while the other two drew a
 * dashboard and a server.
 *
 * What is shared is the destination: its path, its name and its icon. What
 * legitimately differs is *which* destinations a surface lists and in what
 * order, and that is said here too, as one named list per surface, rather
 * than being whatever each component happened to render:
 *
 * - `SIDEBAR_NAV` — everything, top to bottom. The scrolled switcher offers
 *   the same list in the same order, because it is the same nav.
 * - `MORE_SHEET_NAV` — the phone's overflow. Budget and Reports are absent
 *   because the bottom tab bar already holds them; Liabilities is present
 *   because a phone has no sidebar section header to reach it from.
 *
 * The palette keeps its own labels and keywords ("Import transactions",
 * "System settings"): they are phrased to be searched for, not read in a
 * column. It takes the path and the icon from here.
 */

export type NavId =
  | 'budget'
  | 'reports'
  | 'guide'
  | 'wishlist'
  | 'scheduled'
  | 'payees'
  | 'ai-activity'
  | 'activity'
  | 'import'
  | 'settings'
  | 'system'
  | 'liabilities'

export interface NavDestination {
  id: NavId
  path: string
  label: string
  icon: LucideIcon
}

const DESTINATIONS: Record<NavId, NavDestination> = {
  budget: { id: 'budget', path: '/budget', label: 'Budget', icon: LayoutDashboard },
  reports: { id: 'reports', path: '/reports', label: 'Reports', icon: BarChart2 },
  guide: { id: 'guide', path: '/guide', label: 'Guide', icon: Compass },
  wishlist: { id: 'wishlist', path: '/wishlist', label: 'Wishlist', icon: Heart },
  scheduled: { id: 'scheduled', path: '/scheduled', label: 'Scheduled', icon: CalendarClock },
  payees: { id: 'payees', path: '/payees', label: 'Payees', icon: Users },
  'ai-activity': { id: 'ai-activity', path: '/ai-activity', label: 'AI Activity', icon: Sparkles },
  activity: { id: 'activity', path: '/activity', label: 'Activity', icon: History },
  import: { id: 'import', path: '/import', label: 'Import', icon: Upload },
  // The two settings pages already have a home for their path and name.
  settings: { id: 'settings', ...SETTINGS_PAGES.settings, icon: Settings },
  system: { id: 'system', ...SETTINGS_PAGES.system, icon: Server },
  liabilities: { id: 'liabilities', path: '/liabilities', label: 'Liabilities', icon: Landmark },
}

export const SIDEBAR_NAV: readonly NavId[] = [
  'budget',
  'reports',
  'guide',
  'wishlist',
  'scheduled',
  'payees',
  'ai-activity',
  'activity',
  'import',
  'settings',
  'system',
]

export const MORE_SHEET_NAV: readonly NavId[] = [
  'payees',
  'guide',
  'wishlist',
  'scheduled',
  'liabilities',
  'ai-activity',
  'import',
  'settings',
  'system',
]

/** What a budget's preferences switch off. Today that is one destination. */
export interface NavFlags {
  /** The wishlist is a Guide preference, on unless the budget turned it off. */
  wishlist: boolean
}

export function navDestination(id: NavId): NavDestination {
  return DESTINATIONS[id]
}

/** A surface's destinations, in its order, without the ones switched off. */
export function navDestinations(ids: readonly NavId[], flags: NavFlags): NavDestination[] {
  return ids.filter((id) => id !== 'wishlist' || flags.wishlist).map((id) => DESTINATIONS[id])
}

/**
 * The destination a path is inside of, or null on a page the nav does not
 * list — an account register, the budget picker.
 *
 * A path belongs to a destination when it is that path or below it
 * (`/reports/spending` is Reports), the same reading React Router's NavLink
 * gives. Matched on whole segments, so `/settings-old` is not Settings.
 */
export function destinationForPath(
  pathname: string,
  ids: readonly NavId[] = SIDEBAR_NAV
): NavDestination | null {
  for (const id of ids) {
    const { path } = DESTINATIONS[id]
    if (pathname === path || pathname.startsWith(`${path}/`)) return DESTINATIONS[id]
  }
  return null
}

/**
 * Where the sidebar's scrolled switcher goes when its named half is pressed:
 * the page you are on, or Budget from a page the nav does not list. Budget is
 * the default because getting back to it from deep in an account register is
 * the trip the switcher exists for.
 */
export function switcherTarget(pathname: string): NavDestination {
  return destinationForPath(pathname) ?? DESTINATIONS.budget
}
