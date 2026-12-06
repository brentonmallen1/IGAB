import { useMemo } from 'react'
import { useCategories, useCategoryGroups } from '../../api/categories'
import { groupedCategorySections } from '../../utils/categoryPickers'
import { CategoryCombobox } from '../common/CategoryCombobox/CategoryCombobox'

interface Props {
  budgetId: string
  value: string | null
  onChange: (categoryId: string | null) => void
}

/**
 * The envelope an item would come out of: any envelope the budget assigns
 * into (served `is_assignable`, the same rule the server checks on save), or
 * none. Read-only to the budget — naming one moves nothing.
 */
export function EnvelopePicker({ budgetId, value, onChange }: Props) {
  const { data: categories } = useCategories(budgetId)
  const { data: groups } = useCategoryGroups(budgetId)
  const sections = useMemo(
    () =>
      groupedCategorySections(
        (categories ?? []).filter((c) => c.is_assignable),
        groups ?? []
      ),
    [categories, groups]
  )
  return (
    <CategoryCombobox
      value={value}
      onChange={onChange}
      groups={sections}
      allowNone
      noneLabel="No envelope"
      placeholder="No envelope"
      sheetTitle="Would come out of"
    />
  )
}
