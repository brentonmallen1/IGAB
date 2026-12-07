import { Flag, ImagePlus, Link2, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import type { BudgetMember } from '../../api/budgetMembers'
import { useBudgetMonth } from '../../api/budgets'
import { apiErrorMessage } from '../../api/client'
import {
  useCheckWishPrice,
  useCreateWish,
  useLinkFill,
  useRemoveWishPicture,
  useSetWishPicture,
  useSimilarWishes,
  useUpdateWish,
  type LinkFill,
  type SimilarQuery,
  type Wish,
  type Wishlist,
} from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { toAmountInput } from '../../utils/amountExpression'
import { currentMonthStart, today } from '../../utils/dates'
import { useUndoToast } from '../../utils/toastUndo'
import { userLabel } from '../../utils/userLabel'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { Surface } from '../common/Surface'
import {
  Banner,
  Button,
  Field,
  IconButton,
  Input,
  MediaSlot,
  PanelTabs,
  SegmentedControl,
  Textarea,
  type SegmentedOption,
} from '../ui'
import { EnvelopeBalance } from './EnvelopeBalance'
import { EnvelopePicker } from './EnvelopePicker'
import { NotesEditor } from './NotesEditor'
import { PriceWatchFields, ReadingOffNote } from './PriceWatchFields'
import { WishPicture } from './WishPicture'
import { WishTagsField } from './WishTagsField'
import { similarLine } from './wishCopy'
import {
  coolOffChoices,
  coolOffHelp,
  coolOffLabel,
  coolingEnds,
  draftBody,
  draftOf,
  newDraft,
  possessive,
  priorityHelp,
  priorityHolder,
  type DraftErrors,
  type WishDraft,
} from './wishForm'
import { HOUSEHOLD, ownerLabel } from './wishOwner'

interface Props {
  budgetId: string
  wishlist: Wishlist
  members: BudgetMember[]
  /** The person adding: an item is theirs unless they say otherwise. */
  meId: string | null
  /** The item being edited; null to add one. */
  editing: Wish | null
  onClose: () => void
  /** Open an item's own dialog: one the duplicate notice named, or the one
   *  just edited. */
  onOpen: (id: string) => void
}

const OPTIONAL = <span className="font-normal text-fg-muted"> · optional</span>

/** A picture's address: the server fetches it under the link-reading rules
 *  and says why when it cannot; this only catches what is plainly not one. */
const PICTURE_LINK = /^https?:\/\/\S+$/i

/** What Fill from link found, in one line under the link. */
function filledNote(fill: LinkFill): string {
  const found = [
    fill.image_url && 'the picture',
    fill.title && 'item',
    fill.vendor && 'vendor',
    fill.price !== null && 'price',
  ].filter(Boolean) as string[]
  if (found.length === 0) return 'The page said nothing the form could use. Fill it in by hand.'
  const list =
    found.length === 1 ? found[0] : `${found.slice(0, -1).join(', ')} and ${found.at(-1)}`
  const currency = fill.price_left_out
    ? ' Its price is in another currency, so it was left out.'
    : ''
  return `Filled in ${list}. Check them; a store page can be wrong.${currency}`
}

/**
 * Adding an item, and editing one: what it is and why you are waiting in the
 * main column; whose, where from, the wait and the price watch beside it.
 * Typing a name, vendor or link asks the server whether something like it
 * is already on the list.
 */
export function ItemForm({ budgetId, wishlist, members, meId, editing, onClose, onOpen }: Props) {
  const { formatMoney, formatDayMonth } = useFormatters()
  const { settings, limits, tags, items } = wishlist
  const [draft, setDraft] = useState<WishDraft>(() =>
    editing
      ? draftOf(editing)
      : newDraft(
          meId && members.some((m) => m.user_id === meId) ? meId : null,
          settings.cooling_days
        )
  )
  const [errors, setErrors] = useState<DraftErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  // The side panel's tab: Details (whose, tags, envelope), Wait, Price watch.
  const [tab, setTab] = useState<'details' | 'wait' | 'watch'>('details')
  const [fillNote, setFillNote] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string[]>([])
  // A picture chosen while adding waits for the item, then joins its undo.
  const [file, setFile] = useState<File | null>(null)
  // Taken away in this form: the read after saving then leaves it without.
  const [pictureGone, setPictureGone] = useState(false)
  // The saved picture, removed from this form (at once, with its own undo).
  const [savedRemoved, setSavedRemoved] = useState(false)
  // A picture's own address, typed while its field is open.
  const [pictureLink, setPictureLink] = useState<string | null>(null)
  const [pictureLinkError, setPictureLinkError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const create = useCreateWish(budgetId)
  const update = useUpdateWish(budgetId)
  const fill = useLinkFill(budgetId)
  const check = useCheckWishPrice(budgetId)
  const setPicture = useSetWishPicture(budgetId)
  const removePicture = useRemoveWishPicture(budgetId)
  const notify = useUndoToast()

  const set = <K extends keyof WishDraft>(key: K, value: WishDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))

  // ── what is already on the list ────────────────────────────────────────
  const [similarAsk, setSimilarAsk] = useState<SimilarQuery | null>(null)
  useEffect(() => {
    const t = window.setTimeout(() => {
      const name = draft.name.trim()
      const url = draft.url.trim()
      setSimilarAsk(
        name || url
          ? {
              name,
              vendor: draft.vendor.trim() || null,
              url: url || null,
              exclude_id: editing?.id ?? null,
            }
          : null
      )
    }, 400)
    return () => window.clearTimeout(t)
  }, [draft.name, draft.vendor, draft.url, editing?.id])
  const { data: similar = [] } = useSimilarWishes(budgetId, similarAsk)
  const match = similar.find((s) => !dismissed.includes(s.item.id))?.item ?? null

  // ── the envelope's balance, as the budget page reads it this month ─────
  const { data: month } = useBudgetMonth(budgetId, currentMonthStart())
  const available =
    month?.category_balances.find((b) => b.category_id === draft.categoryId)?.available ?? null

  // ── the wait ───────────────────────────────────────────────────────────
  const addedOn = editing?.added_on ?? today()
  const endsOn = formatDayMonth(coolingEnds(addedOn, draft.coolingDays))
  const ownerName = draft.owner === null ? null : ownerLabel(draft.owner, members)
  const holder = priorityHolder(items, draft.owner, editing?.id ?? null)

  const owners: SegmentedOption<string>[] = [
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
    // Someone who has left keeps their items until someone hands them on.
    ...(draft.owner && !members.some((m) => m.user_id === draft.owner)
      ? [{ value: draft.owner, label: 'A former member' }]
      : []),
    { value: HOUSEHOLD, label: 'Household' },
  ]
  const coolOffs: SegmentedOption<string>[] = coolOffChoices(
    settings.cooling_days,
    editing?.cooling_days ?? settings.cooling_days
  ).map((d) => ({ value: String(d), label: coolOffLabel(d) }))

  // ── the picture ────────────────────────────────────────────────────────
  const fileUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => void (fileUrl && URL.revokeObjectURL(fileUrl)), [fileUrl])

  const onPicked = (picked: File | undefined) => {
    if (!picked) return
    setPictureGone(false)
    set('pictureUrl', null)
    if (!editing) {
      setFile(picked)
      return
    }
    // Editing: the picture is its own change, kept now, like the item's
    // other immediate edits — so Undo on its toast takes back just that.
    setPicture.mutate(
      { id: editing.id, file: picked },
      {
        onSuccess: () => {
          setSavedRemoved(false)
          notify('Picture changed', 'latest')
        },
        onError: (e) => toast.error(apiErrorMessage(e, 'Could not keep the picture')),
      }
    )
  }

  /** A picture's own address: shown now, fetched by the server on save. */
  const applyPictureLink = () => {
    const link = (pictureLink ?? '').trim()
    if (!PICTURE_LINK.test(link)) {
      setPictureLinkError('Enter the picture’s address, starting with https://')
      return
    }
    setPictureLinkError(undefined)
    setFile(null)
    setPictureGone(false)
    set('pictureUrl', link)
    setPictureLink(null)
  }

  const takePictureAway = () => {
    setFile(null)
    set('pictureUrl', null)
    setPictureGone(true)
  }

  const onFill = () => {
    const url = draft.url.trim()
    if (!url) return
    setFillNote(null)
    fill.mutate(url, {
      onSuccess: (found) => {
        setDraft((d) => ({
          ...d,
          url: found.url,
          name: found.title ?? d.name,
          vendor: found.vendor ?? d.vendor,
          price: found.price !== null ? toAmountInput(found.price) : d.price,
          pictureUrl: file ? d.pictureUrl : found.image_url,
        }))
        setFillNote(filledNote(found))
      },
      onError: (e) => setFillNote(apiErrorMessage(e, 'That page could not be read.')),
    })
  }

  // ── saving ─────────────────────────────────────────────────────────────
  /** After a save. `hadPicture`: the item had one before this form. */
  const afterSave = (saved: Wish, hadPicture: boolean, batch: string | null = null) => {
    if (saved.picture_note) toast(saved.picture_note)
    // The server's call: a new link is read now, so the item opens with what
    // its page says — and, with no picture given or taken away, with the
    // picture the page names, in the add's own undo.
    if (saved.read_link) {
      const givenOrGone = !!file || !!draft.pictureUrl || pictureGone || hadPicture
      check.mutate({ id: saved.id, take_picture: !givenOrGone, batch })
    }
  }

  const save = async () => {
    setSubmitError(null)
    const out = draftBody(draft, limits, editing)
    if (out.errors) {
      setErrors(out.errors)
      if (out.errors.markValue) setTab('watch')
      return
    }
    setErrors({})
    setSaving(true)
    try {
      if (editing) {
        const saved = await update.mutateAsync({ id: editing.id, ...out.body })
        afterSave(saved, !!editing.picture_key)
        notify(`Saved ${saved.name}`, 'latest')
        onOpen(saved.id)
        return
      }
      const made = await create.mutateAsync(out.body)
      if (file) {
        try {
          await setPicture.mutateAsync({ id: made.id, file, batch: made.change_batch })
        } catch (e) {
          toast.error(apiErrorMessage(e, 'The item was added; its picture could not be kept'))
        }
      }
      afterSave(made, false, made.change_batch ?? null)
      notify(
        `Added ${made.name} to the wishlist`,
        made.change_batch ? { batch: made.change_batch } : 'latest'
      )
      onClose()
    } catch (e) {
      // An add is quiet and says why here; a failed edit has said so in its
      // toast already.
      if (!editing) setSubmitError(apiErrorMessage(e, 'Could not add it'))
    } finally {
      setSaving(false)
    }
  }

  /** The duplicate notice's "Replace it": what was typed goes onto the item
   *  already on the list, which keeps its cool-off, whose it is, its
   *  priority and its history. */
  const replace = async (target: Wish) => {
    setSubmitError(null)
    const out = draftBody(
      {
        ...draft,
        owner: target.owner_user_id,
        coolingDays: target.cooling_days ?? 0,
        priority: target.is_priority,
      },
      limits,
      target
    )
    if (out.errors) {
      setErrors(out.errors)
      return
    }
    setSaving(true)
    try {
      const saved = await update.mutateAsync({ id: target.id, ...out.body })
      if (file) {
        await setPicture
          .mutateAsync({ id: target.id, file })
          .catch((e) => toast.error(apiErrorMessage(e, 'Its picture could not be kept')))
      }
      afterSave(saved, !!target.picture_key)
      notify(`${saved.name} now has what you typed`, 'latest')
      onOpen(saved.id)
    } catch {
      // The edit's toast has said why.
    } finally {
      setSaving(false)
    }
  }

  const picture = fileUrl ? (
    <MediaSlot size="picture" src={fileUrl} alt="The picture you chose" />
  ) : draft.pictureUrl ? (
    <MediaSlot size="picture" src={draft.pictureUrl} alt="The picture from its page" />
  ) : editing && !savedRemoved ? (
    <WishPicture wish={editing} size="picture" alt={`Picture of ${editing.name}`} />
  ) : (
    <MediaSlot size="picture" />
  )
  // What the slot shows: a picture just chosen, one from a link, or the
  // saved one until it is removed.
  const pending = !!(fileUrl || draft.pictureUrl)
  const showsPicture = pending || (!!editing?.picture_key && !savedRemoved)
  // One Remove: a picture chosen here is dropped (the saved one, if any,
  // shows again); the saved one is removed at once, with its own undo.
  const onRemovePicture = () => {
    if (pending || !editing) return takePictureAway()
    removePicture.mutate(editing.id, {
      onSuccess: () => {
        setPictureGone(true)
        setSavedRemoved(true)
        notify('Picture removed', 'latest')
      },
    })
  }

  return (
    <Dialog
      title={editing ? `Edit ${editing.name}` : 'Add to the wishlist'}
      onClose={onClose}
      historyKey={editing ? 'wish-edit' : 'wish-add'}
      width="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-sm">
          <p className="m-0 me-auto text-xs text-fg-muted">Nothing is bought or set aside</p>
          {submitError && (
            <p role="alert" className="m-0 basis-full text-sm text-negative">
              {submitError}
            </p>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={saving} onClick={save}>
            {editing ? 'Save' : 'Add to the wishlist'}
          </Button>
        </div>
      }
    >
      <Surface variant="sunken" className="flex flex-col gap-xs px-md py-sm">
        <div className="flex flex-wrap items-end gap-sm">
          <Field
            label={<>Start from a link{OPTIONAL}</>}
            error={errors.url}
            className="min-w-0 flex-1"
          >
            <Input
              type="url"
              inputMode="url"
              placeholder="https://"
              value={draft.url}
              maxLength={limits.max_url}
              onChange={(e) => set('url', e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  onFill()
                }
              }}
            />
          </Field>
          <Button busy={fill.isPending} disabled={!draft.url.trim()} onClick={onFill}>
            <Link2 aria-hidden />
            Fill from link
          </Button>
        </div>
        {fillNote && (
          <p role="status" className="m-0 text-xs text-fg-secondary">
            {fillNote}
          </p>
        )}
      </Surface>

      {match && (
        <Banner
          tone="info"
          title="You already have something like this"
          live
          actions={
            <>
              <Button size="sm" onClick={() => onOpen(match.id)}>
                Open that one
              </Button>
              <Button size="sm" busy={saving} onClick={() => replace(match)}>
                Replace it
              </Button>
              <Button
                size="sm"
                variant="link"
                onClick={() => setDismissed((d) => [...d, match.id])}
              >
                It’s a different thing
              </Button>
            </>
          }
        >
          {similarLine(match, formatMoney)}
        </Banner>
      )}

      <DialogColumns
        aside={
          <PanelTabs
            label="Item settings"
            value={tab}
            onValueChange={setTab}
            tabs={[
              {
                value: 'details',
                label: 'Details',
                content: (
                  <>
                    <Field
                      label="Whose"
                      group
                      hint={draft.priority ? priorityHelp(holder) : undefined}
                    >
                      <div className="flex flex-wrap items-center gap-sm">
                        <SegmentedControl
                          size="sm"
                          label="Whose"
                          value={draft.owner ?? HOUSEHOLD}
                          onValueChange={(v) => set('owner', v === HOUSEHOLD ? null : v)}
                          options={owners}
                        />
                        <IconButton
                          size="sm"
                          variant="secondary"
                          icon={<Flag aria-hidden />}
                          label={`${possessive(ownerName).replace(/^the/, 'The')} priority`}
                          aria-pressed={draft.priority}
                          onClick={() => set('priority', !draft.priority)}
                        />
                      </div>
                    </Field>
                    <Field label="Tags" group>
                      <WishTagsField
                        budgetId={budgetId}
                        tags={tags}
                        value={draft.tagIds}
                        onChange={(ids) => set('tagIds', ids)}
                      />
                    </Field>
                    <div className="flex flex-col gap-sm">
                      <Field label={<>Would come out of{OPTIONAL}</>}>
                        <EnvelopePicker
                          budgetId={budgetId}
                          value={draft.categoryId}
                          onChange={(id) =>
                            setDraft((d) => ({
                              ...d,
                              categoryId: id,
                              // A mark is about the envelope; with none, none.
                              ...(id === null ? { markKind: 'none' as const, markValue: '' } : {}),
                            }))
                          }
                        />
                      </Field>
                      <EnvelopeBalance available={draft.categoryId === null ? null : available} />
                    </div>
                  </>
                ),
              },
              {
                value: 'wait',
                label: 'Wait',
                content: (
                  <Field
                    label="Cool-off"
                    group
                    hint={coolOffHelp(draft.coolingDays, settings.cooling_days, endsOn)}
                  >
                    <SegmentedControl
                      size="sm"
                      label="Cool-off"
                      value={String(draft.coolingDays)}
                      onValueChange={(v) => set('coolingDays', Number(v))}
                      options={coolOffs}
                    />
                  </Field>
                ),
              },
              {
                value: 'watch',
                label: 'Price watch',
                content: (
                  <PriceWatchFields
                    cadence={draft.cadence}
                    onCadence={(c) => set('cadence', c)}
                    markKind={draft.markKind}
                    onMarkKind={(k) => set('markKind', k)}
                    markValue={draft.markValue}
                    onMarkValue={(v) => set('markValue', v)}
                    markError={errors.markValue}
                    hasEnvelope={draft.categoryId !== null}
                    help="A dot shows when the price hits the mark and the envelope covers it"
                    readsLinks={wishlist.reads_links}
                  />
                ),
              },
            ]}
          />
        }
      >
        <div className="flex flex-col gap-md">
          <div className="flex gap-md phone:flex-col">
            {/* The picture and its three actions as one block: the icons sit
                in a row under it, its width, so the block is a square with a
                strip beneath — not a picture trailing a column of links. */}
            <div className="flex shrink-0 flex-col items-center gap-xs">
              {picture}
              <div className="flex w-full justify-center gap-xs">
                <IconButton
                  size="sm"
                  variant="secondary"
                  icon={<ImagePlus aria-hidden />}
                  label="Upload a picture"
                  busy={setPicture.isPending}
                  onClick={() => fileInput.current?.click()}
                />
                <IconButton
                  size="sm"
                  variant="secondary"
                  icon={<Link2 aria-hidden />}
                  label="Picture from a link"
                  aria-pressed={pictureLink !== null}
                  onClick={() => {
                    setPictureLinkError(undefined)
                    setPictureLink((l) => (l === null ? '' : null))
                  }}
                />
                {showsPicture && (
                  <IconButton
                    size="sm"
                    variant="danger"
                    icon={<Trash2 aria-hidden />}
                    label="Remove picture"
                    busy={removePicture.isPending}
                    onClick={onRemovePicture}
                  />
                )}
              </div>
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  onPicked(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-sm">
              <Field label="Item" error={errors.name}>
                <Input
                  size="lg"
                  value={draft.name}
                  maxLength={limits.max_name}
                  autoFocus={!editing}
                  onChange={(e) => set('name', e.target.value)}
                />
              </Field>
              <div className="grid grid-cols-2 gap-sm">
                <Field label="Vendor">
                  <Input
                    value={draft.vendor}
                    maxLength={limits.max_vendor}
                    onChange={(e) => set('vendor', e.target.value)}
                  />
                </Field>
                <Field label="Price" error={errors.price}>
                  <AmountInput
                    placeholder="0.00"
                    value={draft.price}
                    onValueChange={(v) => set('price', v)}
                  />
                </Field>
              </div>
              {pictureLink !== null && (
                <div className="flex flex-col gap-xs">
                  <div className="flex flex-wrap items-end gap-sm">
                    <Field label="Picture link" error={pictureLinkError} className="min-w-0 flex-1">
                      <Input
                        type="url"
                        inputMode="url"
                        autoFocus
                        placeholder="https://"
                        value={pictureLink}
                        maxLength={limits.max_url}
                        disabled={!wishlist.reads_links}
                        onChange={(e) => setPictureLink(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            applyPictureLink()
                          }
                        }}
                      />
                    </Field>
                    <Button
                      disabled={!wishlist.reads_links || !pictureLink.trim()}
                      onClick={applyPictureLink}
                    >
                      Use it
                    </Button>
                  </div>
                  {wishlist.reads_links ? (
                    // Under the row, not as the field's hint: a hint makes
                    // the field taller than its button, and Use it drops.
                    <p className="m-0 text-xs text-fg-muted">The image’s own address</p>
                  ) : (
                    <ReadingOffNote />
                  )}
                </div>
              )}
            </div>
          </div>

          <Surface variant="sunken" className="px-md py-sm">
            <DialogSection
              title="Why you’re waiting"
              description="What would make you sure you want it?"
            >
              <Field label="Why you’re waiting" hideLabel>
                <Textarea
                  rows={2}
                  value={draft.waitReason}
                  maxLength={limits.max_wait_reason}
                  placeholder="See if we camp more than twice this summer."
                  onChange={(e) => set('waitReason', e.target.value)}
                />
              </Field>
            </DialogSection>
          </Surface>

          <NotesEditor
            label="Notes · optional"
            value={draft.notes}
            maxLength={limits.max_notes}
            onChange={(v) => set('notes', v)}
          />
        </div>
      </DialogColumns>
    </Dialog>
  )
}
