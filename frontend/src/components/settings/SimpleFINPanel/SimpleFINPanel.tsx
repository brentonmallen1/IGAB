import {
  useDeleteSimpleFINConnection,
  primaryConnection,
  useSimpleFINConnections,
  useSimpleFINRateLimitStatus,
  useUpdateSimpleFINConnection,
} from '../../../api/simplefin'
import { useSettings, useUpdateSetting } from '../../../api/settings'
import { useFormatters } from '../../../hooks/useFormatters'
import { confirmAsync } from '../../../stores/confirmStore'
import { SimpleFINConfigNotice, SimpleFINSetup } from '../../simplefin/SimpleFINSetup'
import { SyncSchedule } from '../SyncSchedule/SyncSchedule'
import './SimpleFINPanel.css'
import { SettingsToggle } from '../SettingsToggle/SettingsToggle'
import { Button } from '../../ui'

/**
 * The SimpleFIN connection: setup when there is none, and the sync switch,
 * schedule, quota and last error when there is.
 *
 * A connection belongs to the installation, not to a budget — the same bank
 * feed serves every budget that links an account to it — which is why this
 * lives on the System page. (Which budget's accounts sync is decided where
 * the accounts are.)
 */
/** How full a quota bar is: 0–1, and empty rather than NaN for a zero limit. */
function usageFraction(used: number, limit: number): number {
  return limit > 0 ? Math.min(1, used / limit) : 0
}

export function SimpleFINPanel() {
  const { formatDateTime } = useFormatters()
  const { data: connections } = useSimpleFINConnections()
  const updateConnection = useUpdateSimpleFINConnection()
  const { data: appSettings } = useSettings()
  const updateSetting = useUpdateSetting()
  // Default on: the failure it prevents is silent, and the guard is an exact
  // name match rather than a resemblance.
  const autoRelink =
    (appSettings?.find((x) => x.key === 'simplefin_auto_relink')?.value ?? 'true') === 'true'
  const deleteConnection = useDeleteSimpleFINConnection()

  const firstConnectionId = primaryConnection(connections)?.id ?? null
  const { data: rateLimitStatus } = useSimpleFINRateLimitStatus(firstConnectionId)

  if (!connections || connections.length === 0) {
    // The setup form shows the encryption-key notice itself.
    return <SimpleFINSetup onDone={() => {}} />
  }

  return (
    <>
      {/* Only when connections already exist: a key lost or rotated after
          setup breaks every sync, and the list below would just fail without
          saying why. */}
      <SimpleFINConfigNotice />
      {connections.map((conn) => (
        <div key={conn.id} className="sf-connection">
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
              <span className="sf-error__msg">{conn.last_sync_error}</span>
              {conn.last_sync_error_at && (
                <span className="sf-error__time">{formatDateTime(conn.last_sync_error_at)}</span>
              )}
            </div>
          )}

          <SettingsToggle
            label="Relink automatically when a bank reissues an account"
            desc="Only when exactly one bank account carries this account’s own name. A similar name is offered for you to confirm instead — two cards at one bank read almost alike, and a wrong relink files one account’s transactions into another."
            checked={autoRelink}
            onChange={(on) =>
              updateSetting.mutate({ key: 'simplefin_auto_relink', value: on ? 'true' : 'false' })
            }
          />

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
        </div>
      ))}
    </>
  )
}
