import { describe, expect, it } from 'vitest'
import { scrollEdges } from './scrollEdges'

describe('scrollEdges', () => {
  it('says nothing when the content fits', () => {
    expect(scrollEdges({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 })).toEqual({
      above: false,
      below: false,
    })
  })

  it('says there is more below at the top of a long body', () => {
    expect(scrollEdges({ scrollTop: 0, scrollHeight: 900, clientHeight: 400 })).toEqual({
      above: false,
      below: true,
    })
  })

  it('says both in the middle', () => {
    expect(scrollEdges({ scrollTop: 200, scrollHeight: 900, clientHeight: 400 })).toEqual({
      above: true,
      below: true,
    })
  })

  it('treats a half-pixel short of the end as the end', () => {
    expect(scrollEdges({ scrollTop: 499.5, scrollHeight: 900, clientHeight: 400 })).toEqual({
      above: true,
      below: false,
    })
  })
})
