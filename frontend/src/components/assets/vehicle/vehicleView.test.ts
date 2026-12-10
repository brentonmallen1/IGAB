import { describe, expect, it } from 'vitest'
import { dayToTime } from '../../../utils/dates'
import {
  BAND_KEY,
  BEST_KEY,
  LOW_KEY,
  RECORDED_KEY,
  carChartRows,
  carName,
  carUpdate,
  decodedFacts,
  latestRange,
  rangeFacts,
} from './vehicleView'

const money = (n: number) => `$${n.toLocaleString('en-US')}`

describe('carName', () => {
  it('reads year, make and model as written', () => {
    expect(carName({ year: 2019, make: 'Toyota', model: 'Camry' })).toBe('2019 Toyota Camry')
  })
})

describe('latestRange', () => {
  it('is nothing before the first check', () => {
    expect(latestRange([])).toBeNull()
  })

  it('is the newest day, whatever order the days come in', () => {
    const r = latestRange([
      { date: '2026-12-10', low: 19800, high: 21400 },
      { date: '2026-11-10', low: 20100, high: 21900 },
    ])
    expect(r?.date).toBe('2026-12-10')
  })
})

describe('rangeFacts', () => {
  it('leads with the best case and gives the range it tops', () => {
    expect(rangeFacts({ date: '2026-12-10', low: 19800, high: 21400 }, money)).toEqual([
      { label: 'Best case', value: '$21,400' },
      { label: 'Range', value: '$19,800–$21,400' },
    ])
  })

  it('is one figure when only one landed, or both agreed', () => {
    expect(rangeFacts({ date: '2026-12-10', low: 21400, high: 21400 }, money)).toEqual([
      { label: 'Best case', value: '$21,400' },
    ])
  })

  it('is nothing before the first check', () => {
    expect(rangeFacts(null, money)).toEqual([])
  })
})

describe('carChartRows', () => {
  it('puts the band, the best case and the register on one axis, oldest first', () => {
    const rows = carChartRows(
      [
        { date: '2026-12-10', low: 19800, high: 21400 },
        { date: '2026-11-10', low: 20100, high: 21900 },
      ],
      [
        { date: '2026-11-10', value: 21900 },
        { date: '2026-11-20', value: 21000 },
      ]
    )
    expect(rows).toEqual([
      {
        t: dayToTime('2026-11-10'),
        [BAND_KEY]: [20100, 21900],
        [BEST_KEY]: 21900,
        [LOW_KEY]: 20100,
        [RECORDED_KEY]: 21900,
      },
      // A value typed on a day nobody read: no band that day.
      { t: dayToTime('2026-11-20'), [RECORDED_KEY]: 21000 },
      {
        t: dayToTime('2026-12-10'),
        [BAND_KEY]: [19800, 21400],
        [BEST_KEY]: 21400,
        [LOW_KEY]: 19800,
      },
    ])
  })
})

describe('decodedFacts', () => {
  it('is nothing for a car named by year, make and model', () => {
    expect(decodedFacts({ vin: null, fuel: null, decoded: null })).toEqual([])
  })

  it('lists the VIN, then what the decode knew, as labels', () => {
    expect(
      decodedFacts({
        vin: '1FAKECAR2TEST0001',
        fuel: 'petrol',
        decoded: { engine_kw: 151, transmission: 'automatic', body: 'sedan', drivetrain: 'awd' },
      })
    ).toEqual([
      { label: 'VIN', value: '1FAKECAR2TEST0001' },
      { label: 'Fuel', value: 'Petrol' },
      { label: 'Engine', value: '151 kW · 202 hp' },
      { label: 'Transmission', value: 'Automatic' },
      { label: 'Body', value: 'Sedan' },
      { label: 'Drivetrain', value: 'AWD' },
    ])
  })

  it('leaves out what the decode did not know', () => {
    expect(decodedFacts({ vin: '1FAKECAR2TEST0001', fuel: null, decoded: null })).toEqual([
      { label: 'VIN', value: '1FAKECAR2TEST0001' },
    ])
  })
})

describe('carUpdate', () => {
  const TODAY = '2026-12-10'
  const draft = {
    naming: 'names' as const,
    vin: '',
    year: '2019',
    make: 'Toyota',
    model: 'Camry',
    miles: '42000',
    track: true,
  }
  const saved = {
    make: 'Toyota',
    model: 'Camry',
    year: 2019,
    vin: null,
    fuel: null,
    decoded: null,
    odometer_miles: 42000,
    odometer_on: '2026-11-01',
    enabled: true,
    next_check_on: null,
    last_checked_at: null,
    last_error: null,
    last_error_at: null,
  }

  it('sends the three names, with the mileage as of today', () => {
    expect(carUpdate(draft, null, TODAY)).toEqual({
      body: {
        year: 2019,
        make: 'Toyota',
        model: 'Camry',
        odometer_miles: 42000,
        odometer_on: TODAY,
        enabled: true,
      },
    })
  })

  it('sends only the VIN when named by it, whatever the names hold', () => {
    const update = carUpdate({ ...draft, naming: 'vin', vin: ' 1FAKECAR2TEST0001 ' }, null, TODAY)
    expect(update).toEqual({
      body: { vin: '1FAKECAR2TEST0001', odometer_miles: 42000, odometer_on: TODAY, enabled: true },
    })
  })

  it('sends nothing for a new car left blank, either way', () => {
    expect(carUpdate({ ...draft, year: '', make: '', model: '' }, null, TODAY)).toBeNull()
    expect(carUpdate({ ...draft, naming: 'vin' }, null, TODAY)).toBeNull()
  })

  it('sends nothing when nothing moved, and keeps the mileage’s day', () => {
    expect(carUpdate(draft, saved, TODAY)).toBeNull()
    const vinCar = { ...saved, vin: '1FAKECAR2TEST0001' }
    expect(carUpdate({ ...draft, naming: 'vin', vin: vinCar.vin }, vinCar, TODAY)).toBeNull()
    const moved = carUpdate({ ...draft, track: false }, saved, TODAY)
    expect(moved && 'body' in moved && moved.body.odometer_on).toBe('2026-11-01')
  })

  it('sends the names when a car named by VIN is renamed by them', () => {
    const vinCar = { ...saved, vin: '1FAKECAR2TEST0001' }
    expect(carUpdate(draft, vinCar, TODAY)).not.toBeNull()
  })

  it('says what is missing', () => {
    expect(carUpdate({ ...draft, model: ' ' }, null, TODAY)).toEqual({
      problem: 'Give the year, make and model to read its value',
    })
    expect(carUpdate({ ...draft, naming: 'vin' }, saved, TODAY)).toEqual({
      problem: 'Give the VIN, or name it by year, make and model',
    })
    expect(carUpdate({ ...draft, miles: '4.5' }, null, TODAY)).toEqual({
      problem: 'Mileage is a whole number of miles',
    })
  })
})
