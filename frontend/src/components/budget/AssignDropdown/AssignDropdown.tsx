import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useAnchoredPosition } from '../../../hooks/useAnchoredPosition'
import { createPortal } from 'react-dom'
import { CalendarRange, Zap } from 'lucide-react'
import { Button } from '../../ui'
import { useAssignStrategyTotals } from '../../../api/assign'
import { useAppStore } from '../../../stores/appStore'
import type { AssignStrategy } from '../../../types'
import { AssignAutoTab } from './AssignAutoTab'
import { AssignManualTab } from './AssignManualTab'
import './AssignDropdown.css'

type Tab = 'auto' | 'manual'

interface ContentProps {
  budgetId: string
  month: string
  tba: number
  overspentCount: number
  onPickStrategy: (strategy: AssignStrategy) => void
  onCoverOverspent: () => void
  onClose: () => void
  /** Offered where the Months button has no room of its own (a half-width
   *  window): the multi-month view, as the menu's last row. */
  onShowMonths?: () => void
}

/**
 * The dropdown's inner content — tabs plus the active pane. Shared between
 * the desktop anchored panel and the mobile bottom sheet.
 */
export function AssignDropdownContent({
  budgetId,
  month,
  tba,
  overspentCount,
  onPickStrategy,
  onCoverOverspent,
  onClose,
  onShowMonths,
}: ContentProps) {
  const [tab, setTab] = useState<Tab>('auto')
  const rootRef = useRef<HTMLDivElement>(null)
  // The Target Amount row reads what its preview will default to.
  const coverMode = useAppStore((s) => s.targetCoverMode)
  const { data: totals, isLoading } = useAssignStrategyTotals(budgetId, month, true, coverMode)

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      onClose()
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // Don't hijack arrows while typing in the manual form
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      setTab((t) => (t === 'auto' ? 'manual' : 'auto'))
      return
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tab === 'auto') {
      e.preventDefault()
      const rows = Array.from(
        rootRef.current?.querySelectorAll<HTMLButtonElement>('[data-assign-row]:not(:disabled)') ??
          []
      )
      if (rows.length === 0) return
      const idx = rows.findIndex((r) => r === document.activeElement)
      const next =
        e.key === 'ArrowDown'
          ? rows[Math.min(idx + 1, rows.length - 1)]
          : rows[Math.max(idx - 1, 0)]
      next?.focus()
    }
  }

  return (
    <div ref={rootRef} className="assign-dropdown__content" onKeyDown={handleKeyDown}>
      <div className="assign-dropdown__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'auto'}
          className={`assign-dropdown__tab ${tab === 'auto' ? 'assign-dropdown__tab--active' : ''}`}
          onClick={() => setTab('auto')}
        >
          <Zap size={13} />
          Auto
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'manual'}
          className={`assign-dropdown__tab ${tab === 'manual' ? 'assign-dropdown__tab--active' : ''}`}
          onClick={() => setTab('manual')}
        >
          Manually
        </button>
      </div>
      {tab === 'auto' ? (
        <AssignAutoTab
          totals={totals}
          isLoading={isLoading}
          overspentCount={overspentCount}
          onPickStrategy={onPickStrategy}
          onCoverOverspent={onCoverOverspent}
        />
      ) : (
        <AssignManualTab budgetId={budgetId} month={month} tba={tba} onDone={onClose} />
      )}
      {onShowMonths && (
        <div className="assign-dropdown__footer">
          <Button variant="ghost" size="sm" onClick={onShowMonths}>
            <CalendarRange aria-hidden />
            Months side by side
          </Button>
        </div>
      )}
    </div>
  )
}

interface DropdownProps extends ContentProps {
  anchorRef: RefObject<HTMLElement | null>
}

const PANEL_WIDTH = 320
const PANEL_GAP = 6

/** Desktop: fixed-position portal panel anchored under the Assign button. */
export function AssignDropdown({ anchorRef, onClose, ...contentProps }: DropdownProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  // Measured once on mount before, so the panel detached from the Assign
  // button the moment the budget table scrolled underneath it.
  const pos = useAnchoredPosition(anchorRef, true, { width: PANEL_WIDTH, gap: PANEL_GAP }, panelRef)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const t = e.target as Node
      if (!panelRef.current?.contains(t) && !anchorRef.current?.contains(t)) {
        onClose()
      }
    }
    function handleKey(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose, anchorRef])

  if (!pos) return null

  return createPortal(
    <div
      ref={panelRef}
      className="assign-dropdown"
      style={{
        position: 'fixed',
        top: pos.top,
        bottom: pos.bottom,
        left: pos.left,
        width: pos.width,
        maxHeight: pos.maxHeight,
        overflowY: 'auto',
      }}
      role="dialog"
      aria-label="Assign money"
    >
      <AssignDropdownContent onClose={onClose} {...contentProps} />
    </div>,
    document.body
  )
}
