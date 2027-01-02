import { MyAccountSettings } from '../../components/settings/MyAccountSettings'
import { useSimpleFINConfig, useSimpleFINConnections } from '../../api/simplefin'
import { usePropertySettings } from '../../api/propertyValues'
import { PropertyValuesPanel } from '../../components/settings/PropertyValuesPanel/PropertyValuesPanel'
import { VehicleValuesPanel } from '../../components/settings/VehicleValuesPanel/VehicleValuesPanel'
import { checksHint } from '../../components/settings/valueChecks/valueChecksView'
import { useVehicleSettings } from '../../api/vehicleValues'
import { SimpleFINPanel } from '../../components/settings/SimpleFINPanel/SimpleFINPanel'
import { userLabel } from '../../utils/userLabel'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  useAppStore,
  THEMES,
  FONT_SCALES,
  getPaletteForTheme,
  type Theme,
  type FontScale,
} from '../../stores/appStore'
import { MAX_FUNDING_DAY } from '../../utils/targets'
import {
  TARGET_COVER_MODE_COPY,
  TARGET_COVER_MODES,
  type TargetCoverMode,
} from '../../utils/targetCover'
import {
  useAccounts,
  useCreateAccount,
  useUpdateAccount,
  useDeleteAccount,
} from '../../api/accounts'
import { useGuideOverview, useSetGuidePreferences } from '../../api/guide'
import { useLiabilities } from '../../api/liabilities'
import { confirmAccountDeletion } from '../../utils/confirmAccountDeletion'
import {
  useBudgetHistory,
  useBudgets,
  useSetBudgetHistory,
  useUpdateBudget,
} from '../../api/budgets'
import { AccountSettingsModal } from '../../components/accounts/AccountSettingsModal'
import { AccountTypeInfoModal } from '../../components/accounts/AccountTypeInfoModal'
import { ArrowRight, HelpCircle } from 'lucide-react'
import { IntegrityPanel } from '../../components/settings/IntegrityPanel/IntegrityPanel'
import { ApiKeysPanel } from '../../components/settings/ApiKeysPanel/ApiKeysPanel'
import { BudgetSnapshotsPanel } from '../../components/settings/BudgetSnapshotsPanel/BudgetSnapshotsPanel'
import { SETTINGS_PAGES, visibleSettingsSections, type SettingsSectionId } from './settingsSections'
import {
  SettingsShell,
  type SectionPanel,
} from '../../components/settings/SettingsShell/SettingsShell'
import { TagsPanel } from '../../components/settings/TagsPanel'
import { WishlistCoolOffSetting } from '../../components/settings/WishlistCoolOffSetting'
import { SystemTagsHelp } from '../../components/settings/TagsPanel/SystemTagsHelp'
import { ViewportPanel } from '../../components/settings/ViewportPanel/ViewportPanel'
import { SettingsToggle } from '../../components/settings/SettingsToggle/SettingsToggle'
import { ImportReviewButton } from '../../components/imports/ImportReviewDialog/ImportReviewButton'
import { formatMoneyWithOptions } from '../../utils/money'
import { formatDateWithOptions, formatMonth, formatTimeWithOptions } from '../../utils/dates'
import { useFormatters } from '../../hooks/useFormatters'
import { historyModeToggleOutcome } from '../../utils/historyModeToggle'
import { useUIStore } from '../../stores/uiStore'
import { useShallow } from 'zustand/react/shallow'
import { registerToggles } from '../../components/transactions/TransactionTable/registerToggles'
import { BudgetColorsPicker } from '../../components/settings/BudgetColorsPicker/BudgetColorsPicker'
import { BUDGET_COLOR_MODE_COPY } from '../../utils/figureTone'
import { changePassword, useCurrentUser, useLogout } from '../../api/auth'
import { apiErrorMessage } from '../../api/client'
import { useUsers } from '../../api/users'
import type { NumberFormat, DateFormat, TimeFormat } from '../../types'
import { useAccountTypes } from '../../api/accountTypes'
import { BUILTIN_ACCOUNT_TYPES } from '../../constants/accountTypes'
import './SettingsPage.css'
import { confirmAsync } from '../../stores/confirmStore'
import { useTags } from '../../api/tags'
import { useApiKeys } from '../../api/apiKeys'
import { useBudgetSnapshots } from '../../api/budgetSnapshots'
import { ageLabel } from '../../utils/age'
import { Button, Field, Input, Select } from '../../components/ui'

const NUMBER_FORMATS: { value: NumberFormat; label: string; example: string }[] = [
  { value: 'comma_dot', label: 'US/UK', example: '1,234.56' },
  { value: 'dot_comma', label: 'European', example: '1.234,56' },
  { value: 'space_comma', label: 'French', example: '1 234,56' },
]

const DATE_FORMATS: { value: DateFormat; label: string; example: string }[] = [
  { value: 'mdy', label: 'US (M/D/Y)', example: 'Jan 15, 2024' },
  { value: 'dmy', label: 'European (D/M/Y)', example: '15 Jan 2024' },
  { value: 'ymd', label: 'ISO (Y-M-D)', example: '2024-01-15' },
]

const TIME_FORMATS: { value: TimeFormat; label: string; example: string }[] = [
  { value: '12h', label: '12-hour', example: '3:45 PM' },
  { value: '24h', label: '24-hour', example: '15:45' },
]

const CURRENCIES: { value: string; label: string; symbol: string }[] = [
  { value: 'USD', label: 'US Dollar', symbol: '$' },
  { value: 'EUR', label: 'Euro', symbol: '€' },
  { value: 'GBP', label: 'British Pound', symbol: '£' },
  { value: 'CAD', label: 'Canadian Dollar', symbol: 'CA$' },
  { value: 'AUD', label: 'Australian Dollar', symbol: 'A$' },
  { value: 'JPY', label: 'Japanese Yen', symbol: '¥' },
  { value: 'CHF', label: 'Swiss Franc', symbol: 'CHF' },
  { value: 'SEK', label: 'Swedish Krona', symbol: 'kr' },
  { value: 'NOK', label: 'Norwegian Krone', symbol: 'kr' },
  { value: 'DKK', label: 'Danish Krone', symbol: 'kr' },
  { value: 'PLN', label: 'Polish Zloty', symbol: 'zł' },
  { value: 'CZK', label: 'Czech Koruna', symbol: 'Kč' },
  { value: 'INR', label: 'Indian Rupee', symbol: '₹' },
  { value: 'CNY', label: 'Chinese Yuan', symbol: '¥' },
  { value: 'KRW', label: 'South Korean Won', symbol: '₩' },
  { value: 'BRL', label: 'Brazilian Real', symbol: 'R$' },
  { value: 'MXN', label: 'Mexican Peso', symbol: 'MX$' },
]

export function SettingsPage() {
  const { formatMoney } = useFormatters()
  const theme = useAppStore((s) => s.theme)
  const setTheme = useAppStore((s) => s.setTheme)
  const fontScale = useAppStore((s) => s.fontScale)
  const setFontScale = useAppStore((s) => s.setFontScale)
  const budgetColors = useAppStore((s) => s.budgetColors)
  const setBudgetColors = useAppStore((s) => s.setBudgetColors)
  const cardOverspendTone = useAppStore((s) => s.cardOverspendTone)
  const setCardOverspendTone = useAppStore((s) => s.setCardOverspendTone)
  const targetCoverMode = useAppStore((s) => s.targetCoverMode)
  const setTargetCoverMode = useAppStore((s) => s.setTargetCoverMode)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const autoOpenLastBudget = useAppStore((s) => s.autoOpenLastBudget)
  const setAutoOpenLastBudget = useAppStore((s) => s.setAutoOpenLastBudget)
  const locationEnabled = useAppStore((s) => s.locationEnabled)
  const setLocationEnabled = useAppStore((s) => s.setLocationEnabled)

  const { data: budgets } = useBudgets()
  const { data: accounts } = useAccounts(budgetId)
  const { data: typeRows } = useAccountTypes(budgetId)
  const typeOptions = typeRows ?? BUILTIN_ACCOUNT_TYPES
  const createAccount = useCreateAccount(budgetId ?? '')
  const updateAccount = useUpdateAccount(budgetId ?? '')
  const deleteAccount = useDeleteAccount(budgetId ?? '')
  const { data: liabilities = [] } = useLiabilities(budgetId)
  const updateBudget = useUpdateBudget()

  const activeModal = useUIStore((s) => s.activeModal)
  // The register's own toggles (registerToggles.ts), so the toolbar, the
  // phone's Tools sheet and this page cannot name or describe them apart.
  const registerToggleState = useUIStore(
    useShallow((s) => ({
      showSplitLines: s.showSplitLines,
      setShowSplitLines: s.setShowSplitLines,
      showRunningBalance: s.showRunningBalance,
      setShowRunningBalance: s.setShowRunningBalance,
    }))
  )
  const showOverspentLastMonth = useUIStore((s) => s.showOverspentLastMonth)
  const setShowOverspentLastMonth = useUIStore((s) => s.setShowOverspentLastMonth)
  const openModal = useUIStore((s) => s.openModal)
  const closeModal = useUIStore((s) => s.closeModal)

  async function handleDeleteAccount(id: string) {
    const account = accounts?.find((a) => a.id === id)
    if (!account) return
    const choice = await confirmAccountDeletion(account, liabilities)
    if (!choice.proceed) return
    try {
      await deleteAccount.mutateAsync({ accountId: id, liability: choice.liability })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Could not delete the account'))
    }
  }

  async function handleToggleClose(id: string, isClosed: boolean) {
    try {
      await updateAccount.mutateAsync({ id, is_closed: !isClosed })
    } catch (err: unknown) {
      toast.error(
        apiErrorMessage(
          err,
          isClosed ? 'Could not reopen the account' : 'Could not close the account'
        )
      )
    }
  }

  const [newAccName, setNewAccName] = useState('')
  const [newAccType, setNewAccType] = useState('checking')
  const [showTypeInfo, setShowTypeInfo] = useState(false)

  async function handleAddAccount(e: React.FormEvent) {
    e.preventDefault()
    if (!newAccName.trim() || !budgetId) return
    try {
      await createAccount.mutateAsync({ name: newAccName.trim(), account_type: newAccType })
    } catch (err: unknown) {
      // The server's message is the useful one — a name collision names the
      // problem exactly. Swallowing it left the form looking inert.
      toast.error(apiErrorMessage(err, 'Could not create the account'))
      return
    }
    setNewAccName('')
  }

  const handleLogout = useLogout()
  const { data: me } = useCurrentUser()

  const currentBudget = budgets?.find((b) => b.id === budgetId)
  // Only an imported budget has history to re-derive (`import_month` null
  // otherwise), so the switch shows only there.
  const { data: history } = useBudgetHistory(budgetId)
  const setHistory = useSetBudgetHistory(budgetId)
  async function handleHistoryToggle(editable: boolean) {
    if (!history?.import_month) return
    const mode = await historyModeToggleOutcome(editable, {
      confirm: confirmAsync,
      importMonth: formatMonth(history.import_month),
      keepsHistory: history.keeps_history,
    })
    if (mode) setHistory.mutate(mode)
  }

  const guideOverview = useGuideOverview(budgetId)
  const setGuidePrefs = useSetGuidePreferences(budgetId ?? '')
  // Both default on; the server is the source of truth once it answers.
  const guidePrefs = guideOverview.data?.preferences ?? {
    personalization: true,
    checkup: true,
    wishlist: true,
  }

  // The list itself lives in settingsSections.ts, because the command palette
  // builds a row per section from the same array and the same gates — and
  // because it also decides which sections belong to System instead.
  const { data: sfConfig } = useSimpleFINConfig()
  const { data: bankConnections } = useSimpleFINConnections(budgetId)
  const { data: propertySettings } = usePropertySettings(budgetId)
  const { data: vehicleSettings } = useVehicleSettings(budgetId)
  const sections = visibleSettingsSections({
    budgetId,
    isAdmin: !!me?.is_admin,
    page: 'settings',
    warnings:
      sfConfig && !sfConfig.configured ? { simplefin: 'Bank sync is not configured' } : undefined,
  })

  // A fact per section for the nav, so a section can be judged before it is
  // opened. Only what the page already knows or can ask for cheaply.
  const { data: tags } = useTags(budgetId)
  const { data: apiKeys } = useApiKeys()
  const { data: snapshots } = useBudgetSnapshots(budgetId)
  const openAccounts = accounts?.filter((a) => !a.is_closed).length
  const activeKeys = apiKeys?.filter((k) => !k.revoked_at).length
  const newestSnapshot = snapshots?.reduce<string | null>(
    (best, f) => (best && best > f.modified_at ? best : f.modified_at),
    null
  )
  const hints: Partial<Record<SettingsSectionId, ReactNode>> = {
    appearance: getPaletteForTheme(theme).label,
    display: BUDGET_COLOR_MODE_COPY[budgetColors].label,
    account: me && userLabel(me),
    budget: currentBudget?.name,
    accounts: openAccounts,
    tags: tags?.length,
    'api-keys':
      activeKeys == null ? undefined : `${activeKeys} ${activeKeys === 1 ? 'key' : 'keys'}`,
    'budget-backups': newestSnapshot ? ageLabel(newestSnapshot) : undefined,
    simplefin:
      bankConnections == null
        ? undefined
        : bankConnections.length === 0
          ? 'Not set up'
          : `${bankConnections.length} ${bankConnections.length === 1 ? 'bank' : 'banks'}`,
    'property-values': propertySettings && checksHint(propertySettings),
    'vehicle-values': vehicleSettings && checksHint(vehicleSettings),
  }

  const panels: Partial<Record<SettingsSectionId, SectionPanel>> = {
    appearance: {
      body: (
        <>
          <Field
            inline="desktop"
            className="settings-field"
            label="Theme"
            hint="Choose your color palette"
          >
            <Select
              className="settings-control"
              value={theme}
              onChange={(e) => setTheme(e.target.value as Theme)}
            >
              {THEMES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            inline="desktop"
            className="settings-field"
            label="Text size"
            hint="Adjust font size across the app"
          >
            <Select
              className="settings-control"
              value={fontScale}
              onChange={(e) => setFontScale(e.target.value as FontScale)}
            >
              {FONT_SCALES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ),
    },

    display: {
      body: (
        <>
          <div className="settings-subsection">
            <div className="settings-subsection__title">Budget colours</div>
            <BudgetColorsPicker value={budgetColors} onChange={setBudgetColors} />
            {/* The pickers' Fuel row is red that rode on a card, so the three
                samples above preview this switch as it is flipped. */}
            <SettingsToggle
              label="Card overspending in yellow"
              desc="Spending on a card past what an envelope holds shows in red, like any overspending. Turn this on to show it in yellow, as YNAB does. With No colour it is plain either way."
              checked={cardOverspendTone === 'yellow'}
              onChange={(on) => setCardOverspendTone(on ? 'yellow' : 'red')}
            />
          </div>
          <div className="settings-subsection">
            <div className="settings-subsection__title">Budget rows</div>
            <SettingsToggle
              label="Show last month's overspending"
              desc="Small text under Available on a category that ended last month overspent. Phones leave it off the row. The category's own panel always says it."
              checked={showOverspentLastMonth}
              onChange={setShowOverspentLastMonth}
            />
          </div>
          <div className="settings-subsection">
            <div className="settings-subsection__title">Register</div>
            {registerToggles(registerToggleState, false).map((t) => (
              <SettingsToggle
                key={t.id}
                label={`Show ${t.noun}`}
                desc={t.description}
                checked={t.show}
                onChange={t.onChange}
              />
            ))}
          </div>
        </>
      ),
    },

    budget: {
      body: (
        <>
          {currentBudget ? (
            <>
              <div className="settings-row">
                <div>
                  <div className="settings-budget-name">{currentBudget.name}</div>
                  <div className="settings-budget-name__id">{currentBudget.id}</div>
                </div>
              </div>

              <div className="settings-subsection">
                <div className="settings-subsection__title">Targets</div>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Funding day"
                  hint={
                    <>
                      Targets show as pending until this day of the month, then as underfunded. A
                      target can set its own day.
                    </>
                  }
                >
                  <Select
                    className="settings-control"
                    value={currentBudget.funding_day}
                    onChange={(e) =>
                      updateBudget.mutate({
                        id: currentBudget.id,
                        funding_day: Number(e.target.value),
                      })
                    }
                  >
                    {Array.from({ length: MAX_FUNDING_DAY }, (_, i) => i + 1).map((day) => (
                      <option key={day} value={day}>
                        {day}
                      </option>
                    ))}
                  </Select>
                </Field>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Target Amount on overspent categories"
                  hint={
                    <>
                      When several categories are assigned their targets at once, what to do with
                      ones that spent everything they were given — in the inspector, and as the
                      starting choice in the Assign menu&rsquo;s Target Amount preview.{' '}
                      {TARGET_COVER_MODE_COPY[targetCoverMode].desc} On this device.
                    </>
                  }
                >
                  <Select
                    className="settings-control"

                    value={targetCoverMode}
                    onChange={(e) => setTargetCoverMode(e.target.value as TargetCoverMode)}
                  >
                    {TARGET_COVER_MODES.map((m) => (
                      <option key={m} value={m}>
                        {TARGET_COVER_MODE_COPY[m].label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {history?.import_month && (
                <div className="settings-subsection">
                  <div className="settings-subsection__title">Import</div>
                  <SettingsToggle
                    label="Edit months before the import"
                    desc={
                      history.mode === 'rederived'
                        ? `On: IGAB works out every month from your first transaction, so earlier months are editable. Its figures won't match YNAB's. Turn off to start from YNAB's figures in ${formatMonth(history.import_month)} again.`
                        : `Off (recommended): your budget starts in ${formatMonth(history.import_month)} from YNAB's own figures${history.keeps_history ? ', and earlier months can be viewed read-only as YNAB showed them' : ', and earlier months are history'}. Turn on only if you need to edit them — IGAB then works out every month itself and its figures stop matching YNAB.`
                    }
                    checked={history.mode === 'rederived'}
                    disabled={setHistory.isPending}
                    onChange={(on) => void handleHistoryToggle(on)}
                  />
                </div>
              )}

              <div className="settings-subsection">
                <div className="settings-subsection__title">Display Formats</div>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Currency"
                  hint="Symbol shown with amounts"
                >
                  <Select
                    className="settings-control"
                    value={currentBudget.currency_code}
                    onChange={(e) =>
                      updateBudget.mutate({ id: currentBudget.id, currency_code: e.target.value })
                    }
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.symbol} — {c.label}
                      </option>
                    ))}
                  </Select>
                </Field>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Numbers"
                  hint="Thousands and decimal separators"
                >
                  <Select
                    className="settings-control"
                    value={currentBudget.number_format}
                    onChange={(e) =>
                      updateBudget.mutate({ id: currentBudget.id, number_format: e.target.value })
                    }
                  >
                    {NUMBER_FORMATS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.example} ({f.label})
                      </option>
                    ))}
                  </Select>
                </Field>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Dates"
                  hint="Order of day, month, year"
                >
                  <Select
                    className="settings-control"
                    value={currentBudget.date_format}
                    onChange={(e) =>
                      updateBudget.mutate({ id: currentBudget.id, date_format: e.target.value })
                    }
                  >
                    {DATE_FORMATS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.example} ({f.label})
                      </option>
                    ))}
                  </Select>
                </Field>

                <Field
                  inline="desktop"
                  className="settings-field"
                  label="Times"
                  hint="12-hour or 24-hour clock"
                >
                  <Select
                    className="settings-control"
                    value={currentBudget.time_format}
                    onChange={(e) =>
                      updateBudget.mutate({ id: currentBudget.id, time_format: e.target.value })
                    }
                  >
                    {TIME_FORMATS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.example} ({f.label})
                      </option>
                    ))}
                  </Select>
                </Field>

                <div className="settings-format-preview">
                  Preview:{' '}
                  {formatMoneyWithOptions(
                    -1234.56,
                    currentBudget.currency_code,
                    currentBudget.number_format
                  )}
                  {' • '}
                  {formatDateWithOptions('2024-01-15', currentBudget.date_format)}
                  {' • '}
                  {formatTimeWithOptions(15, 45, currentBudget.time_format)}
                </div>
              </div>
            </>
          ) : null}

          <div className="settings-subsection">
            <div className="settings-subsection__title">Opening</div>
            <SettingsToggle
              label="Auto-open last budget"
              desc="Skip the budget selector when opening the app"
              checked={autoOpenLastBudget}
              onChange={setAutoOpenLastBudget}
            />
          </div>
        </>
      ),
    },

    ...(budgetId
      ? {
          guide: {
            body: (
              <>
                <SettingsToggle
                  label="Personalise the roadmap"
                  desc="Use your budget to show where you are on the roadmap. Every figure it works out is explained, and you can correct or switch off any of them. Turn this off and the roadmap becomes plain reading — nothing is calculated at all."
                  checked={guidePrefs.personalization}
                  disabled={setGuidePrefs.isPending}
                  onChange={(on) => setGuidePrefs.mutate({ personalization: on })}
                />

                <SettingsToggle
                  label="Financial health reviews"
                  desc={
                    guidePrefs.personalization
                      ? 'Show a quiet marker on any roadmap step worth a look, and offer a health report you can run when you want it. IGAB never sends you a notification about your money.'
                      : 'Unavailable while the roadmap is not personalised — health reviews are built from the same figures.'
                  }
                  checked={guidePrefs.checkup}
                  disabled={!guidePrefs.personalization || setGuidePrefs.isPending}
                  onChange={(on) => setGuidePrefs.mutate({ checkup: on })}
                />

                <SettingsToggle
                  label="Wishlist"
                  desc="Keep a wishlist: somewhere to write down what you want and wait before you buy it. Turning it off hides the Wishlist page; nothing on it, and nothing in your budget, is touched."
                  checked={guidePrefs.wishlist}
                  disabled={setGuidePrefs.isPending}
                  onChange={(on) => setGuidePrefs.mutate({ wishlist: on })}
                />
                {guidePrefs.wishlist && <WishlistCoolOffSetting budgetId={budgetId} />}
              </>
            ),
          },

          tags: {
            body: <TagsPanel budgetId={budgetId} />,
            titleAside: <SystemTagsHelp />,
            actions: <ImportReviewButton budgetId={budgetId} />,
          },

          accounts: {
            body: (
              <>
                <div className="settings-account-list scroll-list surface surface--sunken">
                  {accounts?.map((acc) => (
                    <div
                      key={acc.id}
                      className={`settings-account-item ${acc.is_closed ? 'settings-account-item--closed' : ''}`}
                    >
                      <div>
                        <div className="settings-account-item__name">{acc.name}</div>
                        <div className="settings-account-item__type">
                          {acc.account_type.replace('_', ' ')}
                          {acc.simplefin_account_name ? ` · ${acc.simplefin_account_name}` : ''}
                          {acc.is_closed ? ' · closed' : ''}
                        </div>
                      </div>
                      <div className="settings-account-item__actions">
                        <span
                          className={`settings-account-item__balance ${acc.balance < 0 ? 'negative' : ''}`}
                        >
                          {formatMoney(acc.balance)}
                        </span>
                        <Button onClick={() => openModal('account', acc.id)}>Edit</Button>
                        <Button onClick={() => handleToggleClose(acc.id, acc.is_closed ?? false)}>
                          {acc.is_closed ? 'Reopen' : 'Close'}
                        </Button>
                        <Button variant="danger" onClick={() => handleDeleteAccount(acc.id)}>
                          Delete
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleAddAccount}>
                  <div>
                    <Input
                      type="text"
                      aria-label="Account name"
                      value={newAccName}
                      onChange={(e) => setNewAccName(e.target.value)}
                      placeholder="Account name…"
                    />
                    <Select
                      aria-label="Account type"
                      className="settings-control"
                      value={newAccType}
                      onChange={(e) => setNewAccType(e.target.value)}
                    >
                      {typeOptions.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </Select>
                    <Button
                      onClick={() => setShowTypeInfo(true)}
                      aria-label="What do account types mean?"
                      title="What do account types mean?"
                    >
                      <HelpCircle size={14} />
                    </Button>
                  </div>
                  <Button type="submit" variant="primary" style={{ alignSelf: 'flex-start' }}>
                    Add Account
                  </Button>
                </form>
              </>
            ),
          },

          integrity: { body: <IntegrityPanel budgetId={budgetId} /> },
        }
      : {}),

    ...(currentBudget
      ? {
          'budget-backups': {
            body: (
              <BudgetSnapshotsPanel budgetId={currentBudget.id} budgetName={currentBudget.name} />
            ),
          },
        }
      : {}),

    mobile: {
      body: (
        <>
          <SettingsToggle
            label="Suggest payees near me"
            desc="Uses your location only while adding a transaction; coordinates are stored with the transaction on your server. Applies to this device and requires HTTPS."
            checked={locationEnabled}
            onChange={setLocationEnabled}
          />
          <ViewportPanel />
        </>
      ),
    },

    account: {
      body: (
        <>
          <div className="settings-row">
            <div>
              <div className="settings-row__label">Signed in as</div>
              <div className="settings-row__desc">
                {me ? (me.display_name ? `${me.display_name} — ${me.email}` : me.email) : '…'}
                {me?.is_admin ? ' (admin)' : ''}
              </div>
            </div>
          </div>
          <MyAccountSettings />
          <ChangePasswordRow />
          <div className="settings-row">
            <div className="settings-row__label">Sign out</div>
            <Button onClick={handleLogout}>Sign out</Button>
          </div>
        </>
      ),
    },

    // Under "Data & access" rather than under the budget: a key belongs to
    // the person and may span several budgets.
    'api-keys': { body: <ApiKeysPanel /> },
    ...(budgetId
      ? {
          simplefin: { body: <SimpleFINPanel budgetId={budgetId} /> },
          'property-values': { body: <PropertyValuesPanel budgetId={budgetId} /> },
          'vehicle-values': { body: <VehicleValuesPanel budgetId={budgetId} /> },
        }
      : {}),
  }

  return (
    <SettingsShell
      page="settings"
      sections={sections}
      panels={panels}
      hints={hints}
      navLabel="Settings sections"
      navFooter={
        <Link to={SETTINGS_PAGES.system.path} className="settings-nav__link">
          {SETTINGS_PAGES.system.label} settings
          <ArrowRight size={12} aria-hidden="true" />
        </Link>
      }
    >
      {activeModal?.kind === 'account' && activeModal.editingId && (
        <AccountSettingsModal accountId={activeModal.editingId} onClose={closeModal} />
      )}
      {showTypeInfo && (
        <AccountTypeInfoModal
          types={typeRows}
          budgetId={budgetId}
          onClose={() => setShowTypeInfo(false)}
        />
      )}
    </SettingsShell>
  )
}

/**
 * Self-service password change. The env-managed admin gets an explanatory
 * note instead of a form — ADMIN_PASSWORD owns that credential and the boot
 * sync would silently revert an in-app change.
 */
function ChangePasswordRow() {
  const { data: me } = useCurrentUser()
  const { data: users } = useUsers()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isEnvAdmin = users?.find((u) => u.id === me?.id)?.is_env_admin ?? false

  if (isEnvAdmin) {
    return (
      <div className="settings-row">
        <div>
          <div className="settings-row__label">Password</div>
          <div className="settings-row__desc">
            This admin credential is managed by the ADMIN_PASSWORD environment variable — change it
            in .env and restart the server.
          </div>
        </div>
      </div>
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (next !== confirm) {
      setError('New passwords do not match')
      return
    }
    setSaving(true)
    try {
      await changePassword(current, next)
      toast.success('Password changed')
      setCurrent('')
      setNext('')
      setConfirm('')
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not change the password'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings-row settings-row--stacked">
      <div>
        <div className="settings-row__label">Change password</div>
      </div>
      <form className="settings-password-form" onSubmit={handleSubmit}>
        <Field label="Current password">
          <Input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
            autoComplete="current-password"
          />
        </Field>
        <Field label="New password" hint="At least 8 characters">
          <Input
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            minLength={8}
            required
            autoComplete="new-password"
          />
        </Field>
        <Field label="Repeat new password">
          <Input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            minLength={8}
            required
            autoComplete="new-password"
          />
        </Field>
        <div className="settings-password-actions">
          {error && <span className="settings-password-error">{error}</span>}
          <Button
            busy={saving}
            type="submit"
            variant="primary"
            disabled={!current || next.length < 8 || confirm.length < 8}
          >
            Change password
          </Button>
        </div>
      </form>
    </div>
  )
}
