import { describe, expect, it } from 'vitest'
import { parseFrame } from './chatStream'

describe('parseFrame', () => {
  it('reads a token frame', () => {
    expect(parseFrame('event: token\ndata: {"delta":"hello"}')).toEqual({
      type: 'token',
      delta: 'hello',
    })
  })

  it('reads a start frame with the tools flag', () => {
    expect(parseFrame('event: start\ndata: {"conversation_id":"c1","tools":true}')).toEqual({
      type: 'start',
      conversation_id: 'c1',
      tools: true,
      // An older server does not say which model, or how much the
      // assistant may do; neither is an error.
      model: null,
      trust: null,
    })
    expect(
      parseFrame('event: start\ndata: {"conversation_id":"c1","tools":true,"trust":"unasked"}')
    ).toMatchObject({ trust: 'unasked' })
  })

  it('reads which model is answering', () => {
    expect(
      parseFrame('event: start\ndata: {"conversation_id":"c1","tools":true,"model":"gemma4:test"}')
    ).toMatchObject({ model: 'gemma4:test' })
  })

  it('reads the fill reading and its verdict off a usage frame', () => {
    expect(
      parseFrame(
        'event: usage\ndata: {"prompt_tokens":3000,"eval_tokens":96,"fill":0.86,"nearly_full":true}'
      )
    ).toEqual({
      type: 'usage',
      prompt_tokens: 3000,
      eval_tokens: 96,
      fill: 0.86,
      nearly_full: true,
    })
    // A frame without them: the meter has nothing to show, and says nothing.
    expect(parseFrame('event: usage\ndata: {"prompt_tokens":1,"eval_tokens":1}')).toMatchObject({
      fill: null,
      nearly_full: false,
    })
  })

  it('reads the summarising pair', () => {
    expect(parseFrame('event: summarising\ndata: {}')).toEqual({ type: 'summarising' })
    expect(parseFrame('event: summarised\ndata: {"ok":false}')).toEqual({
      type: 'summarised',
      ok: false,
    })
  })

  it('reads the thinking time, and a prose retraction', () => {
    expect(parseFrame('event: thought\ndata: {"ms":6200}')).toEqual({ type: 'thought', ms: 6200 })
    expect(parseFrame('event: thought\ndata: {}')).toEqual({ type: 'thought', ms: 0 })
    expect(parseFrame('event: retract\ndata: {}')).toEqual({ type: 'retract' })
  })

  it('keeps raw and resolved arguments on a tool result', () => {
    // The difference between these two is the whole point of showing them.
    const event = parseFrame(
      'event: tool_result\ndata: {"name":"spending_by_category","arguments":{"months":"3"},"resolved_arguments":{"months":3},"rows":12,"truncated":false}'
    )
    expect(event).toMatchObject({
      type: 'tool_result',
      result: { arguments: { months: '3' }, resolved_arguments: { months: 3 }, rows: 12 },
    })
  })

  it('reads thinking separately from prose', () => {
    // Typed, not a sentinel the client has to regex out of the answer.
    expect(parseFrame('event: thinking\ndata: {"delta":"let me check"}')).toEqual({
      type: 'thinking',
      delta: 'let me check',
    })
  })

  it('reads a proposed change, with its amounts as numbers', () => {
    // The stream carries decimals as strings; the card does arithmetic on
    // nothing, but formats a number.
    const frame =
      'event: action\ndata: {"id":"a1","kind":"set_assigned","status":"pending","auto":false,' +
      '"amount":"450.00","month":"2026-09-01","from_name":null,"to_name":"Groceries",' +
      '"previous":"400.00","error":null,"batch_id":null}'
    expect(parseFrame(frame)).toEqual({
      type: 'action',
      action: {
        id: 'a1',
        kind: 'set_assigned',
        status: 'pending',
        auto: false,
        amount: 450,
        month: '2026-09-01',
        from_name: null,
        to_name: 'Groceries',
        previous: 400,
        error: null,
        batch_id: null,
      },
    })
  })

  it('reads usage and done', () => {
    expect(parseFrame('event: usage\ndata: {"prompt_tokens":10,"eval_tokens":4}')).toEqual({
      type: 'usage',
      prompt_tokens: 10,
      eval_tokens: 4,
      fill: null,
      nearly_full: false,
    })
    expect(parseFrame('event: done\ndata: {"message_id":"m1"}')).toEqual({
      type: 'done',
      message_id: 'm1',
    })
  })

  it('reads an error frame', () => {
    expect(parseFrame('event: error\ndata: {"message":"Could not reach Ollama."}')).toEqual({
      type: 'error',
      message: 'Could not reach Ollama.',
    })
  })

  it('ignores an event kind it does not know', () => {
    // A newer server emitting something new is not an error here.
    expect(parseFrame('event: telepathy\ndata: {}')).toBeNull()
  })

  it('ignores a malformed frame rather than throwing mid-stream', () => {
    expect(parseFrame('event: token\ndata: not json')).toBeNull()
    expect(parseFrame('data: {"delta":"no event name"}')).toBeNull()
    expect(parseFrame('')).toBeNull()
  })

  it('tolerates a missing field', () => {
    expect(parseFrame('event: token\ndata: {}')).toEqual({ type: 'token', delta: '' })
  })
})
