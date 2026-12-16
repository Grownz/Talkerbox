// Run with `npm test` (Node's built-in test runner with TypeScript type stripping).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_PROMPT_CHARS,
  MAX_SYSTEM_CHARS,
  TEMPLATES,
  composeSystem,
  promptError,
  overLimit,
  promptLabel,
  withPrompt,
} from '../src/lib/systemPrompts.ts'

const friendly = TEMPLATES.find((t) => t.id === 'friendly-chat')!

test('template plus free text are joined by a blank line', () => {
  assert.equal(composeSystem({ template: 'friendly-chat', text: '  Call me Sam.  ' }), `${friendly.text}\n\nCall me Sam.`)
  assert.equal(composeSystem({ template: 'friendly-chat', text: '' }), friendly.text)
  assert.equal(promptLabel({ template: 'friendly-chat', text: '' }), 'Friendly chat partner')
})

test('free text alone, and nothing at all', () => {
  assert.equal(composeSystem({ template: null, text: 'Be brief.' }), 'Be brief.')
  assert.equal(promptLabel({ template: null, text: 'Be brief.' }), 'custom')
  assert.equal(composeSystem({ template: null, text: '  \n ' }), '')
  assert.equal(composeSystem(undefined), '')
  assert.equal(promptLabel(undefined), null)
})

test('the free text limit is enforced without truncating', () => {
  const ok = 'a'.repeat(MAX_PROMPT_CHARS)
  assert.equal(promptError({ template: null, text: ok }), null)
  assert.equal(composeSystem({ template: null, text: ok }), ok)
  const long = { template: null, text: 'a'.repeat(MAX_PROMPT_CHARS + 1) }
  assert.match(promptError(long)!, /4001 characters; at most 4000/)
  assert.throws(() => composeSystem(long), /at most 4000/)
})

test('an unknown template id counts as no template', () => {
  assert.equal(composeSystem({ template: 'gone-template', text: 'x' }), 'x')
  assert.equal(composeSystem({ template: 'gone-template', text: '' }), '')
  assert.equal(promptLabel({ template: 'gone-template', text: '' }), null)
})

test('templates are distinct and the longest prompt fits the backend limit', () => {
  assert.equal(TEMPLATES.length, 3)
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, 3)
  for (const t of TEMPLATES) {
    assert.match(t.id, /^[a-z]+(-[a-z]+)*$/)
    assert.ok(!/[#*`]/.test(t.text), `${t.id} is plain text`)
    const longest = composeSystem({ template: t.id, text: 'a'.repeat(MAX_PROMPT_CHARS) })
    assert.ok(longest.length + 100 <= MAX_SYSTEM_CHARS, `${t.id}: ${longest.length}`)
  }
})

test("a model's prompt is set, replaced and removed without changing the others", () => {
  const a = { template: 'spoken-replies', text: '' }
  const b = { template: null, text: 'Call me Sam.' }
  const all = { m1: a, m2: b }
  assert.deepEqual(withPrompt(all, 'm1', null), { m2: b }) // deleting model m1 removes its prompt
  assert.deepEqual(withPrompt(all, 'm3', null), all)
  assert.deepEqual(withPrompt(all, 'm2', a), { m1: a, m2: a })
  assert.deepEqual(withPrompt(undefined, 'm1', b), { m1: b })
  assert.deepEqual(withPrompt(undefined, 'm1', null), {})
  assert.deepEqual(all, { m1: a, m2: b }, 'the input is not changed')
})

test('overLimit: typing or pasting past the limit, selections make room', () => {
  const full = 'x'.repeat(MAX_PROMPT_CHARS)
  assert.equal(overLimit(full, 0, 1), true)
  assert.equal(overLimit(full.slice(1), 0, 1), false)
  assert.equal(overLimit(full, 5, 5), false) // replaces a selection of the same size
  assert.equal(overLimit(full, 5, 6), true)
  assert.equal(overLimit('', 0, MAX_PROMPT_CHARS), false)
  assert.equal(overLimit('', 0, MAX_PROMPT_CHARS + 1), true)
})
