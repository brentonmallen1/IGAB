import { Check, Flag, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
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
import { useUndoToast } from '../../utils/toastUndo'
import { userLabel } from '../../utils/userLabel'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { Markdown } from '../common/Markdown'
import { Surface } from '../common/Surface'
import { Button, type Fact, Facts, Field, IconButton, Input, Meter, PanelTabs, Select } from '../ui'
import { EnvelopeBalance } from './EnvelopeBalance'
import { EnvelopePicker } from './EnvelopePicker'
import { NotesEditor } from './NotesEditor'
import { PriceSparkline } from './PriceSparkline'
import { PriceWatchFields, ReadingOffNote } from './PriceWatchFields'
import { WishPicture } from './WishPicture'
import { WishTagsField } from './WishTagsField'
import {
  coolingProgress,
  lastCheckedOn,
  linkText,
  priceSeenLine,
  waitFacts,
  waitedText,
  watchStatusLine,
} from './wishCopy'
import { checkMark, markInput, possessive, tookOverText } from './wishForm'
import { HOUSEHOLD, ownerLabel } from './wishOwner'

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
 * One item, opened: its tags under its name; what it costs now, why it is
 * being waited on and how far the wait has run; beside them, in tabs, the
 * envelope it would come out of, the price watch and its notes — each saved
 * as it is changed, with an Undo. Whose, the priority flag and Edit sit in
 * the header as icons. Opening it marks it noticed, which clears the dot
 * beside Wishlist for its current reading.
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

  /** An edit from the side panel or the header: saved now, Undo on its toast. */
  const apply = (body: WishUpdate, message: string) =>
    update.mutate({ id: wish.id, ...body }, { onSuccess: () => notify(message, 'latest') })

  // ── notes ──────────────────────────────────────────────────────────────
  const [notes, setNotes] = useState<string | null>(null)
  // The side panel's tab. The envelope first: what it would come out of is
  // the one thing about a wish that touches the budget.
  const [tab, setTab] = useState<'envelope' | 'watch' | 'notes'>('envelope')
  const doneNotes = () => {
    if (notes !== null && notes !== (wish.notes ?? '')) {
      apply({ notes: notes.trim() ? notes : null }, 'Notes saved')
    }
    setNotes(null)
  }

  // ── the price mark, typed here and saved when its box is left ──────────
  const [markKind, setMarkKind] = useState<MarkKind>(wish.mark_kind)
  const [markValue, setMarkValue] = useState(markInput(wish.mark_kind, wish.mark_value))
  const [markError, setMarkError] = useState<string | undefined>()
  const hasEnvelope = wish.envelope !== null
  const saveMark = (kind: MarkKind, typed: string) => {
    const mark = checkMark(kind, typed, hasEnvelope)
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
  const endedFacts: Fact[] =
    wish.status === 'bought'
      ? [
          { label: 'Bought', value: wish.bought_on ? formatDate(wish.bought_on) : '—' },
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
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {userLabel(m)}
              </option>
            ))}
            {wish.owner_user_id && !members.some((m) => m.user_id === wish.owner_user_id) && (
              <option value={wish.owner_user_id}>A former member</option>
            )}
            <option value={HOUSEHOLD}>Household</option>
          </Select>
        </Field>
        {wanted && (
          // On, it is filled: the flag says whose priority it is in its
          // tooltip, and pressing it again clears it.
          <IconButton
            size="sm"
            variant="secondary"
            icon={<Flag aria-hidden />}
            label={`${possessive(ownerName).replace(/^the/, 'The')} priority`}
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
          onClick={onEdit}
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
      onClose={onClose}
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
              <Button onClick={onLetGo}>Let it go</Button>
              <Button onClick={onBought}>I bought it</Button>
            </>
          ) : (
            // Only a let-go item comes back (the server refuses a bought
            // one): a purchase is undone, not put back.
            wish.status === 'let_go' && (
              <Button variant="primary" onClick={onPutBack}>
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
                        onChange={(id) =>
                          apply(
                            id === null
                              ? { category_id: null, mark_kind: 'none', mark_value: null }
                              : { category_id: id },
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
                              apply(
                                { check_cadence: c },
                                c === 'off' ? 'Price checks off' : `Checked ${c}, first tomorrow`
                              )
                            }
                            markKind={hasEnvelope ? markKind : 'none'}
                            onMarkKind={onMarkKind}
                            markValue={markValue}
                            onMarkValue={setMarkValue}
                            onMarkValueDone={() => saveMark(markKind, markValue)}
                            markError={markError}
                            hasEnvelope={hasEnvelope}
                            help={`A dot shows ${ownerName === null ? 'for everyone' : `for ${ownerName}`} when the price hits the mark and ${wish.envelope?.name ?? 'the envelope'} covers it`}
                          />
                        </div>
                      ),
                    },
                  ]
                : []),
              {
                value: 'notes',
                label: 'Notes',
                content: (
                  <div className="flex items-start gap-sm">
                    <div className="min-w-0 flex-1">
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
                    </div>
                    <IconButton
                      size="sm"
                      variant="secondary"
                      icon={notes === null ? <Pencil aria-hidden /> : <Check aria-hidden />}
                      label={notes === null ? 'Edit notes' : 'Done'}
                      onClick={() => (notes === null ? setNotes(wish.notes ?? '') : doneNotes())}
                    />
                  </div>
                ),
              },
            ]}
          />
        }
      >
        <div className="flex flex-col gap-lg">
          <div className="flex gap-md phone:flex-col">
            <WishPicture wish={wish} size="picture" alt={`Picture of ${wish.name}`} />
            <div className="flex min-w-0 flex-1 flex-col gap-2xs">
              <span className="text-sm font-medium text-fg-secondary">Price now</span>
              <span className="text-display font-semibold text-fg tabular-nums">
                {formatMoney(wish.price_now)}
              </span>
              <span className="text-sm text-fg-secondary">
                {priceSeenLine(wish, formatMoney, formatDayMonth)}
              </span>
              <PriceSparkline readings={readings} money={formatMoney} />
            </div>
          </div>

          {wish.wait_reason && (
            <Surface variant="sunken" className="px-md py-sm">
              <DialogSection title="Why you’re waiting">
                <p className="m-0 text-base text-fg">{wish.wait_reason}</p>
              </DialogSection>
            </Surface>
          )}

          <DialogSection
            title={wanted ? 'The wait' : wish.status === 'bought' ? 'Bought' : 'Let go'}
          >
            {wanted ? (
              <div className="flex flex-col gap-sm">
                <span className="text-lg font-semibold text-fg">{wait.headline}</span>
                {progress !== null && (
                  <Meter value={progress} label="Cool-off" valueText={wait.headline} />
                )}
                <Facts items={wait.facts} />
              </div>
            ) : (
              <Facts items={endedFacts} />
            )}
          </DialogSection>
        </div>
      </DialogColumns>
    </Dialog>
  )
}
