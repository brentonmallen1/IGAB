import { useState, useRef, useEffect, useMemo } from 'react'
import { Regex, Sparkles } from 'lucide-react'
import type { PayeeWithCount } from '../../../api/payees'
import { useAIStatus } from '../../../api/ai'
import { apiErrorMessage } from '../../../api/client'
import { useAppStore } from '../../../stores/appStore'
import { Combobox } from '../../common/Combobox/Combobox'
import {
  claimedNames,
  suggestPayeeRegex,
  testPattern,
  unionPatterns,
} from '../../../utils/payeeRegex'
import { dedupeSamples } from '../../../utils/payeeSamples'
import { PatternCandidates, PatternMatchPreview } from '../PatternSuggest/PatternSuggest'
import { patternCandidates } from '../PatternSuggest/patternCandidates'
import { usePatternSuggestion } from '../PatternSuggest/usePatternSuggestion'
import { Dialog } from '../../common/Dialog/Dialog'
import { Banner } from '../../ui'
import './PayeeMergeModal.css'
import { choosablePayees } from '../../../utils/payees'

export interface MergeConfig {
  targetId: string
  addToMappingSamples: boolean
  customName?: string
  matchPattern?: string
}

interface Props {
  payees: PayeeWithCount[]
  /** Full payee list — enables merging the group into a payee outside it. */
  allPayees: PayeeWithCount[]
  /** May reject: the merge writes the survivor's name and pattern first, and
   *  the server can refuse either. The modal stays open and says why. */
  onConfirm: (config: MergeConfig) => void | Promise<void>
  onCancel: () => void
  isPending: boolean
}

type TargetMode = 'member' | 'external' | 'custom'
type PatternAction = 'keep' | 'extend' | 'replace'

function nameList(names: string[], max = 3): string {
  const shown = names.slice(0, max).map((n) => `"${n}"`)
  const rest = names.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ')
}

export function PayeeMergeModal({ payees, allPayees, onConfirm, onCancel, isPending }: Props) {
  const sorted = [...payees].sort((a, b) => b.transaction_count - a.transaction_count)
  const [mode, setMode] = useState<TargetMode>('member')
  const [targetId, setTargetId] = useState(sorted[0]?.id ?? '')
  const [externalId, setExternalId] = useState<string | null>(null)
  const [customName, setCustomName] = useState('')
  const [addToMappingSamples, setAddToMappingSamples] = useState(true)
  const [usePattern, setUsePattern] = useState(false)
  const [patternAction, setPatternAction] = useState<PatternAction>('keep')
  const [pattern, setPattern] = useState('')
  const [confirmError, setConfirmError] = useState<string | null>(null)
  // Set by the first press of Merge. The message below is derived, not
  // stored, so it clears itself the moment the form is put right.
  const [attempted, setAttempted] = useState(false)
  const customInputRef = useRef<HTMLInputElement>(null)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const aiAvailable = useAIStatus().data?.available === true
  const patternSuggestion = usePatternSuggestion(budgetId, setPattern)
  const aiCandidates = patternSuggestion.candidates

  useEffect(() => {
    if (mode === 'custom') customInputRef.current?.focus()
  }, [mode])

  // Payees outside the merge group that can serve as an external target
  // (transfer payees are managed automatically and can't absorb merges).
  const externalOptions = useMemo(() => {
    const groupIds = new Set(payees.map((p) => p.id))
    return choosablePayees(allPayees)
      .filter((p) => !groupIds.has(p.id))
      .map((p) => ({ id: p.id, label: p.name }))
  }, [allPayees, payees])

  // The payee that survives the merge. In custom mode the selected member is
  // renamed; in external mode an existing payee outside the group absorbs all
  // group members.
  const effectiveTarget =
    mode === 'external'
      ? allPayees.find((p) => p.id === externalId)
      : payees.find((p) => p.id === targetId)

  // Every raw name this merge represents: payee names plus their recorded
  // bank-name samples (including the external target's, when one is chosen).
  // Feeds the suggestion, the live match preview, and conflict checks.
  const rawNames = useMemo(() => {
    const pool = mode === 'external' && effectiveTarget ? [...payees, effectiveTarget] : payees
    const names = pool.flatMap((p) => [p.name, ...p.mapping_samples])
    return [...new Set(names.filter(Boolean))]
  }, [payees, mode, effectiveTarget])

  const suggestion = useMemo(() => suggestPayeeRegex(rawNames), [rawNames])
  const candidates = useMemo(
    () => patternCandidates(aiCandidates, suggestion),
    [aiCandidates, suggestion]
  )

  // Pattern reconciliation: when the surviving payee already has a match
  // pattern, the choice is keep it, extend it (union with a new one), or
  // replace it outright.
  const existingPattern = (effectiveTarget?.match_pattern ?? '').trim()
  const existingPatternValid = existingPattern ? testPattern(existingPattern, '') !== null : false
  const hasExistingPattern = existingPattern.length > 0

  const effectiveTargetId = effectiveTarget?.id
  useEffect(() => {
    setPatternAction('keep')
  }, [effectiveTargetId])

  function togglePattern() {
    setUsePattern((on) => {
      if (!on && !pattern && suggestion) setPattern(suggestion)
      return !on
    })
  }

  function choosePatternAction(action: PatternAction) {
    setPatternAction(action)
    if (action !== 'keep' && !pattern && suggestion) setPattern(suggestion)
  }

  const patternEditing = hasExistingPattern ? patternAction !== 'keep' : usePattern
  const trimmedPattern = pattern.trim()
  const extendUnion =
    hasExistingPattern && patternAction === 'extend' && trimmedPattern
      ? unionPatterns(existingPattern, trimmedPattern)
      : null

  // The pattern the surviving payee ends up with (undefined = leave as-is).
  const finalPattern = !patternEditing
    ? undefined
    : patternAction === 'extend' && hasExistingPattern
      ? (extendUnion ?? undefined)
      : trimmedPattern || undefined

  // Preview tests the pattern as it will actually be stored — for Extend
  // that's the union, for Keep the existing one.
  const previewPattern = patternEditing
    ? (finalPattern ?? trimmedPattern)
    : hasExistingPattern
      ? existingPattern
      : ''
  const patternInvalid =
    patternEditing &&
    trimmedPattern.length > 0 &&
    (testPattern(trimmedPattern, '') === null ||
      (patternAction === 'extend' && hasExistingPattern && extendUnion === null))

  const sources = mode === 'external' ? payees : payees.filter((p) => p.id !== targetId)
  const reassignedCount = sources.reduce((sum, p) => sum + p.transaction_count, 0)
  const survivingName =
    mode === 'custom' ? customName.trim() || '…' : (effectiveTarget?.name ?? '…')

  // Names the surviving payee absorbs into its fuzzy match list — in custom
  // mode the renamed payee's old name becomes a sample too.
  const sampleSources = mode === 'custom' ? payees : sources
  const previewMappings: string[] = addToMappingSamples
    ? dedupeSamples([
        ...(mode === 'custom' ? [] : (effectiveTarget?.mapping_samples ?? [])),
        ...sampleSources.map((p) => p.name),
        ...sampleSources.flatMap((p) => p.mapping_samples),
      ])
    : mode === 'custom'
      ? []
      : (effectiveTarget?.mapping_samples ?? [])

  // Payees uninvolved in this merge — the ones a pattern must not claim.
  const others = useMemo(() => {
    const groupIds = new Set(payees.map((p) => p.id))
    return choosablePayees(allPayees).filter(
      (p) => !groupIds.has(p.id) && p.id !== effectiveTargetId
    )
  }, [allPayees, payees, effectiveTargetId])

  // Non-blocking conflict checks against those payees: does our final pattern
  // claim their names, or do their patterns claim the names we're absorbing?
  const conflictWarnings = useMemo(() => {
    const warnings: string[] = []

    if (finalPattern) {
      const claimed = claimedNames(finalPattern, others)
      if (claimed.length > 0) {
        warnings.push(
          `This pattern also matches ${nameList(claimed)} — imports for those names could map here instead.`
        )
      }
    }

    const rivals = others.filter((p) => {
      const pp = (p.match_pattern ?? '').trim()
      if (!pp || testPattern(pp, '') === null) return false
      return rawNames.some((n) => testPattern(pp, n) === true)
    })
    if (rivals.length > 0) {
      warnings.push(
        `${nameList(rivals.map((p) => p.name))} ${rivals.length === 1 ? 'has a pattern' : 'have patterns'} that also match the absorbed names — on import, the longest matching pattern wins.`
      )
    }
    return warnings
  }, [others, finalPattern, rawNames])

  // What Merge is waiting for, or null. Merge stays enabled like every
  // dialog's primary and says this on press: a disabled button with an
  // invalid pattern three sections up gave no hint which part was wrong.
  const blocker =
    mode === 'custom' && !customName.trim()
      ? 'Enter the new name'
      : mode === 'external' && !effectiveTarget
        ? 'Choose the payee to merge into'
        : !effectiveTarget
          ? 'Choose the name to keep'
          : patternInvalid
            ? 'Fix the match pattern, or turn it off'
            : patternEditing && !trimmedPattern
              ? 'Enter a match pattern, or turn it off'
              : null

  async function handleConfirm() {
    setAttempted(true)
    setConfirmError(null)
    if (blocker || !effectiveTarget) return
    const config: MergeConfig = {
      targetId: effectiveTarget.id,
      addToMappingSamples,
      matchPattern: finalPattern,
    }
    if (mode === 'custom') config.customName = customName.trim()
    try {
      await onConfirm(config)
    } catch (err) {
      // Unawaited, a refusal went nowhere: the modal stayed open with Merge
      // looking as if it had not been pressed.
      setConfirmError(apiErrorMessage(err, 'Could not merge these payees'))
    }
  }

  return (
    <Dialog
      title={`Merge ${payees.length} payees`}
      onClose={onCancel}
      historyKey="payee-merge"
      className="pmerge-modal"
      footer={
        <div className="dialog-actions">
          {attempted && (blocker ?? confirmError) && (
            <span className="dialog-form__error" role="alert">
              {blocker ?? confirmError}
            </span>
          )}
          <div className="dialog-actions__end">
            <button
              type="button"
              className="dialog-btn dialog-btn--secondary"
              onClick={onCancel}
              disabled={isPending}
            >
              Cancel
            </button>
            <button
              type="button"
              className="dialog-btn dialog-btn--primary"
              onClick={() => void handleConfirm()}
              disabled={isPending}
            >
              {isPending ? 'Merging…' : `Merge ${payees.length} payees`}
            </button>
          </div>
        </div>
      }
    >
      <div className="pmerge-modal__body">
        <p id="pmerge-keep-label" className="pmerge-section-label">
          Keep this name
        </p>
        <div className="pmerge-options" role="radiogroup" aria-labelledby="pmerge-keep-label">
          {/* Only the candidate names scroll; the "existing payee" and
                "custom name" choices stay in reach however many were selected. */}
          <div className="pmerge-options__names scroll-list">
            {sorted.map((p) => (
              <label
                key={p.id}
                className={`pmerge-option ${mode === 'member' && targetId === p.id ? 'pmerge-option--selected' : ''}`}
              >
                <input
                  type="radio"
                  name="target"
                  value={p.id}
                  checked={mode === 'member' && targetId === p.id}
                  onChange={() => {
                    setTargetId(p.id)
                    setMode('member')
                  }}
                />
                <span className="pmerge-option__name">{p.name}</span>
                <span className="pmerge-option__count">{p.transaction_count} txn</span>
              </label>
            ))}
          </div>
          <label
            className={`pmerge-option pmerge-option--custom ${mode === 'external' ? 'pmerge-option--selected' : ''}`}
          >
            <input
              type="radio"
              name="target"
              value="__external__"
              checked={mode === 'external'}
              onChange={() => setMode('external')}
            />
            {mode === 'external' ? (
              <Combobox
                className="pmerge-external-combobox"
                value={externalId}
                options={externalOptions}
                onChange={setExternalId}
                placeholder="Search payees…"
                autoFocus
                aria-label="Merge into an existing payee"
              />
            ) : (
              <span className="pmerge-option__name pmerge-option__name--placeholder">
                Merge into an existing payee…
              </span>
            )}
          </label>
          <label
            className={`pmerge-option pmerge-option--custom ${mode === 'custom' ? 'pmerge-option--selected' : ''}`}
          >
            <input
              type="radio"
              name="target"
              value="__custom__"
              checked={mode === 'custom'}
              onChange={() => setMode('custom')}
            />
            {mode === 'custom' ? (
              <input
                ref={customInputRef}
                className="pmerge-custom-input"
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Enter a new name…"
                aria-label="New name"
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span className="pmerge-option__name pmerge-option__name--placeholder">
                Enter a custom name…
              </span>
            )}
          </label>
        </div>

        <div className="pmerge-divider" />

        <label className="dialog-form__field dialog-form__field--inline">
          <input
            type="checkbox"
            checked={addToMappingSamples}
            onChange={(e) => setAddToMappingSamples(e.target.checked)}
          />
          <span>Add absorbed names to fuzzy match list</span>
        </label>
        <p className="dialog-form__hint">
          Future imports with these names will automatically match the surviving payee.
        </p>

        {addToMappingSamples && (
          <div className="pmerge-preview scroll-list">
            <span className="pmerge-preview__label">Match samples after merge:</span>
            <span className="pmerge-preview__value">
              {previewMappings.length > 0 ? previewMappings.join(' · ') : <em>none</em>}
            </span>
          </div>
        )}

        {hasExistingPattern ? (
          <>
            <span className="pmerge-checkbox-row__text pmerge-pattern-heading">
              <Regex size={13} aria-hidden />
              Match pattern (regex)
            </span>
            <p className="dialog-form__hint">
              <strong>{effectiveTarget?.name}</strong> already has a pattern:{' '}
              <code className="pmerge-existing-pattern">{existingPattern}</code>
            </p>
            <div
              className="pmerge-pattern-actions"
              role="radiogroup"
              aria-label="Pattern reconciliation"
            >
              <label className="pmerge-pattern-action">
                <input
                  type="radio"
                  name="pattern-action"
                  checked={patternAction === 'keep'}
                  onChange={() => choosePatternAction('keep')}
                />
                <span>Keep</span>
              </label>
              <label
                className={`pmerge-pattern-action ${!existingPatternValid ? 'pmerge-pattern-action--disabled' : ''}`}
              >
                <input
                  type="radio"
                  name="pattern-action"
                  checked={patternAction === 'extend'}
                  onChange={() => choosePatternAction('extend')}
                  disabled={!existingPatternValid}
                />
                <span>Extend</span>
              </label>
              <label className="pmerge-pattern-action">
                <input
                  type="radio"
                  name="pattern-action"
                  checked={patternAction === 'replace'}
                  onChange={() => choosePatternAction('replace')}
                />
                <span>Replace</span>
              </label>
            </div>
            {!existingPatternValid && (
              <p className="dialog-form__hint">
                The stored pattern isn't a valid regex, so it can't be extended — keep it or replace
                it.
              </p>
            )}
            {patternAction === 'extend' && (
              <p className="dialog-form__hint">
                The new pattern is combined with the existing one — names matching either will map
                to the surviving payee.
              </p>
            )}
          </>
        ) : (
          <>
            <label className="dialog-form__field dialog-form__field--inline">
              <input type="checkbox" checked={usePattern} onChange={togglePattern} />
              <span className="pmerge-checkbox-row__text">
                <Regex size={13} aria-hidden />
                Set a match pattern (regex)
              </span>
            </label>
            <p className="dialog-form__hint">
              Incoming transactions whose payee matches this pattern map to the surviving payee —
              useful when banks append random codes. Case-insensitive.
            </p>
          </>
        )}

        {(patternEditing || (hasExistingPattern && existingPatternValid)) && (
          <div className="pmerge-pattern">
            {patternEditing && (
              <div className="pmerge-pattern__input-row">
                <input
                  className="pmerge-pattern__input"
                  type="text"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder={'e.g. ^ACH DEPOSIT PAYROLL'}
                  spellCheck={false}
                  aria-label={
                    patternAction === 'extend' && hasExistingPattern
                      ? 'Pattern to add'
                      : 'Match pattern'
                  }
                  aria-invalid={patternInvalid}
                />
                {aiAvailable && (
                  <button
                    type="button"
                    className="pmerge-pattern__suggest pmerge-pattern__suggest--ai"
                    onClick={() => void patternSuggestion.suggest(rawNames)}
                    disabled={patternSuggestion.isPending}
                    title="Ask the AI for patterns generalizing these names"
                  >
                    <Sparkles size={12} aria-hidden />
                    {patternSuggestion.isPending ? 'Asking…' : 'AI'}
                  </button>
                )}
              </div>
            )}
            {patternEditing && (
              <PatternCandidates
                candidates={candidates}
                value={trimmedPattern}
                names={rawNames}
                others={others}
                onPick={setPattern}
              />
            )}
            {patternInvalid ? (
              <p className="dialog-form__error">Invalid regular expression</p>
            ) : patternEditing && candidates.length === 0 && !trimmedPattern ? (
              <p className="dialog-form__hint">
                These names share no obvious structure — write a pattern by hand
                {aiAvailable ? ', or ask the AI,' : ''} if you still want one.
              </p>
            ) : (
              previewPattern && <PatternMatchPreview pattern={previewPattern} names={rawNames} />
            )}
          </div>
        )}

        {conflictWarnings.length > 0 && (
          <Banner tone="warning">
            {conflictWarnings.length === 1 ? (
              conflictWarnings[0]
            ) : (
              <ul className="pmerge-warnings">
                {conflictWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
          </Banner>
        )}

        <div className="pmerge-summary">
          <span className="pmerge-summary__surviving">
            Surviving: <strong>{survivingName}</strong>
          </span>
          {mode === 'custom' && effectiveTarget && customName.trim() && (
            <span className="pmerge-summary__detail">
              "{effectiveTarget.name}" will be renamed to "{customName.trim()}"
            </span>
          )}
          {mode === 'external' && effectiveTarget && (
            <span className="pmerge-summary__detail">
              All {payees.length} selected payees merge into this existing payee
            </span>
          )}
          <span className="pmerge-summary__detail">
            {sources.length} payee{sources.length !== 1 ? 's' : ''} absorbed · {reassignedCount}{' '}
            transaction{reassignedCount !== 1 ? 's' : ''} reassigned
          </span>
        </div>
      </div>
    </Dialog>
  )
}
