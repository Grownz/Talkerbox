import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatText, licenceRows, licenceWarnings, needsRightsConfirm, rightsQuestion, type ModelMeta } from '../src/lib/model3d.ts'

const meta = (m: Partial<ModelMeta> = {}): ModelMeta => ({
  authors: ['Ann'],
  references: [],
  licenseUrl: 'https://vrm.dev/licenses/1.0/',
  avatarPermission: 'everyone',
  commercialUsage: 'personalNonProfit',
  creditNotation: 'unnecessary',
  modification: 'prohibited',
  allowRedistribution: 'yes',
  allowExcessivelyViolentUsage: 'no',
  allowExcessivelySexualUsage: 'unknown',
  allowAntisocialOrHateUsage: 'no',
  allowPoliticalOrReligiousUsage: 'yes',
  ...m,
})

test('licence rows use plain words and say "Not stated" for unknown values', () => {
  const rows = new Map(licenceRows(meta({ commercialUsage: 'unknown' })))
  assert.equal(rows.get('Use as an avatar'), 'Everyone')
  assert.equal(rows.get('Commercial use'), 'Not stated')
  assert.equal(rows.get('Changes'), 'Not allowed')
  assert.equal(rows.get('Sharing the model file'), 'Allowed')
  assert.equal(rows.get('Violent content'), 'Not allowed')
  assert.equal(rows.get('Sexual content'), 'Not stated')
})

test('exporting asks unless sharing is clearly allowed', () => {
  assert.equal(needsRightsConfirm(meta()), false)
  assert.equal(needsRightsConfirm(meta({ allowRedistribution: 'no' })), true)
  assert.equal(needsRightsConfirm(meta({ allowRedistribution: 'unknown' })), true)
  assert.match(rightsQuestion('Tiny', meta({ allowRedistribution: 'no' })), /"Tiny" does not allow sharing[\s\S]*Author: Ann/)
  assert.match(rightsQuestion('Tiny', meta({ allowRedistribution: 'unknown', authors: [], licenseUrl: undefined })), /does not say[\s\S]*the author[\s\S]*Licence: none given/)
})

test('warnings name missing authors, licences and credit duties', () => {
  assert.deepEqual(licenceWarnings(meta()), [])
  const w = licenceWarnings(meta({ authors: [], licenseUrl: undefined, creditNotation: 'required', allowRedistribution: 'unknown' }))
  assert.equal(w.length, 4)
  assert.match(w[0], /No author/)
  assert.match(w[1], /No licence/)
  assert.match(w[2], /name the author/)
  assert.match(w[3], /not stated/)
  assert.match(licenceWarnings(meta({ creditNotation: 'required' }))[0], /name Ann/)
  assert.match(licenceWarnings(meta({ creditNotation: 'unknown' }))[0], /credit/)
})

test('the list names the model format', () => {
  assert.equal(formatText({ format: 'vrm', specVersion: '1.0' }), 'VRM 1.0')
  assert.equal(formatText({ format: 'glb', specVersion: '2.0' }), 'GLB (glTF 2.0)')
  assert.equal(formatText({ format: 'pmx', specVersion: '2.1' }), 'MMD (PMX 2.1)')
  assert.equal(formatText({ format: 'fbx', specVersion: '7.4' }), 'FBX 7.4')
  assert.equal(formatText({ format: 'blend', specVersion: '4.2' }), 'Blender 4.2')
})

test('an MMD model points to the terms in its comment instead of saying there is no licence', () => {
  const mmd = meta({ authors: [], licenseUrl: undefined, creditNotation: 'unknown', allowRedistribution: 'unknown', comment: '利用規約: 再配布禁止' })
  const w = licenceWarnings(mmd)
  assert.ok(w.some((x) => /free text in the model comment/.test(x)))
  assert.ok(!w.some((x) => /No licence/.test(x)))
  assert.ok(needsRightsConfirm(mmd))
  assert.match(rightsQuestion('Miku', mmd), /Licence: see the terms of use in the model comment/)
})
