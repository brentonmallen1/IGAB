import { useMemo } from 'react'
import { useAccountTypes } from '../../../api/accountTypes'
import {
  useExplainMove,
  type CategoryKind,
  type MoneyRulesResponse,
  type MoveExplanation,
  SAVINGS_MODE_KIND,
} from '../../../api/moneyRules'
import { BUILTIN_ACCOUNT_TYPES } from '../../../constants/accountTypes'
import { useFormatters } from '../../../hooks/useFormatters'
import { useAppStore } from '../../../stores/appStore'
import { isTrackedAsset } from '../../../utils/accountKinds'
import { budgetEffectLines } from '../../../utils/moneyMoves'
import { systemTagName } from '../../settings/TagsPanel/systemTagHelp'
import { GuideTabLink } from '../GuideTabLink'
import { CheckboxField, Field, SegmentedControl, Select } from '../../ui'
import { ClassChip } from './ClassChip'
import {
  EXPLORER_AMOUNT,
  explorerRequest,
  sideForType,
  type ExplorerState,
  type SideState,
  type TypeFacts,
} from './explorerMove'
import { familyList, figureLines, heldLine, netWorthLine, signedMoney } from './moveAnswer'
import './MoneyExplorer.css'

const CATEGORY_OPTIONS: { value: CategoryKind; label: string }[] = [
  { value: 'none', label: 'No category' },
  { value: 'ordinary', label: 'An ordinary category' },
  {
    value: 'savings_kept',
    label: `A ${systemTagName('savings')} category — counts while it’s in the budget`,
  },
  {
    value: 'savings_sent',
    label: `A ${systemTagName('savings')} category — counts when it leaves the budget`,
  },
  { value: 'debt_principal', label: `A category tagged ${systemTagName('debt_principal')}` },
  { value: 'income', label: 'Your income group (Ready to Assign)' },
]

const SAVINGS_KINDS: readonly CategoryKind[] = Object.values(SAVINGS_MODE_KIND)

interface Props {
  state: ExplorerState
  onChange: (next: ExplorerState) => void
  families: MoneyRulesResponse['report_families']
}

/** Move $1,000 and see what it counts as — every answer served by the rules
 * the reports run (`POST guide/money-moves/explain`). */
export function MoneyExplorer({ state, onChange, families }: Props) {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: registry } = useAccountTypes(budgetId)
  const types: TypeFacts[] = registry ?? BUILTIN_ACCOUNT_TYPES
  const { formatMoney } = useFormatters()

  const request = useMemo(() => explorerRequest(state, types), [state, types])
  const { data, isFetching, isError, isPlaceholderData } = useExplainMove(budgetId, request)
  // Read only from an answer to THESE controls: the previous answer, kept on
  // screen while the next loads, may be about a pair that could carry one.
  const categoryBlocked = !isPlaceholderData && data?.category_role === null

  const labelOf = (key: string) => types.find((t) => t.key === key)?.label ?? key

  return (
    <div className="calc money-explorer">
      <div className="money-explorer__controls">
        <SegmentedControl
          label="Kind of move"
          className="money-explorer__kind"
          value={state.kind}
          onValueChange={(kind) => onChange({ ...state, kind })}
          options={[
            { value: 'transfer', label: 'Transfer between accounts' },
            { value: 'transaction', label: 'Money in or out' },
          ]}
        />

        <div className="tool__grid">
          <Side
            title={state.kind === 'transfer' ? 'From' : 'Account'}
            side={state.from}
            types={types}
            onChange={(from) => onChange({ ...state, from })}
          />
          {state.kind === 'transfer' ? (
            <Side
              title="To"
              side={state.to}
              types={types}
              onChange={(to) => onChange({ ...state, to })}
            />
          ) : (
            <Field label="Direction">
              <Select
                value={state.direction}
                onChange={(e) =>
                  onChange({ ...state, direction: e.target.value as ExplorerState['direction'] })
                }
              >
                <option value="in">Money in</option>
                <option value="out">Money out</option>
              </Select>
            </Field>
          )}
          <Field
            label="Category"
            hint={
              categoryBlocked ? (
                'Neither side can hold a category: only a budget account’s row can, and on a transfer only when the other account is off budget.'
              ) : SAVINGS_KINDS.includes(state.category) ? (
                <GuideTabLink tab="aside" anchor="savings-modes">
                  In the budget or leaving it?
                </GuideTabLink>
              ) : undefined
            }
          >
            <Select
              value={categoryBlocked ? 'none' : state.category}
              disabled={categoryBlocked}
              onChange={(e) => onChange({ ...state, category: e.target.value as CategoryKind })}
            >
              {CATEGORY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      {isError ? (
        <p className="money-explorer__status">The answer could not be loaded.</p>
      ) : !data ? (
        <p className="money-explorer__status">Working it out…</p>
      ) : (
        <Answer
          data={data}
          stale={isFetching}
          amount={formatMoney(EXPLORER_AMOUNT)}
          legLabel={(role) =>
            role === 'to' ? labelOf(state.to.typeKey) : labelOf(state.from.typeKey)
          }
          families={families}
        />
      )}
    </div>
  )
}

function Side({
  title,
  side,
  types,
  onChange,
}: {
  title: string
  side: SideState
  types: TypeFacts[]
  onChange: (next: SideState) => void
}) {
  const type = types.find((t) => t.key === side.typeKey)
  const tracked =
    type && isTrackedAsset({ on_budget: side.onBudget, classification: type.classification })
  return (
    <Field group label={title}>
      <div className="money-explorer__side">
        <Select
          aria-label={`${title} account type`}
          value={side.typeKey}
          onChange={(e) => {
            const next = types.find((t) => t.key === e.target.value)
            if (next) onChange(sideForType(next))
          }}
        >
          {types.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </Select>
        <CheckboxField
          label="On budget"
          checked={side.onBudget}
          onCheckedChange={(onBudget) => onChange({ ...side, onBudget })}
        />
        {tracked && (
          <CheckboxField
            label="Counts as savings"
            checked={side.countsAsSavings}
            onCheckedChange={(countsAsSavings) => onChange({ ...side, countsAsSavings })}
          />
        )}
      </div>
    </Field>
  )
}

function Answer({
  data,
  stale,
  amount,
  legLabel,
  families,
}: {
  data: MoveExplanation
  stale: boolean
  amount: string
  legLabel: (role: MoveExplanation['legs'][number]['role']) => string
  families: MoneyRulesResponse['report_families']
}) {
  const { formatMoney } = useFormatters()
  const figures = figureLines(data.figures)
  const held = heldLine(data, formatMoney)
  return (
    <div
      className={`tool__results money-explorer__answer ${stale ? 'tool__results--stale' : ''}`}
      aria-live="polite"
    >
      <h4 className="money-explorer__heading">Moving {amount}</h4>
      <ul className="money-explorer__legs">
        {data.legs.map((leg) => (
          <li key={leg.role} className="money-explorer__leg surface surface--sunken">
            <div className="money-explorer__leg-head">
              <span className="money-explorer__leg-name">
                {legLabel(leg.role)}
                <span className="money-explorer__leg-side">
                  {leg.on_budget ? 'on budget' : 'off budget'}
                </span>
              </span>
              <ClassChip cls={leg.cls} label={leg.class_label} />
            </div>
            <p className="money-explorer__why">Because {leg.reason_text}.</p>
            <p className="money-explorer__counted">
              {leg.counted_in.length > 0
                ? `Counted in: ${familyList(leg.counted_in, families)}`
                : leg.on_budget
                  ? 'Not counted in income, spending or the savings rate'
                  : 'Off budget, so no report counts this side'}
            </p>
            {leg.planned_spend_by_tag && (
              <p className="money-explorer__counted">
                Plan vs Spent still counts it as spent from the category.
              </p>
            )}
          </li>
        ))}
      </ul>

      <dl className="money-explorer__effects">
        <div>
          <dt>Budget</dt>
          <dd>{budgetEffectLines(data.budget_terms, formatMoney).join('. ')}</dd>
        </div>
        <div>
          <dt>Reports</dt>
          <dd>
            {figures.length === 0
              ? 'No income, spending or saving'
              : figures.map((f) => `${f.label} ${signedMoney(f.value, formatMoney)}`).join(' · ')}
          </dd>
        </div>
        {held && (
          <div>
            <dt>Savings</dt>
            <dd>
              {held}. Saved is what moved to savings plus what the envelope holds.{' '}
              <GuideTabLink tab="aside" anchor="savings-modes">
                How in-the-budget savings count
              </GuideTabLink>
            </dd>
          </div>
        )}
        <div>
          <dt>Net worth</dt>
          <dd>{netWorthLine(data, formatMoney)}</dd>
        </div>
      </dl>
      <p className="money-explorer__assumption">{data.assumption}</p>
    </div>
  )
}
