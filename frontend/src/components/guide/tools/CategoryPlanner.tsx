import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Copy,
  FolderInput,
  Link2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAppStore } from '../../../stores/appStore'
import { useGuideStore } from '../../../stores/guideStore'
import { confirmAsync } from '../../../stores/confirmStore'
import {
  useApplyPreview,
  useApplyTargets,
  useCategoryPlan,
  useCategoryPlans,
  useCreatePlan,
  useDeletePlan,
  useDuplicatePlan,
  useRenamePlan,
  useSavePlan,
  type ApplyEntry,
  type ApplyPreview,
  type PlanCadence,
} from '../../../api/categoryPlans'
import { ContextMenu } from '../../common/ContextMenu/ContextMenu'
import { FloatingSelectionBar } from '../../common/FloatingSelectionBar/FloatingSelectionBar'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { useFormatters } from '../../../hooks/useFormatters'
import { AmountInput } from '../../common/AmountInput/AmountInput'
import { Surface } from '../../common/Surface'
import { Button, Checkbox, Field, IconButton, Input, Select, Tabs, inputLook } from '../../ui'
import { ImportPanel } from './ImportPanel'
import { centsToInputString } from '../../../utils/amountExpression'
import { fromCents } from '../../../utils/money'
import { randomUUID } from '../../../utils/uuid'
import {
  CADENCES,
  derivePaycheckCount,
  draftToPayload,
  evenSplitCents,
  incomeTotalCents,
  monthlyPlannedCents,
  parseCentsField,
  parseDueDayField,
  paycheckIncomeCents,
  paycheckPlannedCents,
  payloadToDraft,
  resizePaychecks,
  type DraftItem,
  type PlanDraft,
} from './plannerMath'
import './CategoryPlanner.css'

function blankItem(): DraftItem {
  return { id: randomUUID(), categoryId: null, name: '', dueDay: '', amount: '' }
}

/** The docJson a freshly loaded payload produces — the same pipeline the
 *  editor's serialization uses, so "dirty" never trips on key order. */
function baselineJson(payload: Parameters<typeof payloadToDraft>[0]): string {
  return JSON.stringify(draftToPayload(payloadToDraft(payload)))
}

/**
 * The category planner: paycheck columns, category rows, live totals.
 *
 * The draft (raw input strings) is the source of truth while mounted; it
 * autosaves on every change — debounced ~800ms for keystrokes, immediately
 * for structural edits (add/move/delete/import/resize) — and flushes on
 * unmount and plan switch. The math is `plannerMath.ts`, all of it.
 */
export function CategoryPlanner() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const activePlanId = useGuideStore((s) => s.activePlanId)
  const setActivePlanId = useGuideStore((s) => s.setActivePlanId)
  const { formatMoney } = useFormatters()

  const plansQuery = useCategoryPlans(budgetId)
  const plans = plansQuery.data ?? []
  const resolvedId =
    activePlanId && plans.some((p) => p.id === activePlanId) ? activePlanId : (plans[0]?.id ?? null)
  const planQuery = useCategoryPlan(budgetId, resolvedId)

  const createPlan = useCreatePlan(budgetId)
  const savePlan = useSavePlan(budgetId)
  const renamePlan = useRenamePlan(budgetId)
  const duplicatePlan = useDuplicatePlan(budgetId)
  const deletePlan = useDeletePlan(budgetId)

  // ── draft + autosave ──────────────────────────────────────────────────
  const [draftState, setDraftState] = useState<{ planId: string; draft: PlanDraft } | null>(null)
  // Row ids ticked for a bulk move. Kept by id rather than by position so a
  // move or a delete cannot silently reselect a different row.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [moveOpen, setMoveOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [applyOpen, setApplyOpen] = useState(false)
  const moveRef = useRef<HTMLButtonElement>(null)
  const [lastSavedJson, setLastSavedJson] = useState('')
  const [saveFailed, setSaveFailed] = useState(false)
  const [flushTick, setFlushTick] = useState(0)

  // Hydrate when the loaded plan changes — the "adjusting state during
  // render" pattern, guarded by plan id so it settles in one extra pass.
  const loaded = planQuery.data
  if (loaded && draftState?.planId !== loaded.id) {
    setLastSavedJson(baselineJson(loaded.payload))
    setDraftState({ planId: loaded.id, draft: payloadToDraft(loaded.payload) })
    setSaveFailed(false)
  } else if (!loaded && resolvedId === null && draftState !== null) {
    setDraftState(null)
  }

  const draft = draftState?.planId === resolvedId ? draftState.draft : null
  const doc = useMemo(() => (draft ? draftToPayload(draft) : null), [draft])
  const docJson = useMemo(() => (doc ? JSON.stringify(doc) : ''), [doc])
  const dirty = docJson !== '' && docJson !== lastSavedJson

  // Snapshot for callbacks that outlive this render (unmount flush, the
  // debounced-save effect). Written in an effect, never during render.
  const latest = useRef({ docJson, planId: resolvedId, dirty })
  useEffect(() => {
    latest.current = { docJson, planId: resolvedId, dirty }
  })

  function saveCurrent(force = false) {
    const { docJson: json, planId, dirty: isDirty } = latest.current
    if (!planId || !isDirty || !json) return
    // One PUT at a time: a second in flight could land out of order and
    // mis-set the baseline. The settle effect below picks up remaining dirt.
    if (savePlan.isPending && !force) return
    savePlan.mutate(
      { planId, payload: JSON.parse(json) },
      {
        onSuccess: (_data, vars) => {
          // The baseline is what was SENT — anything typed while the request
          // flew keeps the draft dirty and the settle effect saves it next.
          setLastSavedJson(JSON.stringify(vars.payload))
          setSaveFailed(false)
        },
        onError: () => setSaveFailed(true),
      }
    )
  }

  // Structural edits (add/move/delete/import/resize) save straight away.
  useEffect(() => {
    if (flushTick > 0) saveCurrent()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushTick])

  // Keystrokes save once they settle — and when an in-flight save lands,
  // isPending flipping re-runs this to sweep up anything typed meanwhile.
  const debouncedJson = useDebouncedValue(docJson, 800)
  useEffect(() => {
    if (savePlan.isPending) return
    if (debouncedJson && debouncedJson === latest.current.docJson) saveCurrent()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedJson, savePlan.isPending])

  // Flush on unmount (leaving the tab, the page, or the Guide entirely).
  useEffect(() => {
    return () => saveCurrent(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function update(mutator: (d: PlanDraft) => PlanDraft, opts?: { flush?: boolean }) {
    setSaveFailed(false)
    setDraftState((s) => (s ? { ...s, draft: mutator(s.draft) } : s))
    if (opts?.flush) setFlushTick((t) => t + 1)
  }

  function switchPlan(id: string) {
    if (id === resolvedId) return
    saveCurrent()
    setActivePlanId(id)
  }

  // ── header handlers ───────────────────────────────────────────────────
  function setCount(next: number) {
    if (next < 1 || next > 10) return
    update(
      (d) => {
        const { paychecks, moved } = resizePaychecks(d.paychecks, next, randomUUID)
        if (moved > 0) toast(`${moved} ${moved === 1 ? 'row' : 'rows'} moved to Paycheck ${next}`)
        return { ...d, countOverride: next, paychecks }
      },
      { flush: true }
    )
  }

  function setCadence(cadence: PlanCadence) {
    update(
      (d) => {
        // No override: the column count follows the cadence. With one, the
        // user's count stands and only the label changes.
        if (d.countOverride !== null) return { ...d, cadence }
        const target = derivePaycheckCount(cadence)
        const { paychecks, moved } = resizePaychecks(d.paychecks, target, randomUUID)
        if (moved > 0) toast(`${moved} ${moved === 1 ? 'row' : 'rows'} moved to Paycheck ${target}`)
        return { ...d, cadence, paychecks }
      },
      { flush: true }
    )
  }

  // ── empty / loading states ────────────────────────────────────────────
  if (!budgetId) return null
  if (plansQuery.isSuccess && plans.length === 0) {
    return (
      <div className="calc planner">
        <div className="planner__empty">
          <p className="planner__empty-lede">
            Lay your categories under the paychecks that pay for them: how much each check has to
            cover, which bills wait for the next one, and what is left of the month.
          </p>
          <Button
            variant="primary"
            onClick={() => createPlan.mutate({}, { onSuccess: (p) => setActivePlanId(p.id) })}
            busy={createPlan.isPending}
          >
            <Plus aria-hidden /> Start a plan
          </Button>
        </div>
      </div>
    )
  }
  if (!draft || !doc) return <div className="calc planner planner--loading">Loading plan…</div>

  const count = doc.paychecks.length
  const split = evenSplitCents(doc.monthly_income_cents, count)
  const planned = monthlyPlannedCents(doc)
  const incomeTotal = incomeTotalCents(doc)
  const leftToPlan = doc.monthly_income_cents - planned
  const drift = incomeTotal - doc.monthly_income_cents
  const money = (cents: number) => formatMoney(fromCents(cents))

  // Column names for every "move to" picker, so a row and the bulk bar name
  // the same paychecks the headers do.
  const labels = draft.paychecks.map((p, i) => p.label.trim() || `Paycheck ${i + 1}`)

  function moveSelected(to: number) {
    const ids = selected
    if (ids.size === 0) return
    update(
      (d) => {
        const moving = d.paychecks.flatMap((p) => p.items.filter((i) => ids.has(i.id)))
        return {
          ...d,
          paychecks: d.paychecks.map((p, i) => {
            const kept = p.items.filter((x) => !ids.has(x.id))
            return i === to ? { ...p, items: [...kept, ...moving] } : { ...p, items: kept }
          }),
        }
      },
      { flush: true }
    )
    setSelected(new Set())
  }

  const saveStatus = savePlan.isPending
    ? 'Saving…'
    : saveFailed
      ? 'Couldn’t save'
      : dirty
        ? 'Unsaved changes'
        : 'Saved'

  return (
    <div className="calc planner">
      <PlanTabs
        plans={plans}
        activeId={resolvedId}
        onSwitch={switchPlan}
        onCreate={() => createPlan.mutate({}, { onSuccess: (p) => setActivePlanId(p.id) })}
        onRename={(name) => resolvedId && renamePlan.mutate({ planId: resolvedId, name })}
        onDuplicate={() =>
          resolvedId &&
          duplicatePlan.mutate({ planId: resolvedId }, { onSuccess: (p) => setActivePlanId(p.id) })
        }
        onDelete={async () => {
          const plan = plans.find((p) => p.id === resolvedId)
          if (!plan) return
          const ok = await confirmAsync({
            title: `Delete “${plan.name}”?`,
            message: 'The plan is a scratchpad — your budget’s categories are untouched.',
            confirmLabel: 'Delete plan',
            destructive: true,
          })
          if (ok) {
            deletePlan.mutate(plan.id, { onSuccess: () => setActivePlanId(null) })
          }
        }}
      />

      <div className="planner__header">
        <Field label="Monthly take-home" className="planner__field">
          <AmountInput
            aria-invalid={Number.isNaN(parseCentsField(draft.monthlyIncome)) || undefined}
            value={draft.monthlyIncome}
            onValueChange={(v) => update((d) => ({ ...d, monthlyIncome: v }))}
            placeholder="0.00"
          />
        </Field>
        <Field label="Paid" className="planner__field">
          <Select
            aria-label="Pay cadence"
            value={draft.cadence}
            onChange={(e) => setCadence(e.target.value as PlanCadence)}
          >
            {CADENCES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field group label="Paychecks this month">
          <div className="planner__stepper">
            <IconButton
              label="Fewer paychecks"
              icon={<Minus />}
              onClick={() => setCount(count - 1)}
              disabled={count <= 1}
            />
            <span className="tabular">{count}</span>
            <IconButton
              label="More paychecks"
              icon={<Plus />}
              onClick={() => setCount(count + 1)}
              disabled={count >= 10}
            />
          </div>
        </Field>
        <div className="planner__header-actions">
          <span
            className={`planner__save-status ${saveFailed ? 'planner__save-status--failed' : ''}`}
            role="status"
          >
            {saveStatus}
            {saveFailed && (
              <Button variant="link" size="sm" onClick={() => saveCurrent()}>
                Retry
              </Button>
            )}
          </span>
          {/* The plan's two real actions. They were bare text links below the
              columns — past the fold on any plan worth making, and reading as
              footnotes rather than the things you came here to do. */}
          <Button onClick={() => setImportOpen(true)}>
            <Plus aria-hidden /> Pull in budget categories
          </Button>
          <Button variant="primary" onClick={() => setApplyOpen(true)} disabled={applyOpen}>
            <Check aria-hidden /> Set targets on your budget
          </Button>
        </div>
      </div>

      <Surface as="dl" variant="chrome" className="planner__summary">
        <div>
          <dt>Take-home</dt>
          <dd className="tabular">{money(doc.monthly_income_cents)}</dd>
        </div>
        {drift !== 0 && (
          <div className="planner__figure--drift">
            <dt>Paychecks add up to</dt>
            <dd className="tabular">
              {money(incomeTotal)} ({drift > 0 ? '+' : '−'}
              {money(Math.abs(drift))})
            </dd>
          </div>
        )}
        <div>
          <dt>Planned</dt>
          <dd className="tabular">{money(planned)}</dd>
        </div>
        <div className={leftToPlan < 0 ? 'planner__figure--over' : ''}>
          <dt>{leftToPlan < 0 ? 'Over by' : 'Left to plan'}</dt>
          <dd className="tabular">{money(Math.abs(leftToPlan))}</dd>
        </div>
      </Surface>

      {selected.size > 0 && count > 1 && (
        // The app's one multi-select pattern (the register, Payees, the budget
        // grid). This was a private bar wedged above the columns, which is the
        // one place you are not looking after scrolling down a long plan.
        <FloatingSelectionBar
          label={`${selected.size} row${selected.size === 1 ? '' : 's'} selected`}
          onClose={() => setSelected(new Set())}
        >
          <FloatingSelectionBar.Button ref={moveRef} onClick={() => setMoveOpen(true)}>
            <FolderInput size={14} aria-hidden /> Move to paycheck
          </FloatingSelectionBar.Button>
          {moveOpen && (
            <ContextMenu
              items={labels.map((label, i) => ({ id: String(i), label }))}
              onSelect={(id) => {
                moveSelected(Number(id))
                setMoveOpen(false)
              }}
              onClose={() => setMoveOpen(false)}
              anchor={moveRef}
            />
          )}
        </FloatingSelectionBar>
      )}

      <div className="planner__columns">
        {draft.paychecks.map((paycheck, pi) => {
          const income = paycheckIncomeCents(doc, pi)
          const colPlanned = paycheckPlannedCents(doc.paychecks[pi])
          const remaining = income - colPlanned
          const overridden = doc.paychecks[pi].income_override_cents !== null
          return (
            <Surface key={paycheck.id} as="section" variant="sunken" className="planner__column">
              <header className="planner__column-head">
                <h3 className="sr-only">{paycheck.label.trim() || `Paycheck ${pi + 1}`}</h3>
                <input
                  data-raw-control="in-place"
                  className="planner__label"
                  aria-label={`Name for paycheck ${pi + 1}`}
                  value={paycheck.label}
                  placeholder={`Paycheck ${pi + 1}`}
                  title="What this paycheck is — the 1st, the 15th, whose it is"
                  onChange={(e) =>
                    update((d) => ({
                      ...d,
                      paychecks: d.paychecks.map((p, i) =>
                        i === pi ? { ...p, label: e.target.value } : p
                      ),
                    }))
                  }
                />
                <span className="planner__count tabular">
                  {paycheck.items.length}
                  <span className="sr-only"> categories</span>
                </span>
                <div
                  className={`planner__income ${overridden ? 'planner__income--overridden' : ''}`}
                >
                  <AmountInput
                    aria-label={`Paycheck ${pi + 1} income`}
                    aria-invalid={Number.isNaN(parseCentsField(paycheck.income)) || undefined}
                    className={inputLook('sm', 'planner__income-input')}
                    value={paycheck.income}
                    onValueChange={(v) =>
                      update((d) => ({
                        ...d,
                        paychecks: d.paychecks.map((p, i) => (i === pi ? { ...p, income: v } : p)),
                      }))
                    }
                    placeholder={centsToInputString(split[pi] ?? 0)}
                  />
                  {overridden && (
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label="Back to the even split"
                      icon={<RotateCcw />}
                      onClick={() =>
                        update((d) => ({
                          ...d,
                          paychecks: d.paychecks.map((p, i) =>
                            i === pi ? { ...p, income: '' } : p
                          ),
                        }))
                      }
                    />
                  )}
                </div>
              </header>

              <dl className="planner__column-foot planner__column-foot--top">
                <div>
                  <dt>Income</dt>
                  <dd className="tabular">{money(income)}</dd>
                </div>
                <div>
                  <dt>Planned</dt>
                  <dd className="tabular">{money(colPlanned)}</dd>
                </div>
                <div className={remaining < 0 ? 'planner__figure--over' : ''}>
                  <dt>Left</dt>
                  <dd className="tabular">{money(remaining)}</dd>
                </div>
              </dl>

              {paycheck.items.length > 0 && (
                <div className="planner__rows">
                  {paycheck.items.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      paycheckIndex={pi}
                      paycheckCount={count}
                      paycheckLabels={labels}
                      selected={selected.has(item.id)}
                      onSelect={(on) =>
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (on) next.add(item.id)
                          else next.delete(item.id)
                          return next
                        })
                      }
                      onChange={(next) =>
                        update((d) => ({
                          ...d,
                          paychecks: d.paychecks.map((p, i) =>
                            i === pi
                              ? {
                                  ...p,
                                  items: p.items.map((x) => (x.id === item.id ? next : x)),
                                }
                              : p
                          ),
                        }))
                      }
                      onRemove={() =>
                        update(
                          (d) => ({
                            ...d,
                            paychecks: d.paychecks.map((p, i) =>
                              i === pi
                                ? { ...p, items: p.items.filter((x) => x.id !== item.id) }
                                : p
                            ),
                          }),
                          { flush: true }
                        )
                      }
                      onMove={(to) =>
                        update(
                          (d) => ({
                            ...d,
                            paychecks: d.paychecks.map((p, i) => {
                              if (i === pi)
                                return { ...p, items: p.items.filter((x) => x.id !== item.id) }
                              if (i === to) return { ...p, items: [...p.items, item] }
                              return p
                            }),
                          }),
                          { flush: true }
                        )
                      }
                    />
                  ))}
                </div>
              )}

              <Button
                variant="link"
                size="sm"
                className="tool__add"
                onClick={() =>
                  update(
                    (d) => ({
                      ...d,
                      paychecks: d.paychecks.map((p, i) =>
                        i === pi ? { ...p, items: [...p.items, blankItem()] } : p
                      ),
                    }),
                    { flush: true }
                  )
                }
              >
                <Plus aria-hidden /> Add a category
              </Button>
            </Surface>
          )
        })}
      </div>

      <ImportPanel
        open={importOpen}
        onClose={() => setImportOpen(false)}
        budgetId={budgetId}
        linkedIds={
          new Set(
            draft.paychecks
              .flatMap((p) => p.items.map((i) => i.categoryId))
              .filter(Boolean) as string[]
          )
        }
        paycheckCount={count}
        onImport={(items, to) =>
          update(
            (d) => ({
              ...d,
              paychecks: d.paychecks.map((p, i) =>
                i === to ? { ...p, items: [...p.items, ...items] } : p
              ),
            }),
            { flush: true }
          )
        }
      />

      <ApplyPanel
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        budgetId={budgetId}
        planId={resolvedId!}
        dirty={dirty}
        flush={saveCurrent}
        saving={savePlan.isPending}
        onApplied={(payload) => {
          setLastSavedJson(baselineJson(payload))
          setDraftState({ planId: resolvedId!, draft: payloadToDraft(payload) })
        }}
      />
    </div>
  )
}

// ── plan tabs ───────────────────────────────────────────────────────────────

function PlanTabs(props: {
  plans: { id: string; name: string }[]
  activeId: string | null
  onSwitch: (id: string) => void
  onCreate: () => void
  onRename: (name: string) => void
  onDuplicate: () => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const active = props.plans.find((p) => p.id === props.activeId)

  return (
    <div className="planner__tabs">
      <Tabs
        label="Plans"
        value={props.activeId ?? ''}
        onValueChange={props.onSwitch}
        options={props.plans.map((p) => ({ value: p.id, label: p.name }))}
        className="planner__plan-tabs"
      />
      {props.plans.length < 20 && (
        <IconButton
          variant="ghost"
          size="sm"
          label="New plan"
          icon={<Plus />}
          onClick={props.onCreate}
        />
      )}
      {active && editing !== null ? (
        // Renaming takes the actions' place, beside the tab it renames.
        <Input
          size="sm"
          className="planner__rename"
          aria-label="Plan name"
          value={editing}
          autoFocus
          onChange={(e) => setEditing(e.target.value)}
          onBlur={() => setEditing(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && editing.trim()) {
              props.onRename(editing.trim())
              setEditing(null)
            }
            if (e.key === 'Escape') setEditing(null)
          }}
        />
      ) : (
        active && (
          <div className="planner__tab-actions">
            <IconButton
              variant="ghost"
              size="sm"
              label={`Rename ${active.name}`}
              icon={<Pencil />}
              onClick={() => setEditing(active.name)}
            />
            <IconButton
              variant="ghost"
              size="sm"
              label={`Duplicate ${active.name}`}
              icon={<Copy />}
              onClick={props.onDuplicate}
            />
            <IconButton
              variant="remove"
              size="sm"
              label={`Delete ${active.name}`}
              icon={<Trash2 />}
              onClick={props.onDelete}
            />
          </div>
        )
      )}
    </div>
  )
}

// ── one row ─────────────────────────────────────────────────────────────────

function ItemRow(props: {
  item: DraftItem
  paycheckIndex: number
  paycheckCount: number
  paycheckLabels: string[]
  selected: boolean
  onSelect: (on: boolean) => void
  onChange: (next: DraftItem) => void
  onRemove: () => void
  onMove: (to: number) => void
}) {
  const { item } = props
  const amountBad = Number.isNaN(parseCentsField(item.amount))
  const dueBad = Number.isNaN(parseDueDayField(item.dueDay))
  return (
    <div className={`planner__row ${props.selected ? 'planner__row--selected' : ''}`}>
      {props.paycheckCount > 1 && (
        <Checkbox
          className="planner__select"
          aria-label={`Select ${item.name || 'this row'}`}
          checked={props.selected}
          onCheckedChange={(on) => props.onSelect(on === true)}
        />
      )}
      <div className="planner__row-name">
        {item.categoryId !== null && (
          <Link2 size={11} aria-label="Linked to a budget category" className="planner__link" />
        )}
        {/* The title is the whole name: a long category is clipped by the
            column, and the plan is where you check you have covered it. */}
        <Input
          size="sm"
          aria-label="Category name"
          value={item.name}
          readOnly={item.categoryId !== null}
          placeholder="Category"
          title={item.name || undefined}
          onChange={(e) => props.onChange({ ...item, name: e.target.value })}
        />
      </div>
      <Input
        size="sm"
        aria-label="Due day of month"
        aria-invalid={dueBad || undefined}
        className="planner__due"
        inputMode="numeric"
        value={item.dueDay}
        placeholder="Due"
        title="Due day of the month, 1–31"
        onChange={(e) => props.onChange({ ...item, dueDay: e.target.value })}
      />
      <AmountInput
        aria-label="Amount"
        aria-invalid={amountBad || undefined}
        className={inputLook('sm', 'planner__amount')}
        value={item.amount}
        placeholder="0.00"
        onValueChange={(v) => props.onChange({ ...item, amount: v })}
      />
      {props.paycheckCount > 1 && (
        <Select
          size="sm"
          aria-label="Move to another paycheck"
          className="planner__move"
          value=""
          onChange={(e) => {
            if (e.target.value !== '') props.onMove(Number(e.target.value))
          }}
        >
          <option value="">⇄</option>
          {Array.from({ length: props.paycheckCount }, (_, i) => i)
            .filter((i) => i !== props.paycheckIndex)
            .map((i) => (
              <option key={i} value={i}>
                To {props.paycheckLabels[i]}
              </option>
            ))}
        </Select>
      )}
      <IconButton
        variant="remove"
        size="sm"
        label={`Remove ${item.name || 'row'}`}
        icon={<X />}
        onClick={props.onRemove}
      />
    </div>
  )
}

// ── apply to budget ─────────────────────────────────────────────────────────

const APPLY_COPY: Record<ApplyEntry['kind'], string> = {
  set_target: 'new monthly target',
  update_target: 'target updated',
  create_category: 'new category in “Planned”',
  skip_existing_type: 'keeps its existing target',
  skip_invalid_link: 'link no longer valid — skipped',
  skip_draft: 'unfinished row — skipped',
}

function ApplyPanel(props: {
  budgetId: string
  planId: string
  dirty: boolean
  saving: boolean
  /** Controlled by the planner, which renders the trigger in its header. */
  open: boolean
  onClose: () => void
  flush: () => void
  onApplied: (payload: Parameters<typeof payloadToDraft>[0]) => void
}) {
  const [preview, setPreview] = useState<ApplyPreview | null>(null)
  const previewMutation = useApplyPreview(props.budgetId)
  const applyMutation = useApplyTargets(props.budgetId)
  const { formatMoney } = useFormatters()

  // A preview of an unsaved draft would describe the wrong document; wait for
  // the in-flight autosave, then ask.
  const pendingRef = useRef(false)
  useEffect(() => {
    if (pendingRef.current && !props.dirty && !props.saving) {
      pendingRef.current = false
      previewMutation.mutate(props.planId, { onSuccess: setPreview })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.dirty, props.saving])

  function openPreview() {
    if (props.dirty || props.saving) {
      pendingRef.current = true
      props.flush()
      return
    }
    previewMutation.mutate(props.planId, { onSuccess: setPreview })
  }

  // Asking for the preview is what "open" means here — there is nothing to
  // show until the server has said what applying would do.
  useEffect(() => {
    if (props.open && preview === null && !previewMutation.isPending && !pendingRef.current) {
      openPreview()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open])

  function close() {
    setPreview(null)
    props.onClose()
  }

  function confirmApply() {
    applyMutation.mutate(props.planId, {
      onSuccess: (result) => {
        props.onApplied(result.plan.payload)
        close()
        const bits = [
          result.targets_set + result.targets_updated > 0
            ? `${result.targets_set + result.targets_updated} target${
                result.targets_set + result.targets_updated === 1 ? '' : 's'
              } set`
            : null,
          result.categories_created > 0
            ? `${result.categories_created} categor${
                result.categories_created === 1 ? 'y' : 'ies'
              } created`
            : null,
        ].filter(Boolean)
        toast.success(bits.length ? bits.join(', ') : 'Nothing to apply')
      },
    })
  }

  const actionable = preview
    ? preview.targets_set + preview.targets_updated + preview.categories_created
    : 0

  if (!props.open) return null
  if (!preview) {
    return (
      <Surface variant="sunken" className="planner__panel">
        <p className="tool__hint">Checking what this plan would change…</p>
      </Surface>
    )
  }

  return (
    <Surface
      variant="sunken"
      className="planner__panel"
      title="What applying this plan does"
      actions={<IconButton variant="ghost" size="sm" label="Close" icon={<X />} onClick={close} />}
    >
      <ul className="planner__apply-list scroll-list">
        {preview.entries.map((entry, i) => (
          <li key={i} className={entry.kind.startsWith('skip') ? 'planner__apply--skip' : ''}>
            <span className="planner__apply-name">{entry.name || '(unnamed row)'}</span>
            <span className="planner__apply-what">
              {APPLY_COPY[entry.kind]}
              {entry.amount !== null && ` — ${formatMoney(entry.amount)}/mo`}
              {entry.existing_target_type && ` (${entry.existing_target_type.replace(/_/g, ' ')})`}
            </span>
          </li>
        ))}
      </ul>
      <div className="planner__panel-actions">
        <Button size="sm" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={actionable === 0 && !applyMutation.isPending}
          busy={applyMutation.isPending}
          onClick={confirmApply}
        >
          <Check aria-hidden /> Apply to budget
        </Button>
      </div>
    </Surface>
  )
}
