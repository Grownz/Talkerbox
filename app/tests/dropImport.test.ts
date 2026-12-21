import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dropKind, insideRect, isBlend, sortDrop } from '../src/lib/dropImport.ts'

test('images and character files are told apart by extension, in any case and with any separator', () => {
  assert.equal(dropKind('C:\\pics\\Anna.PNG'), 'image')
  assert.equal(dropKind('/home/a/b.jpeg'), 'image')
  assert.equal(dropKind('x.webp'), 'image')
  assert.equal(dropKind('D:\\Anna.tbavatar'), 'package')
  assert.equal(dropKind('Anna.TbAvatar'), 'package')
  assert.equal(dropKind('C:\\models\\Tiny.VRM'), 'model')
  assert.equal(dropKind('C:\\models\\Robo.glb'), 'model')
  // Passed on so the backend can explain that only self-contained .glb files work.
  assert.equal(dropKind('robo.GLTF'), 'model')
  // MMD: a .pmx or a .zip (the backend looks for the .pmx inside); older MMD files go on so the backend says why not.
  for (const f of ['D:\\mmd\\Miku.PMX', 'figure.zip', 'C:\\rigs\\Robot.FBX', 'old.pmd', 'dance.vmd', 'pose.vpd']) assert.equal(dropKind(f), 'model', f)
})

test('Blender files are models, converted by Blender (the backend checks the content)', () => {
  for (const f of ['C:\\rigs\\Figure.blend', 'figure.BLEND']) {
    assert.equal(dropKind(f), 'model', f)
    assert.equal(isBlend(f), true, f)
  }
  for (const f of ['figure.blend1', 'figure.glb', 'blend', 'C:\\x.blend\\a.fbx']) assert.equal(isBlend(f), false, f)
  assert.equal(dropKind('figure.blend1'), null) // Blender's backup copy
})

test('anything else, and files without a real extension, are not importable', () => {
  assert.equal(dropKind('notes.txt'), null)
  assert.equal(dropKind('C:\\dir.png\\file'), null)
  assert.equal(dropKind('.png'), null) // a hidden file called ".png", not an image
  // Any .zip is tried as an MMD model; a zipped character file gets the backend's hint to keep its .tbavatar name.
  assert.equal(dropKind('archive.tbavatar.zip'), 'model')
  assert.equal(dropKind(''), null)
})

test('a mixed drop keeps the importable files in order and names the rest', () => {
  const r = sortDrop(['C:\\a.png', 'C:\\doc.pdf', 'C:\\b.tbavatar', 'C:\\dir\\', 'C:\\c.vrm', 'C:\\d.glb', 'C:\\e.fbx'])
  assert.deepEqual(r.files, [
    { path: 'C:\\a.png', kind: 'image' },
    { path: 'C:\\b.tbavatar', kind: 'package' },
    { path: 'C:\\c.vrm', kind: 'model' },
    { path: 'C:\\d.glb', kind: 'model' },
    { path: 'C:\\e.fbx', kind: 'model' },
  ])
  assert.deepEqual(r.skipped, ['doc.pdf', 'C:\\dir\\'])
})

test('the drop position is physical px, the card rectangle CSS px', () => {
  const r = { left: 100, top: 50, right: 300, bottom: 200 }
  assert.equal(insideRect({ x: 150, y: 100 }, r, 1), true)
  assert.equal(insideRect({ x: 150, y: 100 }, r, 2), false) // 75, 50 is left of the card
  assert.equal(insideRect({ x: 400, y: 150 }, r, 2), true) // 200, 75
  assert.equal(insideRect({ x: 301, y: 100 }, r, 1), false)
})
