import { useWishPicture, type Wish } from '../../api/wishlist'
import { useAppStore } from '../../stores/appStore'
import { MediaSlot, type MediaSlotProps } from '../ui'

interface Props {
  wish: Pick<Wish, 'id' | 'picture_key'>
  size: MediaSlotProps['size']
  /** Empty where the item's name is beside it (a card, a row): the picture
   *  then adds nothing a screen reader needs. */
  alt?: string
  className?: string
}

/** An item's picture in its slot: fetched once per picture, signed in
 *  (`useWishPicture`), and the quiet placeholder until then or without one. */
export function WishPicture({ wish, size, alt = '', className }: Props) {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: src } = useWishPicture(budgetId, wish)
  return (
    <MediaSlot
      size={size}
      src={wish.picture_key ? (src ?? null) : null}
      alt={alt}
      className={className}
    />
  )
}
