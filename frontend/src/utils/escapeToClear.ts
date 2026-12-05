/**
 * May Escape clear the current selection?
 *
 * Only when nothing else had a claim on the key. Escape already means
 * "cancel this" to an inline editor, "close this" to a menu, a picker or a
 * dialog, and each of those is nearer to what the person is doing than a
 * selection sitting behind it. One press does one thing.
 *
 * The three facts are taken at different moments, on purpose (see
 * `useEscapeToClear`):
 *
 * - `editing` and `overlayUp` are read BEFORE anyone handles the key. An
 *   editor that cancels unmounts its input, and a dialog that closes leaves
 *   the overlay stack, both before the event finishes travelling — read
 *   afterwards, each looks like nothing was ever open.
 * - `claimed` is read AFTER: a popover that acted on the key stops it or
 *   prevents its default, which is how it says so.
 */
export function mayClearOnEscape({
  editing,
  overlayUp,
  claimed,
}: {
  /** Focus was in an input, textarea, select or editable region. */
  editing: boolean
  /** A sheet, modal, drawer or lightbox was open (`overlayStack`). */
  overlayUp: boolean
  /** Something handled the key and said so (`defaultPrevented`). */
  claimed: boolean
}): boolean {
  return !editing && !overlayUp && !claimed
}
