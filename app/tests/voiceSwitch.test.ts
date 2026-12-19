// Run with `npm test`. Cut point and lip-sync trimming of a voice change mid-sentence.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cutSentence, remainderAt } from '../src/lib/voiceSwitch.ts'

const S = 'One two three four.' // 19 characters

test('the rest starts at the next word boundary at or after the estimated position', () => {
  assert.deepEqual(remainderAt(S, 0), { text: S, at: 0 })
  assert.deepEqual(remainderAt(S, 0.3), { text: 'three four.', at: 8 / 19 }) // 5.7 characters: inside "two"
  assert.deepEqual(remainderAt(S, 8 / 19), { text: 'three four.', at: 8 / 19 }) // exactly on a word start
  assert.deepEqual(remainderAt(S, -1), { text: S, at: 0 })
})

test('nothing is left near the end or when only punctuation remains', () => {
  assert.equal(remainderAt(S, 0.9), null)
  assert.equal(remainderAt(S, 1.5), null)
  assert.equal(remainderAt('Well — …', 0.5), null)
  assert.equal(remainderAt('', 0), null)
})

test('a cut sentence keeps its start and loses the hops after the cut', () => {
  const s = { startMs: 1000, hopMs: 20, envelope: [1, 2, 3, 4, 5], wide: [0, 0, 0, 0, 0], close: [1, 1, 1, 1, 1], source: 'chat' }
  const c = cutSentence(s, 50)
  assert.deepEqual(c.envelope, [1, 2, 3])
  assert.equal(c.wide!.length, 3)
  assert.equal(c.close!.length, 3)
  assert.equal(c.fric, undefined)
  assert.equal(c.startMs, 1000)
  assert.equal(s.envelope.length, 5) // the original is untouched
  assert.deepEqual(cutSentence(s, -10).envelope, [])
})
