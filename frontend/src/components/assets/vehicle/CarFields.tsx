import { CheckboxField, Field, Input, SegmentedControl } from '../../ui'
import type { CarForm, CarNaming } from './useCarForm'
import { carName } from './vehicleView'

const NAMING: { value: CarNaming; label: string }[] = [
  { value: 'vin', label: 'VIN' },
  { value: 'names', label: 'Year, make and model' },
]

/**
 * A vehicle's fields in the asset dialog: named by its VIN — decoded once
 * when saved, for the fuel and the facts — or by year, make and model; its
 * mileage; and whether its value is read online.
 */
export function CarFields({ form }: { form: CarForm }) {
  const { car } = form
  // The saved VIN, unchanged: say which car it decoded to.
  const decodedAs = car?.vin && form.vin.trim() === car.vin ? carName(car) : null

  return (
    <>
      <Field label="Name it by" group>
        <SegmentedControl
          label="How the car is named"
          value={form.naming}
          onValueChange={form.setNaming}
          options={NAMING}
          fill
        />
      </Field>
      {form.naming === 'vin' ? (
        <Field
          label="VIN"
          hint={
            decodedAs
              ? `Decoded as a ${decodedAs}.`
              : 'On the registration, the insurance card, or the dashboard by the windshield. Saving decodes it once, for one CarAPI credit; a mistyped VIN is caught first, for free.'
          }
        >
          <Input
            value={form.vin}
            onChange={(e) => form.setVin(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={24}
            className="font-mono"
            placeholder="17 letters and digits"
          />
        </Field>
      ) : (
        <div className="dialog-form__row">
          <Field label="Year">
            <Input
              type="number"
              inputMode="numeric"
              min="1990"
              value={form.year}
              onChange={(e) => form.setYear(e.target.value)}
            />
          </Field>
          <Field label="Make">
            <Input
              value={form.make}
              onChange={(e) => form.setMake(e.target.value)}
              placeholder="Toyota"
            />
          </Field>
          <Field label="Model">
            <Input
              value={form.model}
              onChange={(e) => form.setModel(e.target.value)}
              placeholder="Camry"
            />
          </Field>
        </div>
      )}
      <Field label="Mileage" hint="Miles on the odometer today. CarAPI prices by it.">
        <Input
          type="number"
          inputMode="numeric"
          min="0"
          value={form.miles}
          onChange={(e) => form.setMiles(e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <CheckboxField
        label="Read its value online"
        hint="From CarAPI, on the schedule in Settings › Car values. The higher of its two figures is recorded."
        checked={form.track}
        onCheckedChange={form.setTrack}
      />
    </>
  )
}
