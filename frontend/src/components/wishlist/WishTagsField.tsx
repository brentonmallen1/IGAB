import { useCreateWishTag, type WishTag } from '../../api/wishlist'
import { TagChip } from '../common/TagChip'
import { TagPicker, type TagOption } from '../common/TagPicker'

interface Props {
  budgetId: string
  tags: WishTag[]
  value: string[]
  onChange: (tagIds: string[]) => void
}

/**
 * An item's tags: its chips, each removable, and a picker over the
 * wishlist's own tags that can make a new one on the spot. Never the
 * register's tags — the two sets do not meet. Wishlist tags carry no colour.
 */
export function WishTagsField({ budgetId, tags, value, onChange }: Props) {
  const create = useCreateWishTag(budgetId)
  const options: TagOption[] = tags.map((t) => ({ id: t.id, name: t.name, color_slot: null }))
  const chosen = value
    .map((id) => tags.find((t) => t.id === id))
    .filter((t): t is WishTag => t !== undefined)
  return (
    <div className="flex flex-wrap items-center gap-xs">
      {chosen.map((t) => (
        <TagChip
          key={t.id}
          name={t.name}
          onRemove={() => onChange(value.filter((id) => id !== t.id))}
        />
      ))}
      <TagPicker
        selectedTagIds={value}
        tags={options}
        onChange={onChange}
        allowCreate
        ghost
        onCreateTag={async (name) => {
          const made = await create.mutateAsync(name)
          return { id: made.id, name: made.name, color_slot: null }
        }}
      />
    </div>
  )
}
