import { ArrowUpRight, Check, Flag, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Link } from 'react-router-dom'
import type { BudgetMember } from '../../api/budgetMembers'
import { apiErrorMessage } from '../../api/client'
import {
  useAddWishPrice,
  useCheckWishPrice,
  useDeleteWish,
  useNoticeWish,
  useSetPriority,
  useUpdateWish,
  useWishReadings,
  type MarkKind,
  type Wish,
  type WishUpdate,
  type Wishlist,
} from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { confirmAsync } from '../../stores/confirmStore'
import { parseAmountExpressionInput } from '../../utils/amountExpression'
import { today } from '../../utils/dates'
import { transactionHref } from '../../utils/transactionHref'
import { useUndoToast } from '../../utils/toastUndo'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { Markdown } from '../common/Markdown'
import { Surface } from '../common/Surface'
import {
  Button,
  type Fact,
  Facts,
  Field,
  IconButton,
  Input,
  Meter,
  PanelTabs,
  QuantityInput,
  Select,
} from '../ui'
import { EnvelopeBalance } from './EnvelopeBalance'
import { EnvelopePicker } from './EnvelopePicker'
import { NotesEditor } from './NotesEditor'
import { PriceSparkline } from './PriceSparkline'
import { PriceWatchFields, ReadingOffNote } from './PriceWatchFields'
import { WishPicture } from './WishPicture'
import { WishTagsField } from './WishTagsField'
import {
  alreadyBoughtLine,
  cadenceSavedText,
  coolingProgress,
  lastCheckedOn,
  linkText,
  markHelp,
  priceSeenLine,
  registerLinkText,
  waitFacts,
  waitedText,
  watchStatusLine,
} from './wishCopy'
import { checkMark, markInput, possessive, priorityLabel, tookOverText } from './wishForm'
import { HOUSEHOLD, ownerLabel, ownerOptions } from './wishOwner'

interface Props {
  budgetId: string
  wish: Wish
  wishlist: Wishlist
  members: BudgetMember[]
  onClose: () => void
  onEdit: () => void
  onBought: () => void
  onLetGo: () => void
  onPutBack: () => void
}

/**
 * One item, opened: its tags under its name; what one costs, how many and
 * what they all cost now, how its price has moved, why it is being waited on,
 * how far the wait has run, and its notes — shown, and edited in place.
 * Beside them, in tabs, the envelope it would come out of and the price
 * watch, each saved as it is changed, with an Undo. Whose, the priority flag
 * and Edit sit in the header as icons. Opening it marks it noticed, which
 * clears the dot beside Wishlist for its current reading.
 */
export function ItemDetail({
  budgetId,
  wish,
  wishlist,
  members,
  onClose,
  onEdit,
  onBought,
  onLetGo,
  onPutBack,
}: Props) {
  const { formatMoney, formatDayMonth, formatDate } = useFormatters()
  const notify = useUndoToast()
  const update = useUpdateWish(budgetId)
  const setPriority = useSetPriority(budgetId)
  const del = useDeleteWish(budgetId)
  const check = useCheckWishPrice(budgetId)
  const addPrice = useAddWishPrice(budgetId)
  const { data: readings = [] } = useWishReadings(budgetId, wish.id)
  const notice = useNoticeWish(budgetId)

  const noticedRef = useRef<string | null>(null)
  useEffect(() => {
    if (noticedRef.current === wish.id) return
    noticedRef.current = wish.id
    notice.mutate(wish.id)
  }, [wish.id, notice])

  const wanted = wish.status === 'wanted'
  const ownerName = wish.owner_user_id === null ? null : ownerLabel(wish.owner_user_id, members)
  const [tookOver, setTookOver] = useState<string | null>(null)

  /** An edit from the side panel or the header: saved now, Undo on its
   *  toast. `message` may read the saved item, for what the server decided. */
  const apply = (body: WishUpdate, message: string | ((saved: Wish) => string)) =>
    update.mutate(
      { id: wish.id, ...body },
      {
        onSuccess: (saved) =>
          notify(typeof message === 'string' ? message : message(saved), 'latest'),
      }
    )

  // ── notes ──────────────────────────────────────────────────────────────
  // The draft lives in a ref as well as state, so leaving — closing, another
  // tab, another dialog, another item — can save it at once, and only once.
  const [notes, setNotesState] = useState<string | null>(null)
  const notesDraft = useRef<string | null>(null)
  const setNotes = (next: string | null) => {
    notesDraft.current = next
    setNotesState(next)
  }
  // The side panel's tab. The envelope first: what it would come out of is
  // the one thing about a wish that touches the budget.
  const [tab, setTab] = useState<'envelope' | 'watch'>('envelope')
  /** Saves the notes being typed, if they changed. Typing is never dropped:
   *  Done, closing and every way out of the dialog all land here. */
  const doneNotes = () => {
    const draft = notesDraft.current
    if (draft !== null && draft !== (wish.notes ?? '')) {
      apply({ notes: draft.trim() ? draft : null }, 'Notes saved')
    }
    setNotes(null)
  }
  const doneNotesRef = useRef(doneNotes)
  useEffect(() => {
    doneNotesRef.current = doneNotes
  })
  // A way out that did not come through `leave` (the item swapped under it).
  useEffect(() => () => doneNotesRef.current(), [])
  /** Every way out of this dialog saves the notes first. */
  const leave = (to: () => void) => () => {
    doneNotes()
    to()
  }

  // ── the price mark, typed here and saved when its box is left ──────────
  const [markKind, setMarkKind] = useState<MarkKind>(wish.mark_kind)
  const [markValue, setMarkValue] = useState(markInput(wish.mark_kind, wish.mark_value))
  const [markError, setMarkError] = useState<string | undefined>()
  // The served mark this panel last showed. When it changes under the panel
  // (Undo, ⌘Z, a save elsewhere) the boxes follow it — unless what is in
  // them is an edit of the old one not yet saved, which is kept.
  const [shownMark, setShownMark] = useState({ kind: wish.mark_kind, value: wish.mark_value })
  if (wish.mark_kind !== shownMark.kind || wish.mark_value !== shownMark.value) {
    setShownMark({ kind: wish.mark_kind, value: wish.mark_value })
    const typed = checkMark(markKind, markValue)
    const unchanged =
      !('error' in typed) && typed.kind === shownMark.kind && typed.value === shownMark.value
    if (unchanged) {
      setMarkKind(wish.mark_kind)
      setMarkValue(markInput(wish.mark_kind, wish.mark_value))
      setMarkError(undefined)
    }
  }
  const hasEnvelope = wish.envelope !== null
  const saveMark = (kind: MarkKind, typed: string) => {
    const mark = checkMark(kind, typed)
    if ('error' in mark) return setMarkError(mark.error)
    setMarkError(undefined)
    if (mark.kind === wish.mark_kind && mark.value === wish.mark_value) return
    apply(
      { mark_kind: mark.kind, mark_value: mark.value },
      mark.kind === 'none' ? 'You won’t be told about its price' : 'Price mark saved'
    )
  }
  const onMarkKind = (kind: MarkKind) => {
    setMarkKind(kind)
    // A mark chosen starts from something sensible to keep or change.
    const typed =
      kind === wish.mark_kind
        ? markInput(kind, wish.mark_value)
        : kind === 'drop_pct'
          ? '10'
          : markInput('at_or_under', wish.price_now)
    setMarkValue(typed)
    saveMark(kind, typed)
  }

  // ── a price someone saw ────────────────────────────────────────────────
  const [seen, setSeen] = useState<{ price: string; on: string; where: string } | null>(null)
  const [seenError, setSeenError] = useState<string | undefined>()
  const addSeen = () => {
    if (!seen) return
    const price = parseAmountExpressionInput(seen.price)
    if (Number.isNaN(price)) return setSeenError('Enter the price you saw, like 109.00')
    setSeenError(undefined)
    addPrice.mutate(
      {
        wishId: wish.id,
        body: { price, seen_on: seen.on, note: seen.where.trim() || null },
      },
      {
        onSuccess: () => {
          setSeen(null)
          notify(`Added ${formatMoney(price)}, seen ${formatDayMonth(seen.on)}`, 'latest')
        },
        onError: (e) => setSeenError(apiErrorMessage(e, 'Could not add that price')),
      }
    )
  }

  const checkNow = () =>
    check.mutate(
      { id: wish.id },
      {
        onSuccess: (r) =>
          toast.success(
            r.price === null
              ? 'Read its page; it named no price'
              : `Its page says ${formatMoney(r.price)}`
          ),
        onError: (e) => toast.error(apiErrorMessage(e, 'Could not read its page')),
      }
    )

  const togglePriority = () =>
    setPriority.mutate(
      { id: wish.id, on: !wish.is_priority },
      {
        onSuccess: (res) => {
          setTookOver(res.replaced ? tookOverText(res.replaced) : null)
          notify(
            res.item.is_priority
              ? `${wish.name} is ${possessive(ownerName)} priority`
              : `${wish.name} is no longer a priority`,
            'latest'
          )
        },
      }
    )

  const remove = async () => {
    const yes = await confirmAsync({
      title: `Delete ${wish.name}?`,
      message: 'It comes off the wishlist and out of its figures. Undo brings it back.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!yes) return
    del.mutate(wish.id, {
      onSuccess: () => {
        notify(`Deleted ${wish.name}`, 'latest')
        onClose()
      },
    })
  }

  const readsLinks = wishlist.reads_links
  const watchLine = watchStatusLine(
    lastCheckedOn(readings),
    wish.check_cadence,
    wish.next_check_on,
    formatDayMonth
  )

  const share = wish.priority_share
  const shareOwner = share ? wishlist.items.find((w) => w.id === share.item_id) : undefined
  const progress = coolingProgress(wish)
  const wait = waitFacts(wish, formatDayMonth)
  const several = wish.quantity > 1
  const endedFacts: Fact[] =
    wish.status === 'bought'
      ? [
          { label: 'Bought', value: wish.bought_on ? formatDate(wish.bought_on) : '—' },
          ...(several ? [{ label: 'How many', value: String(wish.quantity) }] : []),
          { label: 'Wait', value: waitedText(wish.ending) },
          ...(wish.paid !== null ? [{ label: 'Paid', value: formatMoney(wish.paid) }] : []),
        ]
      : [
          { label: 'Let go', value: wish.let_go_on ? formatDate(wish.let_go_on) : '—' },
          ...(wish.let_go_reason ? [{ label: 'Why', value: wish.let_go_reason }] : []),
        ]

  const header = (
    <div className="flex flex-col items-end gap-xs phone:items-start">
      <div className="flex flex-wrap items-center gap-sm">
        <Field label="Whose" inline>
          <Select
            size="sm"
            value={wish.owner_user_id ?? HOUSEHOLD}
            onChange={(e) => {
              const owner = e.target.value === HOUSEHOLD ? null : e.target.value
              apply({ owner_user_id: owner }, `${wish.name} is now ${ownerLabel(owner, members)}’s`)
            }}
          >
            {ownerOptions(members, wish.owner_user_id).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        {wanted && (
          // On, it is filled: the flag says whose priority it is in its
          // tooltip, and pressing it again clears it.
          <IconButton
            size="sm"
            variant="secondary"
            icon={<Flag aria-hidden />}
            label={priorityLabel(ownerName)}
            aria-pressed={wish.is_priority}
            busy={setPriority.isPending}
            onClick={togglePriority}
          />
        )}
        <IconButton
          size="sm"
          variant="secondary"
          icon={<Pencil aria-hidden />}
          label="Edit"
          onClick={leave(onEdit)}
        />
      </div>
      {tookOver && wish.is_priority && <p className="m-0 text-xs text-fg-muted">{tookOver}</p>}
    </div>
  )

  return (
    <Dialog
      title={wish.name}
      eyebrow={wish.vendor ?? undefined}
      description={
        <div className="flex flex-col items-start gap-xs">
          {wish.url && (
            <a href={wish.url} target="_blank" rel="noopener noreferrer">
              {linkText(wish.url)}
            </a>
          )}
          <WishTagsField
            budgetId={budgetId}
            tags={wishlist.tags}
            value={wish.tag_ids}
            onChange={(ids) => apply({ tag_ids: ids }, 'Tags changed')}
          />
        </div>
      }
      headerActions={header}
      onClose={leave(onClose)}
      historyKey="wish-detail"
      width="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-sm">
          <IconButton
            variant="danger"
            className="me-auto"
            icon={<Trash2 aria-hidden />}
            label="Delete"
            busy={del.isPending}
            onClick={remove}
          />
          {wanted ? (
            <>
              {/* Neither outcome is the "primary" one: the wishlist never nudges
                  toward buying, so the two read as equals. */}
              <Button onClick={leave(onLetGo)}>Let it go</Button>
              <Button onClick={leave(onBought)}>I bought it</Button>
            </>
          ) : (
            // Only a let-go item comes back (the server refuses a bought
            // one): a purchase is undone, not put back.
            wish.status === 'let_go' && (
              <Button variant="primary" onClick={leave(onPutBack)}>
                Put it back
              </Button>
            )
          )}
        </div>
      }
    >
      <DialogColumns
        aside={
          <PanelTabs
            label="Item settings"
            value={tab}
            onValueChange={setTab}
            tabs={[
              {
                value: 'envelope',
                label: 'Envelope',
                content: (
                  <div className="flex flex-col gap-sm">
                    <Field label="Envelope" hideLabel>
                      <EnvelopePicker
                        budgetId={budgetId}
                        value={wish.envelope?.category_id ?? null}
                        // Only the envelope: an item left without one has its
                        // mark cleared by the server, in the same undo.
                        onChange={(id) =>
                          apply(
                            { category_id: id },
                            id === null ? 'No envelope now' : 'Envelope changed'
                          )
                        }
                      />
                    </Field>
                    <EnvelopeBalance
                      available={wish.envelope?.available ?? null}
                      share={
                        wish.envelope && share
                          ? {
                              of: share,
                              owner: ownerLabel(shareOwner?.owner_user_id ?? null, members),
                            }
                          : null
                      }
                    />
                  </div>
                ),
              },
              ...(wanted
                ? [
                    {
                      value: 'watch' as const,
                      label: 'Price watch',
                      content: (
                        <div className="flex flex-col gap-md">
                          {watchLine && (
                            <p className="m-0 text-sm text-fg-secondary">{watchLine}</p>
                          )}
                          {wish.last_check_error && (
                            // Quiet: a shop's page that would not load is not news,
                            // and the next check may well read it.
                            <div className="flex flex-col items-start gap-2xs">
                              <p className="m-0 text-xs text-fg-secondary">
                                The last check couldn’t read its page: {wish.last_check_error}
                              </p>
                              {wish.url && readsLinks && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  busy={check.isPending}
                                  onClick={checkNow}
                                >
                                  Try again
                                </Button>
                              )}
                            </div>
                          )}
                          {!readsLinks && <ReadingOffNote />}
                          <div className="flex flex-wrap gap-xs">
                            <Button
                              size="sm"
                              busy={check.isPending}
                              disabled={!wish.url || !readsLinks}
                              title={
                                !wish.url
                                  ? 'Add a link to read its page'
                                  : !readsLinks
                                    ? 'Reading links is switched off'
                                    : undefined
                              }
                              onClick={checkNow}
                            >
                              <RefreshCw aria-hidden />
                              Check now
                            </Button>
                            <Button
                              size="sm"
                              aria-expanded={seen !== null}
                              onClick={() =>
                                setSeen((s) => (s ? null : { price: '', on: today(), where: '' }))
                              }
                            >
                              Add a price I saw
                            </Button>
                          </div>
                          {seen && (
                            <Surface className="flex flex-col gap-sm px-md py-sm">
                              <div className="grid grid-cols-2 gap-sm">
                                <Field label="Price" error={seenError}>
                                  <AmountInput
                                    autoFocus
                                    placeholder="0.00"
                                    value={seen.price}
                                    onValueChange={(price) => setSeen({ ...seen, price })}
                                  />
                                </Field>
                                <Field label="Seen on">
                                  <Input
                                    type="date"
                                    max={today()}
                                    value={seen.on}
                                    onChange={(e) =>
                                      e.target.value && setSeen({ ...seen, on: e.target.value })
                                    }
                                  />
                                </Field>
                              </div>
                              <Field label="Where · optional">
                                <Input
                                  placeholder="In store"
                                  maxLength={wishlist.limits.max_price_note}
                                  value={seen.where}
                                  onChange={(e) => setSeen({ ...seen, where: e.target.value })}
                                />
                              </Field>
                              <div className="flex justify-end gap-sm">
                                <Button size="sm" onClick={() => setSeen(null)}>
                                  Cancel
                                </Button>
                                <Button size="sm" busy={addPrice.isPending} onClick={addSeen}>
                                  Add the price
                                </Button>
                              </div>
                            </Surface>
                          )}
                          <PriceWatchFields
                            cadence={wish.check_cadence}
                            onCadence={(c) =>
                              apply({ check_cadence: c }, (saved) =>
                                cadenceSavedText(c, saved.next_check_on, formatDayMonth)
                              )
                            }
                            markKind={hasEnvelope ? markKind : 'none'}
                            onMarkKind={onMarkKind}
                            markValue={markValue}
                            onMarkValue={setMarkValue}
                            onMarkValueDone={() => saveMark(markKind, markValue)}
                            markError={markError}
                            hasEnvelope={hasEnvelope}
                            help={markHelp(ownerName, wish.envelope?.name ?? null, wish.quantity)}
                          />
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        }
      >
        <div className="flex flex-col gap-lg">
          <div className="flex gap-md phone:flex-col">
            <WishPicture wish={wish} size="picture" alt={`Picture of ${wish.name}`} />
            <div className="flex min-w-0 flex-1 flex-col gap-sm">
              <div className="flex flex-wrap items-end gap-x-xl gap-y-sm">
                <PriceFigure
                  label={several ? 'Each' : 'Price now'}
                  value={formatMoney(wish.price_now)}
                  large={!several}
                />
                {wanted ? (
                  <Field label="How many" hint={alreadyBoughtLine(wish.id, wishlist.items)}>
                    <QuantityInput
                      value={wish.quantity}
                      max={wishlist.limits.max_quantity}
                      label="How many"
                      onChange={(n) => apply({ quantity: n }, `Wanting ${n} now`)}
                    />
                  </Field>
                ) : (
                  several && <PriceFigure label="How many" value={String(wish.quantity)} />
                )}
                {several && (
                  <PriceFigure
                    label={wanted ? 'Total now' : 'Total then'}
                    value={formatMoney(wish.total_now)}
                    large
                  />
                )}
              </div>
              <span className="text-sm text-fg-secondary">
                {priceSeenLine(wish, formatMoney, formatDayMonth)}
              </span>
            </div>
          </div>
          <PriceSparkline readings={readings} money={formatMoney} dayMonth={formatDayMonth} />

          {wish.wait_reason && (
            <Surface variant="sunken" className="px-md py-sm">
              <DialogSection title="Why you’re waiting">
                <p className="m-0 text-base text-fg">{wish.wait_reason}</p>
              </DialogSection>
            </Surface>
          )}

          <Surface variant="sunken" className="border border-edge-strong px-md py-sm">
            <DialogSection
              title={wanted ? 'The wait' : wish.status === 'bought' ? 'Bought' : 'Let go'}
              actions={
                wanted ? (
                  <span className="text-lg font-semibold text-fg">{wait.headline}</span>
                ) : undefined
              }
            >
              {wanted ? (
                <div className="flex flex-col gap-sm">
                  {progress !== null && (
                    <Meter value={progress} label="Cool-off" valueText={wait.headline} />
                  )}
                  <Facts items={wait.facts} />
                </div>
              ) : (
                <div className="flex flex-col gap-sm">
                  <Facts items={endedFacts} />
                  {wish.transaction && (
                    <Link
                      to={transactionHref(wish.transaction)}
                      className="inline-flex w-fit items-center gap-2xs text-sm"
                    >
                      {registerLinkText(wish.transaction, formatMoney, formatDayMonth)}
                      <ArrowUpRight aria-hidden className="size-icon" />
                    </Link>
                  )}
                </div>
              )}
            </DialogSection>
          </Surface>

          <DialogSection
            title="Notes"
            actions={
              <IconButton
                size="sm"
                variant="secondary"
                icon={notes === null ? <Pencil aria-hidden /> : <Check aria-hidden />}
                label={notes === null ? 'Edit notes' : 'Done'}
                onClick={() => (notes === null ? setNotes(wish.notes ?? '') : doneNotes())}
              />
            }
          >
            {notes !== null ? (
              <NotesEditor
                hideLabel
                autoFocus
                value={notes}
                maxLength={wishlist.limits.max_notes}
                onChange={setNotes}
              />
            ) : wish.notes ? (
              <div className="text-sm text-fg">
                <Markdown>{wish.notes}</Markdown>
              </div>
            ) : (
              <p className="m-0 text-sm text-fg-muted">No notes yet.</p>
            )}
          </DialogSection>
        </div>
      </DialogColumns>
    </Dialog>
  )
}

/** A price figure with its label above: "Each $59.50", "Total now $119.00".
 *  `large` for the one that answers "what does it cost". */
function PriceFigure({ label, value, large }: { label: string; value: string; large?: boolean }) {
  return (
    <div className="flex flex-col gap-2xs">
      <span className="text-sm font-medium text-fg-secondary">{label}</span>
      <span
        className={
          large
            ? 'text-display leading-tight font-semibold text-fg tabular-nums'
            : 'text-lg font-semibold text-fg tabular-nums'
        }
      >
        {value}
      </span>
    </div>
  )
}
