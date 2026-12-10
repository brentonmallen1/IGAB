import { useState } from 'react'
import { apiErrorMessage } from '../../../api/client'
import {
  useAssetVehicle,
  useSetAssetVehicle,
  type VehicleProfile,
} from '../../../api/vehicleValues'
import { today } from '../../../utils/dates'
import { carUpdate } from './vehicleView'

/** How the car is named: its VIN, decoded once on save, or the three names. */
export type CarNaming = 'vin' | 'names'

export interface CarForm {
  car: VehicleProfile | null
  naming: CarNaming
  setNaming: (n: CarNaming) => void
  vin: string
  setVin: (v: string) => void
  year: string
  setYear: (v: string) => void
  make: string
  setMake: (v: string) => void
  model: string
  setModel: (v: string) => void
  miles: string
  setMiles: (v: string) => void
  track: boolean
  setTrack: (v: boolean) => void
  pending: boolean
  /** Saves the car's description, or says why not (null when nothing was
   *  wrong — including when there was nothing to save). */
  save: (assetId: string) => Promise<string | null>
}

/**
 * A vehicle's description in the asset dialog: the saved one once it
 * loads, and its save. Whether a VIN is one is the server's to say
 * (`domain/vin.py`, which also forgives case and separators), and the
 * decode is the server's to do. The VIN is shown in capitals as it is
 * typed, only so it reads as the one on the card.
 */
export function useCarForm(budgetId: string, assetId: string | null): CarForm {
  const setVehicle = useSetAssetVehicle(budgetId)
  const { data } = useAssetVehicle(budgetId, assetId)
  const car = data?.profile ?? null
  const [naming, setNaming] = useState<CarNaming>('vin')
  const [vin, setVin] = useState('')
  const [year, setYear] = useState('')
  const [make, setMake] = useState('')
  const [model, setModel] = useState('')
  const [miles, setMiles] = useState('')
  const [track, setTrack] = useState(true)
  // The saved car, once it loads: adjusted while rendering, as React
  // suggests for state that follows a prop, rather than in an effect.
  const [loaded, setLoaded] = useState<VehicleProfile | null>(null)
  if (car && car !== loaded && loaded === null) {
    setLoaded(car)
    setNaming(car.vin ? 'vin' : 'names')
    setVin(car.vin ?? '')
    setYear(String(car.year))
    setMake(car.make)
    setModel(car.model)
    setMiles(car.odometer_miles === null ? '' : String(car.odometer_miles))
    setTrack(car.enabled)
  }

  async function save(id: string): Promise<string | null> {
    const update = carUpdate({ naming, vin, year, make, model, miles, track }, car, today())
    if (update === null) return null
    if ('problem' in update) return update.problem
    try {
      await setVehicle.mutateAsync({ assetId: id, ...update.body })
      return null
    } catch (err) {
      return apiErrorMessage(err, 'Saved, but the car’s description was not')
    }
  }

  return {
    car,
    naming,
    setNaming,
    vin,
    setVin: (typed: string) => setVin(typed.toUpperCase()),
    year,
    setYear,
    make,
    setMake,
    model,
    setModel,
    miles,
    setMiles,
    track,
    setTrack,
    pending: setVehicle.isPending,
    save,
  }
}
