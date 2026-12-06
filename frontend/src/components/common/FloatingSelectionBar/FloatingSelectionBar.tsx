import { X } from 'lucide-react'
import { forwardRef } from 'react'
import './FloatingSelectionBar.css'
import { keepsSelection } from '../../../utils/keepsSelection'
import { Button, IconButton, type ButtonProps } from '../../ui'
import { useEscapeToClear } from '../../../hooks/useEscapeToClear'

/** An action on the bar: the shared Button's `bar` variant (the reconcile
 *  bar uses the same). A ref, for an action that anchors a menu. */
const BarButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'variant'>>(
  function BarButton(props, ref) {
    return <Button ref={ref} variant="bar" {...props} />
  }
)

function BarDivider() {
  return <div className="fsb__divider" />
}

interface Props {
  label: React.ReactNode
  sublabel?: React.ReactNode
  /** Full opacity for the sublabel. The default dimming suits a
   *  parenthetical aside ("3 hidden by search"); a figure that must stay
   *  readable — the selection total — opts out. Opacity lives on the
   *  wrapper, so a child cannot undo it from inside. */
  sublabelPlain?: boolean
  onClose: () => void
  children: React.ReactNode
}

export function FloatingSelectionBar({ label, sublabel, sublabelPlain, onClose, children }: Props) {
  // Here rather than in each page: whatever draws this bar has a selection,
  // and `onClose` is already how that selection is cleared.
  useEscapeToClear(onClose)
  return (
    <div className="fsb" {...keepsSelection}>
      <IconButton variant="bar" size="sm" label="Clear selection" icon={<X />} onClick={onClose} />
      <span className="fsb__label">{label}</span>
      {sublabel && (
        <span className={`fsb__sublabel${sublabelPlain ? ' fsb__sublabel--plain' : ''}`}>
          {sublabel}
        </span>
      )}
      <BarDivider />
      {children}
    </div>
  )
}

FloatingSelectionBar.Button = BarButton
FloatingSelectionBar.Divider = BarDivider
