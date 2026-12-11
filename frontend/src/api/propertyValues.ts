/**
 * Property values read from RealtyAPI — the budget's settings, a house's
 * address, Check now, and the readings the house's page draws.
 *
 * Every figure here is served (backend services/property_valuations.py): the
 * median and mean lines are the server's `blended_series`, the same arithmetic
 * that records into the value register, so the line drawn is the figure
 * recorded. The client composes what the server sent; it never blends.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { ROOT } from './queryKeys'
import { today } from '../utils/dates'
import { invalidateAssetData } from './assets'

export type { CheckCadence } from '../utils/checkCadence'
import type { CheckCadence } from '../utils/checkCadence'
import type { KeySource } from '../types'
export type ProviderKey = 'zillow' | 'redfin' | 'realtor'
/** How the estimators become one figure (backend domain/valuations.BLEND_METHODS). */
export type BlendMethod = 'median' | 'mean'
export const BLEND_METHODS: readonly BlendMethod[] = ['median', 'mean']
export const BLEND_LABEL: Record<BlendMethod, string> = { median: 'Median', mean: 'Mean' }

export interface PropertyProvider {
  key: ProviderKey
  label: string
  estimators: string[]
  /** Credits a routine check spends at this site, and once more on the first. */
  per_check: number
  once: number
}

export interface PropertyValuationSettings {
  /** Which key a check would use — the key itself is never served. */
  key_source: KeySource
  /** Why a key cannot be stored on this budget, or null. */
  store_key_problem: string | null
  cadence: CheckCadence
  providers: ProviderKey[]
  /** Which blend is recorded into the register. */
  blend: BlendMethod
  catalog: PropertyProvider[]
  estimator_labels: Record<string, string>
  houses: number
  check_cost: number
  monthly_cost: number
  credits_limit: number | null
  credits_remaining: number | null
  credits_seen_at: string | null
}

export interface ValuePoint {
  date: string
  value: number
}

export interface EstimatorSeries {
  estimator: string
  label: string
  kind: 'value' | 'rent'
  points: ValuePoint[]
}

export interface ProviderStatus {
  ok: boolean
  error: string | null
  at: string
}

export interface PropertyProfile {
  address: string
  enabled: boolean
  next_check_on: string | null
  last_checked_at: string | null
  last_error: string | null
  last_error_at: string | null
  provider_status: Partial<Record<ProviderKey, ProviderStatus>>
  backfilled_at: string | null
}

export interface PropertyFacts {
  beds: number | null
  baths: number | null
  living_area_sqft: number | null
  lot_size: number | null
  lot_units: string | null
  year_built: number | null
  home_type: string | null
  status: string | null
  last_sold_price: number | null
  last_sold_on: string | null
  list_price: number | null
  tax_assessed_value: number | null
  tax_rate_pct: number | null
  hoa_monthly: number | null
}

/** The sale events the chart marks — served by `event_kind` in
 *  integrations/realtyapi/parsers.py, which reads the sites' spellings. */
export type EventKind = 'listed' | 'pending' | 'sold' | 'removed'

export interface PriceEvent {
  date: string
  event: string
  price: number | null
  source: string | null
  /** Served (`PriceEvent.kind`); null for a price change or a rental. */
  kind: EventKind | null
}

export interface TaxYear {
  year: number
  assessment: number | null
  tax_paid: number | null
}

export interface PropertyDetails {
  facts: PropertyFacts
  price_history: PriceEvent[]
  tax_history: TaxYear[]
}

export interface PropertyReadings {
  profile: PropertyProfile | null
  series: EstimatorSeries[]
  /** The budget's blend — which of `blends` is recorded. */
  blend: BlendMethod
  /** Served: the estimators blended each way. */
  blends: Record<BlendMethod, ValuePoint[]>
  details: PropertyDetails | null
  /** Where net worth starts counting the house, and why there — served by
   *  backend `counted_series`; null with no purchase date or no estimates. */
  net_worth_start: NetWorthStart | null
}

export interface NetWorthStart {
  /** The first day net worth counts the house. */
  counted_from: string | null
  /** The first day an estimator has a figure. */
  estimates_begin: string | null
  /** The price paid, when it is what net worth counts until the estimates begin. */
  paid: number | null
}

export interface PropertyCheckResult extends PropertyReadings {
  landed: ProviderKey[]
  failed: Partial<Record<ProviderKey, string>>
  recorded_value: number | null
  register_note: string | null
}

export function usePropertySettings(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.propertySettings, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<PropertyValuationSettings>(
        `/${budgetId}/property-valuations/settings`
      )
      return data
    },
    enabled: !!budgetId,
  })
}

export function useAssetProperty(budgetId: string | null, assetId: string | null) {
  return useQuery({
    queryKey: [ROOT.assetProperty, budgetId, assetId],
    queryFn: async () => {
      const { data } = await apiClient.get<PropertyReadings>(
        `/${budgetId}/assets/${assetId}/property`
      )
      return data
    },
    enabled: !!budgetId && !!assetId,
  })
}

function invalidateProperty(qc: ReturnType<typeof useQueryClient>, budgetId: string) {
  qc.invalidateQueries({ queryKey: [ROOT.propertySettings, budgetId] })
  qc.invalidateQueries({ queryKey: [ROOT.assetProperty, budgetId] })
  // Tracking on or off is the asset's served `valued_online` (the sidebar's
  // globe or pen), so the asset list is re-read with it.
  qc.invalidateQueries({ queryKey: [ROOT.assets, budgetId] })
}

export function useUpdatePropertySettings(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: {
      cadence?: CheckCadence
      providers?: ProviderKey[]
      blend?: BlendMethod
    }) => {
      const { data } = await apiClient.put<PropertyValuationSettings>(
        `/${budgetId}/property-valuations/settings`,
        body
      )
      return data
    },
    onSuccess: (data) => {
      qc.setQueryData([ROOT.propertySettings, budgetId], data)
      invalidateProperty(qc, budgetId)
    },
  })
}

export function useSetPropertyKey(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (apiKey: string | null) => {
      const url = `/${budgetId}/property-valuations/settings/key`
      const { data } =
        apiKey === null
          ? await apiClient.delete<PropertyValuationSettings>(url)
          : await apiClient.put<PropertyValuationSettings>(url, { api_key: apiKey })
      return data
    },
    onSuccess: (data) => qc.setQueryData([ROOT.propertySettings, budgetId], data),
  })
}

export function useSetAssetProperty(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      assetId,
      address,
      enabled,
    }: {
      assetId: string
      address: string
      enabled: boolean
    }) => {
      const { data } = await apiClient.put<PropertyReadings>(
        `/${budgetId}/assets/${assetId}/property`,
        { address, enabled }
      )
      return data
    },
    onSuccess: () => void invalidateProperty(qc, budgetId),
  })
}

export function useCheckProperty(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (assetId: string) => {
      // client_today: the estimate is recorded into the register on the
      // person's own today (backend clock.recorded_on).
      const { data } = await apiClient.post<PropertyCheckResult>(
        `/${budgetId}/assets/${assetId}/property/check`,
        { client_today: today() }
      )
      return data
    },
    onSuccess: () => {
      invalidateProperty(qc, budgetId)
      // The estimate moves the asset's value, net worth and equity.
      invalidateAssetData(qc, budgetId)
    },
  })
}
