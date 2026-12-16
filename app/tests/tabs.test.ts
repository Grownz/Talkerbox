// Run with `npm test` (Node's built-in test runner with TypeScript type stripping).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tabFromKey } from '../src/lib/tabs.ts'

test('arrow keys wrap around, Home and End jump', () => {
  assert.equal(tabFromKey('ArrowRight', 0, 3), 1)
  assert.equal(tabFromKey('ArrowRight', 2, 3), 0)
  assert.equal(tabFromKey('ArrowLeft', 0, 3), 2)
  assert.equal(tabFromKey('ArrowLeft', 2, 3), 1)
  assert.equal(tabFromKey('Home', 2, 3), 0)
  assert.equal(tabFromKey('End', 0, 3), 2)
})

test('other keys and empty tablists do nothing', () => {
  for (const key of ['ArrowUp', 'ArrowDown', 'Enter', ' ', 'Tab', 'a']) assert.equal(tabFromKey(key, 1, 3), null)
  assert.equal(tabFromKey('ArrowRight', 0, 0), null)
})
