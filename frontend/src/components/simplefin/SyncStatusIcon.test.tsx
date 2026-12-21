import { fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Account } from '../../types'
import { SyncStatusIcon } from './SyncStatusIcon'

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
const linked = (lastSyncAt: string | null) =>
  ({
    id: 'acct-1',
    name: 'Harborstone Checking',
    simplefin_account_id: 'ACT-1',
    simplefin_sync_enabled: true,
    last_simplefin_sync_at: lastSyncAt,
  }) as Account

describe('SyncStatusIcon', () => {
  it('draws a fresh sync as a calm cloud', () => {
    const { container } = render(<SyncStatusIcon account={linked(hoursAgo(1))} />)
    expect(container.querySelector('.sync-status-icon--fresh')).not.toBeNull()
    expect(container.querySelector('.lucide-cloud')).not.toBeNull()
  })

  // Age only recolours the cloud; an alert shape is kept for faults.
  it('keeps the plain cloud for a stale sync', () => {
    const { container } = render(<SyncStatusIcon account={linked(hoursAgo(8))} />)
    expect(container.querySelector('.sync-status-icon--stale')).not.toBeNull()
    expect(container.querySelector('.lucide-cloud')).not.toBeNull()
    expect(container.querySelector('.lucide-cloud-alert')).toBeNull()
  })

  it('offers a sync on a stale cloud', () => {
    const onSyncClick = vi.fn()
    render(<SyncStatusIcon account={linked(hoursAgo(30))} onSyncClick={onSyncClick} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onSyncClick).toHaveBeenCalledOnce()
  })

  // A synced-a-minute-ago account behind a lapsed sign-in used to draw a
  // fresh cloud, and tapping it ran a sync that could not help.
  it('draws a lapsed sign-in as a key that names the cause and does not sync', () => {
    const onSyncClick = vi.fn()
    const { container } = render(
      <SyncStatusIcon
        account={linked(hoursAgo(0.1))}
        onSyncClick={onSyncClick}
        fault={{ kind: 'auth', text: 'Sign in again at SimpleFIN' }}
      />
    )
    expect(container.querySelector('.lucide-key-round')).not.toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    const icon = screen.getByRole('img', { name: 'Sign in again at SimpleFIN' })
    fireEvent.click(icon)
    expect(onSyncClick).not.toHaveBeenCalled()
  })

  it('draws a broken link as an unlinked chain', () => {
    const { container } = render(
      <SyncStatusIcon account={linked(hoursAgo(1))} fault={{ kind: 'link', text: 'Relink' }} />
    )
    expect(container.querySelector('.sync-status-icon--link .lucide-unlink')).not.toBeNull()
  })

  // The sidebar handed every account its connection's last error, which
  // joins every lapsed bank on the connection: a clean Sapphire Visa read
  // "Last error: Harborstone needs signing in again". Faults are per account.
  it("never shows another account's error on a clean account", () => {
    const props = {
      account: { ...linked(hoursAgo(1)), id: 'acct-2', name: 'Sapphire Visa' },
      lastSyncError: 'Harborstone Checking: Auth required',
    } as ComponentProps<typeof SyncStatusIcon>
    render(<SyncStatusIcon {...props} />)
    const icon = screen.getByRole('img')
    expect(icon.getAttribute('title')).not.toMatch(/Harborstone/)
    expect(icon.getAttribute('title')).toBe('Synced 1h ago')
  })
})
