import { useState } from 'react'
import toast from 'react-hot-toast'
import { useCreateAsset, useDeleteAsset, useUpdateAsset, type Asset } from '../../api/assets'
import { apiErrorMessage } from '../../api/client'
import { useAssetProperty, useSetAssetProperty } from '../../api/propertyValues'
import { confirmAsync } from '../../stores/confirmStore'
import { parseAmountInput } from '../../utils/money'
import { Dialog } from '../common/Dialog/Dialog'
import { CarFields } from './vehicle/CarFields'
import { useCarForm } from './vehicle/useCarForm'
import { Button, CheckboxField, Field, Input, Select } from '../ui'

const TYPES = [
  { value: 'property', label: 'Property' },
  { value: 'vehicle', label: 'Vehicle' },
  { value: 'other', label: 'Something else' },
] as const

const FORM_ID = 'asset-settings-form'

interface Props {
  budgetId: string
  /** Null = create. */
  asset: Asset | null
  onClose: () => void
  onDeleted?: () => void
}

/**
 * Name and kind of a thing the household owns — and, on create, its first
 * value point, because an asset with no point contributes nothing to net
 * worth and a create that quietly produced an invisible asset would read as
 * a failed save.
 *
 * A property also takes its address and whether its value is read online
 * (Settings › Property values); a vehicle its VIN or its year, make and
 * model, and its mileage (Settings › Car values) — a new VIN is decoded on
 * save, the one read Save makes. Otherwise saving reads nothing: the
 * first reading is Check now on its page, or the next scheduled run. A house's Bought-on
 * date is where net worth starts counting its estimate history.
 */
export function AssetSettingsModal({ budgetId, asset, onClose, onDeleted }: Props) {
  const createAsset = useCreateAsset(budgetId)
  const updateAsset = useUpdateAsset(budgetId)
  const deleteAsset = useDeleteAsset(budgetId)

  const [name, setName] = useState(asset?.name ?? '')
  const [assetType, setAssetType] = useState<string>(asset?.asset_type ?? 'property')
  const [value, setValue] = useState('')
  const [asOf, setAsOf] = useState('')
  const [boughtOn, setBoughtOn] = useState(asset?.acquired_on ?? '')
  const [error, setError] = useState<string | null>(null)

  const setProperty = useSetAssetProperty(budgetId)
  const { data: readings } = useAssetProperty(budgetId, asset?.id ?? null)
  const profile = readings?.profile ?? null
  const [address, setAddress] = useState('')
  const [track, setTrack] = useState(true)
  // The saved address, once it loads: adjusted while rendering, as React
  // suggests for state that follows a prop, rather than in an effect.
  const [loadedProfile, setLoadedProfile] = useState<typeof profile>(null)
  if (profile && profile !== loadedProfile && loadedProfile === null) {
    setLoadedProfile(profile)
    setAddress(profile.address)
    setTrack(profile.enabled)
  }

  const carForm = useCarForm(budgetId, asset?.asset_type === 'vehicle' ? asset.id : null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Give it a name')
      return
    }
    const isProperty = assetType === 'property'
    // No address is fine: the house is simply not read. Whether one is whole
    // is the server's to say (`ADDRESS_TOO_SHORT`).
    const where = address.trim()
    setError(null)
    let saved: Asset
    try {
      if (asset) {
        saved = await updateAsset.mutateAsync({
          id: asset.id,
          name: name.trim(),
          asset_type: assetType,
          acquired_on: boughtOn || null,
        })
      } else {
        const parsed = value ? parseAmountInput(value) : NaN
        saved = await createAsset.mutateAsync({
          name: name.trim(),
          asset_type: assetType,
          acquired_on: boughtOn || null,
          ...(isNaN(parsed) ? {} : { value: parsed, value_as_of: asOf || null }),
        })
      }
    } catch {
      setError('Could not save')
      return
    }
    // An address with nothing new to say is not saved again; a cleared one
    // with tracking off leaves the old address standing, switched off.
    const changed = profile
      ? (where !== '' && where !== profile.address) || track !== profile.enabled
      : where !== ''
    if (isProperty && changed) {
      try {
        await setProperty.mutateAsync({
          assetId: saved.id,
          address: where || profile!.address,
          enabled: track,
        })
      } catch (err) {
        setError(apiErrorMessage(err, 'Saved, but the address was not'))
        return
      }
    }
    if (assetType === 'vehicle') {
      const problem = await carForm.save(saved.id)
      if (problem) {
        setError(problem)
        return
      }
    }
    onClose()
  }

  async function handleDelete() {
    if (!asset) return
    const ok = await confirmAsync({
      title: `Stop tracking ${asset.name}?`,
      message:
        'Its value leaves net worth, and any debt linked to it is unlinked. The history is kept.',
      confirmLabel: 'Stop tracking',
      destructive: true,
    })
    if (!ok) return
    await deleteAsset.mutateAsync(asset.id)
    toast.success('No longer tracked')
    onClose()
    onDeleted?.()
  }

  const pending =
    createAsset.isPending || updateAsset.isPending || setProperty.isPending || carForm.pending

  return (
    <Dialog
      title={asset ? asset.name : "Track an asset's value"}
      onClose={onClose}
      historyKey="asset"
      width="md"
      footer={
        <div className="dialog-actions">
          {asset && (
            <Button variant="danger" onClick={handleDelete} disabled={deleteAsset.isPending}>
              Stop tracking
            </Button>
          )}
          {error && <span className="dialog-form__error">{error}</span>}
          <div className="dialog-actions__end">
            <Button onClick={onClose}>Cancel</Button>
            {/* The footer is pinned outside the form, so the submit button
                reaches it by id rather than by containment. */}
            <Button busy={pending} type="submit" form={FORM_ID} variant="primary">
              Save
            </Button>
          </div>
        </div>
      }
    >
      <form id={FORM_ID} className="dialog-form" onSubmit={handleSubmit}>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus={!asset} />
        </Field>
        <Field label="Kind">
          <Select value={assetType ?? 'other'} onChange={(e) => setAssetType(e.target.value)}>
            {TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Bought on"
          hint={
            assetType === 'property'
              ? 'Net worth counts the estimates from this day. A check fills it from the last sale if left empty.'
              : undefined
          }
        >
          <Input type="date" value={boughtOn} onChange={(e) => setBoughtOn(e.target.value)} />
        </Field>
        {assetType === 'property' && (
          <>
            <Field label="Address" hint="Street, city, state and ZIP, as a listing would write it.">
              <Input
                value={address}
                autoComplete="street-address"
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Optional"
              />
            </Field>
            <CheckboxField
              label="Read its value online"
              hint="Zillow, Redfin and Realtor.com, on the schedule in Settings › Property values. Saving reads nothing."
              checked={track}
              onCheckedChange={setTrack}
            />
          </>
        )}
        {assetType === 'vehicle' && <CarFields form={carForm} />}
        {!asset && (
          // The worth and the day it was true are one statement, so they
          // share a row (a column on a phone).
          <div className="dialog-form__row">
            <Field label="What is it worth?">
              <Input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="Optional — you can add this later"
              />
            </Field>
            <Field label="As of (optional — defaults to today)">
              <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            </Field>
          </div>
        )}
      </form>
    </Dialog>
  )
}
