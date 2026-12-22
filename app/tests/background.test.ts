import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BG_DEFAULT, backgroundCss, dragBackground, normBackground, shownBackground, storedBackground, zoomBackground } from '../src/lib/background.ts'

test('placement: defaults, clamping and nothing stored for the default', () => {
  assert.deepEqual(normBackground(), BG_DEFAULT)
  assert.deepEqual(normBackground({ scale: 9999, x: -9999, y: NaN }), { scale: 400, x: -150, y: 0 })
  assert.deepEqual(normBackground({ scale: '50' as unknown as number, x: 1.234 }), { scale: 100, x: 1.2, y: 0 })
  assert.equal(storedBackground(normBackground()), undefined)
  assert.deepEqual(storedBackground({ scale: 100, x: 0, y: 3 }), { scale: 100, x: 0, y: 3 })
})

test('dragging: the image follows the pointer at every size', () => {
  for (const scale of [50, 100, 400]) {
    const b = dragBackground({ scale, x: 5, y: -5 }, 40, -30, 400, 300)
    // The shift is scaled with the image, so on screen it is scale * shift * view size.
    assert.ok(Math.abs(((b.x - 5) / 100) * 400 * (scale / 100) - 40) < 1)
    assert.ok(Math.abs(((b.y + 5) / 100) * 300 * (scale / 100) + 30) < 1)
  }
  assert.deepEqual(dragBackground(BG_DEFAULT, 1e6, 0, 0, 0), { scale: 100, x: 150, y: 0 })
})

test('the wheel scales within the limits', () => {
  assert.ok(zoomBackground(BG_DEFAULT, -100).scale > 100)
  assert.equal(zoomBackground(BG_DEFAULT, 1e6).scale, 25)
})

test('css: covers the view by its width or its height', () => {
  assert.equal(backgroundCss({ scale: 50, x: 10, y: -5 }, 2), 'width:max(100cqw,200cqh);transform:translate(-50%,-50%) scale(0.5) translate(10cqw,-5cqh)')
})

test('only the transparent background shows the image', () => {
  assert.equal(shownBackground('transparent', 'background-1.png'), 'background-1.png')
  for (const bg of ['normal', 'green']) assert.equal(shownBackground(bg, 'background-1.png'), null)
  assert.equal(shownBackground('transparent', null), null)
})
