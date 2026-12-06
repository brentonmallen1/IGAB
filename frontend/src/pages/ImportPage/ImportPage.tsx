import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAppStore } from '../../stores/appStore'
import { useAccounts } from '../../api/accounts'
import { importCsv, type CsvImportResult } from '../../api/imports'
import { invalidateAfterImport } from '../../api/invalidateAfterImport'
import { useUndoToast } from '../../utils/toastUndo'
import { resultMessage } from '../../utils/csvImportOutcome'
import './ImportPage.css'
import { Surface } from '../../components/common/Surface'
import { Button, Field, Input, Select } from '../../components/ui'

export function ImportPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const qc = useQueryClient()
  const { data: accounts = [] } = useAccounts(budgetId)
  const notify = useUndoToast()

  const csvFileRef = useRef<HTMLInputElement>(null)
  const [csvAccountId, setCsvAccountId] = useState('')
  const [csvLoading, setCsvLoading] = useState(false)
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null)
  const [csvError, setCsvError] = useState<string | null>(null)

  async function handleCsvImport(e: React.FormEvent) {
    e.preventDefault()
    const file = csvFileRef.current?.files?.[0]
    if (!file || !budgetId || !csvAccountId) return

    setCsvLoading(true)
    setCsvResult(null)
    setCsvError(null)
    try {
      const result = await importCsv(budgetId, csvAccountId, file)
      setCsvResult(result)
      if (csvFileRef.current) csvFileRef.current.value = ''
      // A batch whenever anything changed — rows written or rows cleared.
      if (result.batch_id) notify(resultMessage(result), { batch: result.batch_id })
      invalidateAfterImport(qc, budgetId)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Import failed'
      setCsvError(msg)
    } finally {
      setCsvLoading(false)
    }
  }

  if (!budgetId) {
    return (
      <div className="import-page">
        <p style={{ color: 'var(--text-muted)', fontSize: 'var(--font-size-sm)' }}>
          Select or create a budget before importing.
        </p>
      </div>
    )
  }

  return (
    <div className="import-page">
      <Surface
        className="import-card"
        header={
          <div>
            <span className="section-label surface__title">Import Transactions</span>
            <div className="import-card__subtitle">
              Import transactions from a bank export CSV file
            </div>
          </div>
        }
      >
        <form className="import-card__body" onSubmit={handleCsvImport}>
          <Field label="Account">
            <Select value={csvAccountId} onChange={(e) => setCsvAccountId(e.target.value)} required>
              <option value="">Select account…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="CSV file">
            <Input ref={csvFileRef} type="file" accept=".csv,text/csv" required />
          </Field>
          <div className="import-card__footer">
            <Button type="submit" variant="primary" busy={csvLoading}>
              Import CSV
            </Button>
            {csvResult && (
              <div className="import-result import-result--success">
                {resultMessage(csvResult)}
                {csvResult.skipped ? `, ${csvResult.skipped} skipped` : ''}
              </div>
            )}
            {csvError && <div className="import-result import-result--error">{csvError}</div>}
          </div>
        </form>
      </Surface>
    </div>
  )
}
