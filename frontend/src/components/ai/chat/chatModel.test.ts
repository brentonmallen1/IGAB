import { describe, expect, it } from 'vitest'
import { effectiveModel, modelOptions, modelToSend } from './chatModel'

const model = (name: string, capabilities: string[]) => ({
  name,
  size: 1,
  capabilities,
  context_length: null,
})

describe('effectiveModel', () => {
  it('is the panel pick, then the chat, then the default', () => {
    expect(effectiveModel({ tabModel: 'a', conversationModel: 'b', defaultModel: 'c' })).toBe('a')
    expect(effectiveModel({ tabModel: null, conversationModel: 'b', defaultModel: 'c' })).toBe('b')
    expect(
      effectiveModel({ tabModel: undefined, conversationModel: null, defaultModel: 'c' })
    ).toBe('c')
    expect(
      effectiveModel({ tabModel: null, conversationModel: null, defaultModel: undefined })
    ).toBeNull()
  })
})

describe('modelToSend', () => {
  it('sends a pick the chat does not have yet', () => {
    expect(modelToSend({ tabModel: 'qwen3:test', conversationModel: null })).toBe('qwen3:test')
    expect(modelToSend({ tabModel: 'qwen3:test', conversationModel: 'gemma4:test' })).toBe(
      'qwen3:test'
    )
  })
  it('sends nothing when nothing was picked: the chat keeps following the default', () => {
    expect(modelToSend({ tabModel: null, conversationModel: null })).toBeNull()
    expect(modelToSend({ tabModel: undefined, conversationModel: 'gemma4:test' })).toBeNull()
  })
  it('sends nothing when the pick is what the chat already uses', () => {
    expect(modelToSend({ tabModel: 'gemma4:test', conversationModel: 'gemma4:test' })).toBeNull()
  })
})

describe('modelOptions', () => {
  it('says which models cannot look things up', () => {
    const options = modelOptions(
      [model('gemma4:test', ['completion', 'tools']), model('tiny:1b', ['completion'])],
      'gemma4:test'
    )
    expect(options).toEqual([
      { value: 'gemma4:test', label: 'gemma4:test' },
      { value: 'tiny:1b', label: "tiny:1b (can't look things up)" },
    ])
  })
  it('does not accuse a model that reports nothing', () => {
    expect(modelOptions([model('old:7b', [])], 'old:7b')[0].label).toBe('old:7b')
  })
  it('always offers the current model, even when the list could not be read', () => {
    expect(modelOptions(undefined, 'gemma4:test')).toEqual([
      { value: 'gemma4:test', label: 'gemma4:test' },
    ])
    expect(modelOptions([model('other:1b', ['tools'])], 'gemma4:test')[0].value).toBe('gemma4:test')
  })
  it('is empty when there is nothing to offer', () => {
    expect(modelOptions(undefined, null)).toEqual([])
  })
})
