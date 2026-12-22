import { Button, PageHeader } from '../../components/ui'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Link2, Plus } from 'lucide-react'
import { useAccounts } from '../../api/accounts'
import { useAssets, type Asset } from '../../api/assets'
import { useLiabilities } from '../../api/liabilities'
import { AddAssetFlow } from '../../components/assets/AddAssetFlow'
import {
  assetHeaderTotal,
  buildAssetRows,
  partitionAccounts,
} from '../../components/layout/Sidebar/sidebarGroups'
import { SyncStatusIcon } from '../../components/simplefin/SyncStatusIcon'
import { useFormatters } from '../../hooks/useFormatters'
import { useSyncFaults } from '../../hooks/useSyncFaults'
import { useAppStore } from '../../stores/appStore'
import { equityOf, liabilitiesSecuredBy } from '../../utils/equity'
import { isStaleValue } from '../../utils/assetValues'
import './AssetsOverviewPage.css'

const TYPE_LABEL: Record<string, string> = {
  property: 'Property',
  vehicle: 'Vehicle',
  other: 'Asset',
}

/** The mirror of LiabilitiesOverviewPage: everything the household owns —
 *  off-budget asset accounts (a brokerage, an HSA) and what it has stated a
 *  worth for — each card leading to its own page. The accounts were only in
 *  the sidebar, so a brokerage behind a lapsed bank sign-in had no cloud
 *  here to say so. */
export function AssetsOverviewPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const navigate = useNavigate()
  const { formatMoney, formatDate } = useFormatters()
  const { data: assets = [], isLoading } = useAssets(budgetId)
  const { data: liabilities = [] } = useLiabilities(budgetId)
  const { data: accounts = [] } = useAccounts(budgetId)
  const syncFaults = useSyncFaults(budgetId)
  const [creating, setCreating] = useState(false)

  if (!budgetId) return null

  // The sidebar's Assets section, so the two totals cannot disagree.
  const { offBudgetAssets } = partitionAccounts(accounts)
  const rows = buildAssetRows(offBudgetAssets, assets)
  const totalValue = assetHeaderTotal(rows)

  return (
    <>
      <PageHeader
        title="Assets"
        subtitle={
          rows.length > 0 ? (
            <span className="assets-page__total">
              {formatMoney(totalValue)} across {rows.length} asset
              {rows.length !== 1 ? 's' : ''}
            </span>
          ) : undefined
        }
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            Add an asset
          </Button>
        }
      />
      <div className="assets-page">
        {isLoading ? (
          <div className="assets-page__empty">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="assets-page__empty">
            <p>No assets tracked yet.</p>
            <p className="assets-page__empty-sub">
              A home, a vehicle — anything whose worth you'd state rather than transact. Its value
              joins net worth from the date you record it, and linking a debt to it shows the equity
              between the two. Off-budget accounts with transactions, like a brokerage, are listed
              here too.
            </p>
          </div>
        ) : (
          <div className="assets-page__grid">
            {offBudgetAssets.map((account) => (
              // A tile that opens the account's register.
              <button
                key={account.id}
                data-raw-control="row"
                className="assets-page__card"
                onClick={() => navigate(`/accounts/${account.id}`)}
              >
                <div className="assets-page__card-top">
                  <span className="assets-page__card-name">{account.name}</span>
                  <span className="assets-page__card-type">
                    Account
                    {account.simplefin_account_id && (
                      <>
                        {' '}
                        <SyncStatusIcon
                          account={account}
                          fault={syncFaults.get(account.id) ?? null}
                        />
                      </>
                    )}
                  </span>
                </div>
                <div className="assets-page__card-value tabular">
                  {formatMoney(account.balance)}
                </div>
              </button>
            ))}
            {assets.map((asset: Asset) => {
              const secured = liabilitiesSecuredBy(asset.id, liabilities)
              const equity = equityOf(asset.current_value, asset.id, liabilities)
              const stale = isStaleValue(asset.value_as_of)
              return (
                // A tile that opens the asset it shows.
                <button
                  key={asset.id}
                  data-raw-control="row"
                  className="assets-page__card"
                  onClick={() => navigate(`/assets/${asset.id}`)}
                >
                  <div className="assets-page__card-top">
                    <span className="assets-page__card-name">{asset.name}</span>
                    <span className="assets-page__card-type">
                      {TYPE_LABEL[asset.asset_type ?? 'other'] ?? 'Asset'}
                    </span>
                  </div>
                  <div className="assets-page__card-value tabular">
                    {asset.current_value === null
                      ? 'No value yet'
                      : formatMoney(asset.current_value)}
                  </div>
                  <div className="assets-page__card-sub">
                    {asset.value_as_of ? (
                      <span className={stale ? 'assets-page__stale' : ''}>
                        as of {formatDate(asset.value_as_of)}
                        {stale ? ' — over a year old' : ''}
                      </span>
                    ) : (
                      'Record a value to count it in net worth'
                    )}
                  </div>
                  {secured.length > 0 && (
                    <div className="assets-page__card-equity">
                      <Link2 size={11} />
                      {equity === null ? '—' : `${formatMoney(equity)} equity`} · {secured.length}{' '}
                      debt{secured.length !== 1 ? 's' : ''}
                    </div>
                  )}
                </button>
              )
            })}
          </div>
        )}

        {creating && <AddAssetFlow onClose={() => setCreating(false)} />}
      </div>
    </>
  )
}
