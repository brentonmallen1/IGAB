/**
 * Car values read from CarAPI — the budget's settings, a car's description,
 * Check now, and the readings the car's page draws.
 *
 * Every figure is served (backend services/vehicle_valuations.py): the best
 * case recorded into the register is the higher of CarAPI's two figures, and
 * the range is the server's `daily_range`. The client draws what it is sent.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { ROOT } from './queryKeys'
import { today } from '../utils/dates'
import { invalidateAssetData } from './assets'
import type { CheckCadence } from '../utils/checkCadence'
import type { EstimatorSeries } from './propertyValues'
import type { KeySource } from '../types'

export interface VehicleValuationSettings {
  /** Which key a check would use — the key itself is never served. */
  key_source: KeySource
  /** Why a key cannot be stored on this budget, or null. */
  store_key_problem: string | null
  cadence: CheckCadence
  /** Cars with tracking on. */
  cars: number
  /** Credits one check of one car spends, and the cadence's monthly total. */
  check_cost: number
  monthly_cost: number
  credits_remaining: number | null
  credits_renew_at: string | null
  credits_seen_at: string | null
  /** CarAPI's list of the make and model names it knows. */
  supported_list_url: string
}

/** What a VIN decode said beyond make, model and year. */
export interface VehicleDecoded {
  engine_kw?: number | null
  transmission?: string | null
  body?: string | null
  drivetrain?: string | null
  color?: string | null
  made_in?: string | null
}

export interface VehicleProfile {
  make: string
  model: string
  year: number
  /** Set when the car was named by its VIN; make, model and year are then
   *  the decode's (backend `set_vehicle`). */
  vin: string | null
  fuel: string | null
  decoded: VehicleDecoded | null
  odometer_miles: number | null
  odometer_on: string | null
  enabled: boolean
  next_check_on: string | null
  last_checked_at: string | null
  last_error: string | null
  last_error_at: string | null
}

/** One day's low and high — the high is the best case, recorded that day. */
export interface RangePoint {
  date: string
  low: number
  high: number
}

export interface VehicleReadings {
  /** Null until the car is described. */
  profile: VehicleProfile | null
  series: EstimatorSeries[]
  range: RangePoint[]
}

export interface VehicleCheckResult extends VehicleReadings {
  landed: string[]
  /** Why a figure did not land, or null. */
  failed: string | null
  recorded_value: number | null
  register_note: string | null
}

/** A car named by its VIN (decoded on save, once), or by year, make and
 *  model. With a VIN, the server takes the three from the decode. */
export type VehicleProfileUpdate = (
  { vin: string } | Pick<VehicleProfile, 'make' | 'model' | 'year'>
) &
  Pick<VehicleProfile, 'odometer_miles' | 'odometer_on' | 'enabled'>

export function useVehicleSettings(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.vehicleSettings, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<VehicleValuationSettings>(
        `/${budgetId}/vehicle-valuations/settings`
      )
      return data
    },
    enabled: !!budgetId,
  })
}

export function useAssetVehicle(budgetId: string | null, assetId: string | null) {
  return useQuery({
    queryKey: [ROOT.assetVehicle, budgetId, assetId],
    queryFn: async () => {
      const { data } = await apiClient.get<VehicleReadings>(
        `/${budgetId}/assets/${assetId}/vehicle`
      )
      return data
    },
    enabled: !!budgetId && !!assetId,
  })
}

function invalidateVehicle(qc: ReturnType<typeof useQueryClient>, budgetId: string) {
  qc.invalidateQueries({ queryKey: [ROOT.vehicleSettings, budgetId] })
  qc.invalidateQueries({ queryKey: [ROOT.assetVehicle, budgetId] })
  // Tracking on or off is the asset's served `valued_online` (the sidebar's
  // globe or pen), so the asset list is re-read with it.
  qc.invalidateQueries({ queryKey: [ROOT.assets, budgetId] })
}

export function useUpdateVehicleSettings(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: { cadence?: CheckCadence }) => {
      const { data } = await apiClient.put<VehicleValuationSettings>(
        `/${budgetId}/vehicle-valuations/settings`,
        body
      )
      return data
    },
    onSuccess: (data) => {
      qc.setQueryData([ROOT.vehicleSettings, budgetId], data)
      invalidateVehicle(qc, budgetId)
    },
  })
}

export function useSetVehicleKey(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (apiKey: string | null) => {
      const url = `/${budgetId}/vehicle-valuations/settings/key`
      const { data } =
        apiKey === null
          ? await apiClient.delete<VehicleValuationSettings>(url)
          : await apiClient.put<VehicleValuationSettings>(url, { api_key: apiKey })
      return data
    },
    onSuccess: (data) => qc.setQueryData([ROOT.vehicleSettings, budgetId], data),
  })
}

export function useSetAssetVehicle(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ assetId, ...body }: VehicleProfileUpdate & { assetId: string }) => {
      const { data } = await apiClient.put<VehicleReadings>(
        `/${budgetId}/assets/${assetId}/vehicle`,
        body
      )
      return data
    },
    onSuccess: () => void invalidateVehicle(qc, budgetId),
  })
}

export function useCheckVehicle(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (assetId: string) => {
      // client_today: the best case is recorded on the person's own today.
      const { data } = await apiClient.post<VehicleCheckResult>(
        `/${budgetId}/assets/${assetId}/vehicle/check`,
        { client_today: today() }
      )
      return data
    },
    onSuccess: () => {
      invalidateVehicle(qc, budgetId)
      invalidateAssetData(qc, budgetId)
    },
  })
}
