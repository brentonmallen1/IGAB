import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { floatingInset, useFloatingPanel } from './useFloatingPanel'

const root = () => document.documentElement.style

afterEach(() => {
  root().removeProperty('--chat-float-inset')
  root().removeProperty('--chat-float-top')
})

describe('useFloatingPanel', () => {
  it('the inset is the panel and its gap on either side', () => {
    expect(floatingInset(360)).toBe(376)
  })

  it('tells the page what it covers while it floats, and nothing once docked', () => {
    const { rerender } = renderHook(({ floating }) => useFloatingPanel(floating, 400), {
      initialProps: { floating: true },
    })
    expect(root().getPropertyValue('--chat-float-inset')).toBe('416px')
    rerender({ floating: false })
    expect(root().getPropertyValue('--chat-float-inset')).toBe('')
  })

  it('starts below wherever the header ends', () => {
    const header = document.createElement('header')
    header.className = 'header'
    Object.defineProperty(header, 'offsetTop', { value: 41 })
    Object.defineProperty(header, 'offsetHeight', { value: 52 })
    document.body.appendChild(header)
    renderHook(() => useFloatingPanel(true, 360))
    expect(root().getPropertyValue('--chat-float-top')).toBe('93px')
    header.remove()
  })
})
