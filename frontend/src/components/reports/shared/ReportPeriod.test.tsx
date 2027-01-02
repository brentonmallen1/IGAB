import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ReportPeriod } from './ReportPeriod'

describe('ReportPeriod', () => {
  it('states the days covered, then whatever the report adds', () => {
    render(
      <ReportPeriod start="2020-01-01" end="2020-03-31">
        {' · complete months'}
      </ReportPeriod>
    )
    expect(screen.getByText(/2020.*2020.* · complete months$/)).toBeInTheDocument()
  })

  it('draws nothing while there are no dates to state', () => {
    const { container } = render(<ReportPeriod start={undefined} end={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})
