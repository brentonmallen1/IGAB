import { userLabel } from '../../../utils/userLabel'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { NavBadge } from '../NavBadge'
import { WISHLIST_DOT_LABEL, navLabel, useWishlistDot, wishlistSwitchedOn } from '../wishlistDot'
import {
  UserCircle2,
  ChevronLeft,
  LogOut,
  Moon,
  Bot,
  Palette,
  Redo2,
  Undo2,
  Sun,
  Eye,
  EyeOff,
} from 'lucide-react'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { MORE_SHEET_NAV, navDestinations } from '../navDestinations'
import { PALETTES, getPaletteForTheme, isLightTheme } from '../../../stores/appStore'
import { useAIStatus } from '../../../api/ai'
import { useGuideOverview } from '../../../api/guide'
import { useCurrentUser, useLogout } from '../../../api/auth'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useUndoRedo } from '../../../hooks/useUndoRedo'
import { SegmentedControl, Select } from '../../ui'
import './MoreSheet.css'

/** Everything that doesn't earn a bottom-nav tab: secondary pages, budget switch, theme, sign out. */
export function MoreSheet() {
  const open = useUIStore((s) => s.moreSheetOpen)
  const closeMoreSheet = useUIStore((s) => s.closeMoreSheet)
  const clearCurrentBudget = useAppStore((s) => s.clearCurrentBudget)
  const theme = useAppStore((s) => s.theme)
  const setTheme = useAppStore((s) => s.setTheme)

  // Every theme is a palette family with a dark and a light look, so the
  // picker decomposes the same way: one mode toggle, one dropdown of styles.
  const palette = getPaletteForTheme(theme)
  const singleLook = palette.dark === palette.light
  const [mode, setMode] = useState<'dark' | 'light'>(() =>
    !singleLook && isLightTheme(theme) ? 'light' : 'dark'
  )
  // Theme can change elsewhere (Settings, command palette) — follow it, but
  // hold the last real preference while a single-look style is active so
  // switching away from it lands back where the user was
  useEffect(() => {
    const p = getPaletteForTheme(theme)
    if (p.dark !== p.light) setMode(isLightTheme(theme) ? 'light' : 'dark')
  }, [theme])

  function pickMode(next: 'dark' | 'light') {
    setMode(next)
    setTheme(palette[next])
  }

  function pickPalette(id: string) {
    const next = PALETTES.find((p) => p.id === id)
    if (next) setTheme(next[mode])
  }

  const privacyMode = useAppStore((s) => s.privacyMode)
  const setChatPanelOpen = useUIStore((s) => s.setChatPanelOpen)
  const { data: aiStatus } = useAIStatus()
  const togglePrivacyMode = useAppStore((s) => s.togglePrivacyMode)
  const navigate = useNavigate()
  const logout = useLogout()
  const { data: me } = useCurrentUser()
  const { undo, redo } = useUndoRedo()
  const budgetId = useAppStore((s) => s.currentBudgetId)
  // Optimistic while loading, like the sidebar: the wishlist ships on.
  const { data: guideOverview } = useGuideOverview(budgetId)
  const wishlistOn = wishlistSwitchedOn(guideOverview?.preferences.wishlist)
  const wishlistDot = useWishlistDot()

  function go(path: string) {
    closeMoreSheet()
    navigate(path)
  }

  return (
    <BottomSheet open={open} onClose={closeMoreSheet} historyKey="more" title="More">
      {/* The sheet is a menu: each row below is one of its items. */}
      <div className="more-sheet">
        {me && (
          <div className="more-sheet__whoami">
            <UserCircle2 size={16} />
            <span>{userLabel(me)}</span>
          </div>
        )}
        {/* Undo and redo left the phone header (it had nine controls in 342px);
            the sheet closes first so the toast that says what was undone is
            seen. Mutation toasts carry their own Undo button as well. */}
        <button
          className="more-sheet__item press-scale"
          data-raw-control="option"
          onClick={() => {
            closeMoreSheet()
            void undo()
          }}
        >
          <Undo2 size={18} />
          <span>Undo last change</span>
        </button>
        <button
          className="more-sheet__item press-scale"
          data-raw-control="option"
          onClick={() => {
            closeMoreSheet()
            void redo()
          }}
        >
          <Redo2 size={18} />
          <span>Redo</span>
        </button>
        {navDestinations(MORE_SHEET_NAV, { wishlist: wishlistOn }).map((dest) => (
          <button
            key={dest.id}
            className="more-sheet__item press-scale"
            data-raw-control="option"
            // Named like the sidebar's link: "Wishlist, a price you're…".
            aria-label={navLabel(
              dest.label,
              dest.id === 'wishlist' && wishlistDot ? WISHLIST_DOT_LABEL : null
            )}
            onClick={() => go(dest.path)}
          >
            <dest.icon size={18} />
            <span>{dest.label}</span>
            <NavBadge id={dest.id} />
          </button>
        ))}
        {/* Also beside search in the phone header. Closing this sheet and
            opening the assistant's in one tap is a handoff of the history
            entry — see useHistoryDismissable. */}
        {aiStatus?.enabled === true && (
          <button
            className="more-sheet__item press-scale"
            data-raw-control="option"
            onClick={() => {
              closeMoreSheet()
              setChatPanelOpen(true)
            }}
          >
            <Bot size={18} />
            <span>Ask about your budget</span>
          </button>
        )}
        <button
          className="more-sheet__item press-scale"
          data-raw-control="option"
          onClick={togglePrivacyMode}
          aria-pressed={privacyMode}
        >
          {privacyMode ? <EyeOff size={18} /> : <Eye size={18} />}
          <span>{privacyMode ? 'Show amounts' : 'Hide amounts'}</span>
        </button>
        <button
          className="more-sheet__item press-scale"
          data-raw-control="option"
          onClick={() => {
            closeMoreSheet()
            clearCurrentBudget()
            navigate('/budgets')
          }}
        >
          <ChevronLeft size={18} />
          <span>Switch budget</span>
        </button>
        <button className="more-sheet__item press-scale" data-raw-control="option" onClick={logout}>
          <LogOut size={18} />
          <span>Sign out</span>
        </button>

        <div className="more-sheet__section-label">
          <Palette size={14} />
          <span>Theme</span>
        </div>
        {/* One mode toggle + one style dropdown instead of a wall of tiles —
            the swatches preview the active theme's real colors, and a
            single-look style (both slots equal) disables the toggle. */}
        <div className="more-sheet__theme-controls">
          <SegmentedControl
            label="Light or dark mode"
            value={mode}
            onValueChange={pickMode}
            options={[
              {
                value: 'dark',
                label: (
                  <>
                    <Moon />
                    <span>Dark</span>
                  </>
                ),
                disabled: singleLook,
                title: singleLook ? `${palette.label} has a single look` : undefined,
              },
              {
                value: 'light',
                label: (
                  <>
                    <Sun />
                    <span>Light</span>
                  </>
                ),
                disabled: singleLook,
                title: singleLook ? `${palette.label} has a single look` : undefined,
              },
            ]}
          />
          <div className="more-sheet__palette" data-theme={theme}>
            <span className="more-sheet__theme-swatches" aria-hidden>
              <span className="more-sheet__theme-swatch more-sheet__theme-swatch--accent" />
              <span className="more-sheet__theme-swatch more-sheet__theme-swatch--positive" />
              <span className="more-sheet__theme-swatch more-sheet__theme-swatch--negative" />
            </span>
            <Select
              value={palette.id}
              onChange={(e) => pickPalette(e.target.value)}
              aria-label="Theme style"
            >
              {PALETTES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>
    </BottomSheet>
  )
}
