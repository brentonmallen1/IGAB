import { useState } from 'react'
import { useCurrentUser } from '../../../api/auth'
import {
  connectionLabel,
  useDeleteSimpleFINConnection,
  useSimpleFINConnections,
  useSimpleFINRateLimitStatus,
  useUpdateSimpleFINConnection,
} from '../../../api/simplefin'
import { useSettings, useUpdateSetting } from '../../../api/settings'
import { useFormatters } from '../../../hooks/useFormatters'
import { confirmAsync } from '../../../stores/confirmStore'
import type { SimpleFINConnection } from '../../../types'
import { SimpleFINConfigNotice, SimpleFINSetup } from '../../simplefin/SimpleFINSetup'
import { SyncSchedule } from '../SyncSchedule/SyncSchedule'
import './SimpleFINPanel.css'
import { SettingsToggle } from '../SettingsToggle/SettingsToggle'
import { Button } from '../../ui'

/**
 * This budget's bank connections: setup when there is none, and for each one
 * the sync switch, schedule, quota and last error.
 *
 * A connection belongs to a budget, and every member of it can sync it,
 * schedule it and add another. Removing one is for whoever connected it or
 * a budget owner (`can_manage`, served per viewer). It sat on the System page
 * while a connection belonged to the person who made it; the System page
 * needs no budget open, and a connection now has one.
 */
/** How full a quota bar is: 0–1, and empty rather than NaN for a zero limit. */
function usageFraction(used: number, limit: number): number {
  return limit > 0 ? Math.min(1, used / limit) : 0
}

export function SimpleFINPanel({ budgetId }: { budgetId: string }) {
  const { data: connections } = useSimpleFINConnections(budgetId)
  const { data: me } = useCurrentUser()
  const { data: appSettings } = useSettings()
  const updateSetting = useUpdateSetting()
  const [adding, setAdding] = useState(false)
  // Default on: the failure it prevents is silent, and the guard is an exact
  // name match rather than a resemblance.
  const autoRelink =
    (appSettings?.find((x) => x.key === 'simplefin_auto_relink')?.value ?? 'true') === 'true'

  if (!connections || connections.length === 0) {
    // The setup form shows the encryption-key notice itself.
    return <SimpleFINSetup budgetId={budgetId} onDone={() => {}} />
  }

  return (
    <>
      {/* Only when connections already exist: a key lost or rotated after
          setup breaks every sync, and the list below would just fail without
          saying why. */}
      <SimpleFINConfigNotice />
      {connections.map((conn, index) => (
        <ConnectionCard
          key={conn.id}
          connection={conn}
          label={connections.length > 1 ? connectionLabel(index) : null}
        />
      ))}

      {adding ? (
        <SimpleFINSetup budgetId={budgetId} onDone={() => setAdding(false)} />
      ) : (
        <div>
          <Button onClick={() => setAdding(true)}>Connect another bank</Button>
        </div>
      )}

      {/* One switch for the whole install, written by admins only — so it is
          drawn once, and only for them. */}
      {me?.is_admin && (
        <SettingsToggle
          label="Relink automatically when a bank reissues an account"
          desc="Every budget on this install. Only when exactly one bank account carries this account’s own name. A similar name is offered for you to confirm instead — two cards at one bank read almost alike, and a wrong relink files one account’s transactions into another."
          checked={autoRelink}
          onChange={(on) =>
            updateSetting.mutate({ key: 'simplefin_auto_relink', value: on ? 'true' : 'false' })
          }
        />
      )}
    </>
  )
}

/** One connection: its switch, schedule, quota, last error, and removal.
 *  Its own quota — each access URL has its own allowance at the bridge. */
function ConnectionCard({
  connection: conn,
  label,
}: {
  connection: SimpleFINConnection
  /** Shown when the budget has more than one. */
  label: string | null
}) {
  const { formatDateTime } = useFormatters()
  const updateConnection = useUpdateSimpleFINConnection()
  const deleteConnection = useDeleteSimpleFINConnection()
  const { data: rateLimitStatus } = useSimpleFINRateLimitStatus(conn.id)

  return (
    <div className="sf-connection">
      {label && <div className="sf-connection__label">{label}</div>}
      <SettingsToggle
        label="Sync enabled"
        desc={`Last synced: ${conn.last_sync_at ? formatDateTime(conn.last_sync_at) : 'Never'}`}
        checked={conn.sync_enabled}
        onChange={(on) => updateConnection.mutate({ id: conn.id, sync_enabled: on })}
      />

      <SyncSchedule connection={conn} />

      {rateLimitStatus && (
        <div className="sf-usage">
          <div className="sf-usage__row">
            <span className="sf-usage__label">Global syncs today</span>
            <span className="sf-usage__count">
              {rateLimitStatus.global_used} / {rateLimitStatus.global_limit}
            </span>
          </div>
          <div className="sf-usage__bar">
            <div
              className="sf-usage__fill"
              style={{
                transform: `scaleX(${usageFraction(rateLimitStatus.global_used, rateLimitStatus.global_limit)})`,
              }}
            />
          </div>
          <div className="sf-usage__row" style={{ marginTop: 6 }}>
            <span className="sf-usage__label">Account syncs today</span>
            <span className="sf-usage__count">
              {rateLimitStatus.account_used} / {rateLimitStatus.account_limit}
            </span>
          </div>
          <div className="sf-usage__bar">
            <div
              className="sf-usage__fill"
              style={{
                transform: `scaleX(${usageFraction(rateLimitStatus.account_used, rateLimitStatus.account_limit)})`,
              }}
            />
          </div>
          <div className="sf-usage__reset">Resets at midnight UTC</div>
        </div>
      )}

      {conn.last_sync_error && (
        <div className="sf-error">
          <span className="sf-error__label">Last sync error</span>
          {/* One line per bank: the server joins them with newlines. */}
          {conn.last_sync_error.split('\n').map((line, i) => (
            <span key={i} className="sf-error__msg">
              {line}
            </span>
          ))}
          {conn.last_sync_error_at && (
            <span className="sf-error__time">{formatDateTime(conn.last_sync_error_at)}</span>
          )}
        </div>
      )}

      {conn.can_manage && (
        <div style={{ paddingTop: 4 }}>
          <Button
            variant="danger"
            onClick={async () => {
              const ok = await confirmAsync({
                title: 'Remove this SimpleFIN connection?',
                confirmLabel: 'Remove',
                destructive: true,
              })
              if (ok) deleteConnection.mutate(conn.id)
            }}
          >
            Remove connection
          </Button>
        </div>
      )}
    </div>
  )
}
