import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { useSettings } from '../../../api/settings'
import { useCurrentUser } from '../../../api/auth'
import { useBudgetMembers } from '../../../api/budgetMembers'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { apiErrorMessage } from '../../../api/client'
import {
  useCheckWishPrice,
  useCreateWish,
  useUpdateWish,
  type FundingMode,
  type Wish,
  type WishlistProject,
} from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { groupedCategorySections } from '../../../utils/categoryPickers'
import { today } from '../../../utils/dates'
import { parseAmountInput } from '../../../utils/money'
import { CategoryCombobox } from '../../common/CategoryCombobox/CategoryCombobox'
import { GuideDialog } from '../GuideDialog'
import { coolingUntilFromDays, daysAfterAdded, parseCoolingDays } from './wishlistCooling'
import { ownerChoices, sharedBudget } from './wishOwner'
import { readingSaid } from './priceSeenCopy'

interface Props {
  budgetId: string
  wish?: Wish | null
  projects: WishlistProject[]
  defaultCoolingDays: number
  /** The served cap on a cooling-off, in days. */
  maxCoolingDays: number
  /** The served length limit on "why I'm waiting". */
  maxWaitReason: number
  onClose: () => void
}

/** Which of the edit form's two cooling-off fields the person last typed in —
 *  that one is what gets sent. */
type CoolingSource = 'days' | 'date'

/** The form lives in the scroll region; its submit button lives in the pinned
 *  footer, and `form=` is what joins them. */
const FORM_ID = 'wishlist-form'

/**
 * Add or edit a wish. The funding choice is the point of the form: an
 * envelope of its own in the Wishlist group (the default, made with a
 * savings goal equal to the cost), any existing category, or none yet.
 *
 * All three are offered when editing too. They were not: a wish that already
 * had its own envelope showed a sentence and no controls, and one funded from
 * an existing category was never again allowed an envelope of its own — the
 * server refused `own` on update outright. So the funding choice, the whole
 * point of the form, was a decision you made once and could never revisit.
 *
 * The one thing still fixed after creation is the envelope ITSELF: once that
 * category exists the budget page owns its name and goal, and it may be
 * holding money, so switching away detaches the wish and leaves the category
 * standing rather than deleting it.
 */
export function WishForm({
  budgetId,
  wish,
  projects,
  defaultCoolingDays,
  maxCoolingDays,
  maxWaitReason,
  onClose,
}: Props) {
  const editing = !!wish
  const [name, setName] = useState(wish?.name ?? '')
  // The input edits text; the served cost is a number.
  const [cost, setCost] = useState(wish ? String(wish.cost) : '')
  const [url, setUrl] = useState(wish?.url ?? '')
  const [notes, setNotes] = useState(wish?.notes ?? '')
  const [waitReason, setWaitReason] = useState(wish?.wait_reason ?? '')
  const [projectId, setProjectId] = useState<string>(wish?.project_id ?? '')
  // Both spellings of the cooling-off, kept in step. Days count from the day
  // the wish was ADDED — so an edit shows the days its stored date already
  // means — and on creation, where added is today, from the settings default.
  const [coolingDays, setCoolingDays] = useState(
    wish
      ? wish.cooling_until
        ? String(daysAfterAdded(wish.added_on, wish.cooling_until))
        : ''
      : String(defaultCoolingDays)
  )
  const [coolingUntil, setCoolingUntil] = useState(wish?.cooling_until ?? '')
  const [coolingSource, setCoolingSource] = useState<CoolingSource | null>(null)
  const fmt = useFormatters()
  const { formatDate } = fmt
  // Inherited funding seeds 'none': the wish's own stored choice is "no
  // category of its own" — the envelope it shows belongs to the project. The
  // served mode says 'existing' for it, and seeding from that blocked every
  // save behind "Pick the category that funds it" for a category the form
  // deliberately doesn't show.
  const [mode, setMode] = useState<FundingMode>(
    wish
      ? wish.funding.owns_envelope
        ? 'own'
        : wish.funding.inherited
          ? 'none'
          : wish.funding.mode
      : 'own'
  )
  const [categoryId, setCategoryId] = useState<string | null>(
    wish && !wish.funding.inherited ? wish.funding.category_id : null
  )
  const [wantBy, setWantBy] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Null until changed: a new wish is then the adder's, by the server's rule,
  // and an edit leaves the owner as it is.
  const [ownerDraft, setOwnerDraft] = useState<string | null>(null)
  const { data: members } = useBudgetMembers(budgetId)
  const { data: me } = useCurrentUser()
  const owner = ownerDraft ?? (wish ? (wish.owner_user_id ?? '') : (me?.id ?? ''))
  const ownerChange = ownerDraft === null ? {} : { owner_user_id: ownerDraft || null }

  const { data: categories } = useCategories(budgetId)
  const { data: groups } = useCategoryGroups(budgetId)
  // `is_assignable` — see ProjectForm: a wish names a category to save into.
  const sections = useMemo(
    () =>
      groupedCategorySections(
        (categories ?? []).filter((c) => c.is_assignable),
        groups ?? []
      ),
    [categories, groups]
  )
  const create = useCreateWish(budgetId)
  const check = useCheckWishPrice(budgetId)
  const { data: appSettings } = useSettings()
  const readsLinks = appSettings?.find((s) => s.key === 'ai_web_enabled')?.value === 'true'
  const update = useUpdateWish(budgetId)
  const pending = create.isPending || update.isPending
  const ownsEnvelope = !!wish?.funding.owns_envelope
  // 'own' means "make one" for a wish without an envelope, and "keep the one
  // you have" for a wish with one. Both are the same radio; only the copy
  // differs, because to the reader it is one choice — where the money lives.
  const keepsExistingEnvelope = ownsEnvelope && mode === 'own'
  // What "no category of its own" means depends on the project picked right
  // now: with a funded project it follows that envelope, without one it waits.
  const selectedProject = projects.find((p) => p.id === projectId)
  const projectEnvelope = selectedProject?.category_id ? selectedProject.category_name : null

  function changeCoolingDays(text: string) {
    setCoolingDays(text)
    setCoolingSource('days')
    if (!wish) return
    // The date follows while the days read as a figure; a half-typed or
    // refused entry leaves it be, and Save says what is wrong.
    const parsed = parseCoolingDays(text, maxCoolingDays)
    if (parsed.ok) {
      setCoolingUntil(parsed.days === null ? '' : coolingUntilFromDays(wish.added_on, parsed.days))
    }
  }

  function changeCoolingUntil(value: string) {
    setCoolingUntil(value)
    setCoolingSource('date')
    if (wish) setCoolingDays(value ? String(daysAfterAdded(wish.added_on, value)) : '')
  }

  /** What the edit sends for the cooling-off: the field last typed in. Days
   *  are validated only then — a date picked by hand is sent as picked. */
  function coolingChange(): { cooling_days: number } | { cooling_until: string | null } | string {
    if (coolingSource !== 'days') return { cooling_until: coolingUntil || null }
    const parsed = parseCoolingDays(coolingDays, maxCoolingDays)
    if (!parsed.ok) return parsed.error
    return parsed.days === null ? { cooling_until: null } : { cooling_days: parsed.days }
  }

  /** A link that is new on this save is read once, so the wish shows what
   *  its page says. After the dialog closes: the result is a toast, and a
   *  page that cannot be read costs nothing but the reading. */
  function readNewLink(id: string) {
    const next = url.trim()
    if (!readsLinks || !next || next === (wish?.url ?? '')) return
    check.mutateAsync(id).then(
      (reading) => toast.success(readingSaid(reading, fmt)),
      (err) => toast.error(apiErrorMessage(err, 'Could not read the page'))
    )
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    // Everything below sits inside the try. The parse used to run before it,
    // so a throw there — `.trim()` on a served number — left Save doing
    // nothing at all: no request, no message.
    try {
      if (!name.trim()) return setError('Give it a name')
      const parsedCost = parseAmountInput(cost)
      if (Number.isNaN(parsedCost)) return setError('That cost did not parse')
      if (mode === 'existing' && !categoryId) return setError('Pick the category that funds it')
      if (editing && wish) {
        const cooling = coolingChange()
        if (typeof cooling === 'string') return setError(cooling)
        const saved = await update.mutateAsync({
          id: wish.id,
          name: name.trim(),
          ...ownerChange,
          cost: parsedCost,
          url: url.trim() || null,
          notes: notes.trim() || null,
          wait_reason: waitReason.trim() || null,
          project_id: projectId || null,
          ...cooling,
          // Sent even for a wish that keeps its envelope: the server treats
          // `own` on one that already has one as "leave it alone", so the
          // form does not have to special-case what it means. `want_by` only
          // rides along when it is about to make a real envelope — sending a
          // date for an envelope that already exists would claim to set a
          // goal this form no longer owns.
          funding: {
            mode,
            category_id: mode === 'existing' ? categoryId : null,
            ...(mode === 'own' && !keepsExistingEnvelope && wantBy ? { want_by: wantBy } : {}),
          },
        })
        readNewLink(saved.id)
      } else {
        const days = parseCoolingDays(coolingDays, maxCoolingDays)
        if (!days.ok) return setError(days.error)
        const saved = await create.mutateAsync({
          name: name.trim(),
          ...ownerChange,
          cost: parsedCost,
          url: url.trim() || null,
          notes: notes.trim() || null,
          wait_reason: waitReason.trim() || null,
          project_id: projectId || null,
          cooling_days: days.days,
          client_today: today(),
          funding: {
            mode,
            category_id: mode === 'existing' ? categoryId : null,
            want_by: mode === 'own' && wantBy ? wantBy : null,
          },
        })
        readNewLink(saved.id)
      }
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save'))
    }
  }

  // One days input for both forms; only its label and its partner differ.
  const daysInput = (
    <input
      inputMode="numeric"
      value={coolingDays}
      onChange={(e) => changeCoolingDays(e.target.value)}
    />
  )

  return (
    <GuideDialog
      title={editing ? 'Edit wish' : 'Add a wish'}
      onClose={onClose}
      historyKey="wishlist-form"
      footer={
        <div className="dialog-actions">
          {error && (
            <span className="dialog-form__error" role="alert">
              {error}
            </span>
          )}
          <div className="dialog-actions__end">
            <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              form={FORM_ID}
              className="dialog-btn dialog-btn--primary"
              disabled={pending}
            >
              {editing ? 'Save' : 'Add to the list'}
            </button>
          </div>
        </div>
      }
    >
      {/* The fields are the Guide's own (.tool__field, GuidePage.css); the
          footer and its buttons are every dialog's. */}
      <form id={FORM_ID} className="dialog__body wish-form" onSubmit={submit}>
        <label className="tool__field">
          <span>What</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="A bike, a trip, a better chair…"
            autoFocus
          />
        </label>
        <div className="tool__grid">
          <label className="tool__field">
            <span>Cost</span>
            <input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
          </label>
          {sharedBudget(members) && members && (
            <label className="tool__field">
              <span>Whose wish</span>
              <select value={owner} onChange={(e) => setOwnerDraft(e.target.value)}>
                {ownerChoices(members).map((c) => (
                  <option key={c.value || 'household'} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="tool__field">
            <span>Project</span>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">None</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <fieldset className="wish-form__funding">
          <legend>Where the money lives</legend>
          <label className="wish-form__radio">
            <input
              type="radio"
              name="funding"
              checked={mode === 'own'}
              onChange={() => setMode('own')}
            />
            <span>
              {ownsEnvelope ? (
                <>
                  <strong>Its own envelope</strong>, {wish?.funding.category_name}, in the Wishlist
                  group — change its goal or move it on the Budget page.
                </>
              ) : (
                <>
                  <strong>An envelope of its own</strong> in the Wishlist group, with a goal of the
                  cost — it shows on the Budget page like any other.
                </>
              )}
            </span>
          </label>
          <label className="wish-form__radio">
            <input
              type="radio"
              name="funding"
              checked={mode === 'existing'}
              onChange={() => setMode('existing')}
            />
            <span>
              <strong>An existing category</strong> — several wishes on one envelope queue up by
              priority.
            </span>
          </label>
          <label className="wish-form__radio">
            <input
              type="radio"
              name="funding"
              checked={mode === 'none'}
              onChange={() => setMode('none')}
            />
            <span>
              {projectEnvelope ? (
                <>
                  <strong>The project&rsquo;s envelope</strong> — funded from {projectEnvelope},
                  alongside the rest of {selectedProject?.name}.
                </>
              ) : (
                <>
                  <strong>Not yet</strong> — decide later.
                </>
              )}
            </span>
          </label>
          {ownsEnvelope && mode !== 'own' && (
            <p className="wish-form__hint">
              {wish?.funding.category_name} stays on the Budget page with whatever is in it — this
              wish just stops pointing at it.
            </p>
          )}
          {mode === 'existing' && (
            <CategoryCombobox
              value={categoryId}
              onChange={setCategoryId}
              groups={sections}
              placeholder="Pick a category"
              sheetTitle="Fund this from"
            />
          )}
          {mode === 'own' && !keepsExistingEnvelope && (
            <label className="tool__field">
              <span>Want it by (optional — gives the envelope a pace)</span>
              <input type="date" value={wantBy} onChange={(e) => setWantBy(e.target.value)} />
            </label>
          )}
        </fieldset>

        {wish ? (
          <div className="wish-form__cooling">
            <div className="tool__grid">
              <label className="tool__field">
                <span>Cooling off, days after added</span>
                {daysInput}
              </label>
              <label className="tool__field">
                <span>Cooling off until</span>
                <input
                  type="date"
                  value={coolingUntil}
                  onChange={(e) => changeCoolingUntil(e.target.value)}
                />
              </label>
            </div>
            <p className="wish-form__hint">
              Added {formatDate(wish.added_on)}. Change either and the other follows; leave them
              blank to end the cooling-off.
            </p>
          </div>
        ) : (
          <label className="tool__field tool__field--inline">
            <span>Cooling-off, days</span>
            {daysInput}
          </label>
        )}
        <label className="tool__field">
          <span>Link (optional)</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
        </label>
        <label className="tool__field">
          <span>Why I'm waiting (optional)</span>
          {/* Its own field, not a line in the notes: it is what gets read
              back when the urge returns, by you and by the assistant. */}
          <textarea
            value={waitReason}
            onChange={(e) => setWaitReason(e.target.value)}
            rows={2}
            maxLength={maxWaitReason}
            placeholder="What would make this worth it? What are you waiting to find out?"
          />
        </label>
        <label className="tool__field">
          <span>Notes (optional)</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </label>
      </form>
    </GuideDialog>
  )
}
