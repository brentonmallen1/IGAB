import { Zap } from 'lucide-react'
import { Badge } from '../../ui'
import { AutoAssignList } from './AutoAssignList'

interface Props {
  categoryIds: string[]
  budgetId: string
}

export function AutoAssignSection({ categoryIds, budgetId }: Props) {
  return (
    <div className="inspector-section">
      <div className="inspector-section__header">
        <Zap size={13} />
        <span className="inspector-section__title">Auto-Assign</span>
        {/* The buttons act on every selected category at once; nothing in
            the section said so. */}
        {categoryIds.length > 1 && <Badge tone="accent">{categoryIds.length} categories</Badge>}
      </div>
      <AutoAssignList budgetId={budgetId} categoryIds={categoryIds} />
    </div>
  )
}
