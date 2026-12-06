import { Search, X } from 'lucide-react'
import { forwardRef, type InputHTMLAttributes } from 'react'
import { cn } from './cn'
import { useField } from './fieldContext'
import { fieldAria, inputLook } from './inputLook'

export interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'size' | 'value'
> {
  value: string
  /** Shows a clear button while there is text. It is the owner's job to
   *  empty the value (and anything that follows from it). */
  onClear?: () => void
  size?: 'sm' | 'md'
  /** On the wrapper: width and placement. */
  className?: string
}

/**
 * A text field with a magnifier at the start and, while it holds text, a
 * clear button at the end: the field look, so it lines up with the buttons
 * in a toolbar. Not a Combobox — what the words do (filter a register, a
 * list of settings) is the owner's.
 *
 * `aria-label` names it when no Field does; a search box's placeholder is
 * not a name.
 */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onClear, size = 'md', className, type = 'search', ...props },
  ref
) {
  const field = useField()
  const clearable = Boolean(onClear && value)
  return (
    <div className={cn('relative flex min-w-0 items-center', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-sm size-icon text-fg-muted"
      />
      <input
        ref={ref}
        type={type}
        value={value}
        className={inputLook(
          size,
          cn(
            'pl-[calc(var(--spacing-sm)+1.15em+var(--spacing-xs))]',
            clearable && 'pr-control-sm phone:pr-tap',
            // The browser's own clear button would sit beside ours.
            '[&::-webkit-search-cancel-button]:appearance-none'
          )
        )}
        {...props}
        {...fieldAria(field, props)}
      />
      {clearable && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={onClear}
          className={cn(
            'absolute right-2xs inline-flex size-control-sm cursor-pointer items-center justify-center',
            'rounded-control text-fg-muted transition-colors duration-150 hover:bg-hover hover:text-fg',
            '[&_svg]:size-icon phone:size-tap',
            size === 'sm' && 'size-[24px]'
          )}
        >
          <X aria-hidden />
        </button>
      )}
    </div>
  )
})
