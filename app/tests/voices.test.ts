// Run with `npm test` (Node's built-in test runner with TypeScript type stripping).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { groupVoices, languageInfo, pickVoice, voiceInfo, type VoiceDetail } from '../src/lib/voices.ts'

// All 54 Kokoro v1.0 voices (hexgrad/Kokoro-82M VOICES.md).
const KOKORO_V1 = `af_heart af_alloy af_aoede af_bella af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky
am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa
bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis
jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo
zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang
ef_dora em_alex em_santa ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola pf_dora pm_alex pm_santa`.split(/\s+/)

test('every Kokoro v1.0 voice has a flag and gender', () => {
  assert.equal(KOKORO_V1.length, 54)
  for (const id of KOKORO_V1) {
    const v = voiceInfo(id)
    assert.ok(v.country, `no flag for ${id}`)
    assert.ok(v.gender, `no gender for ${id}`)
  }
})

test('labels and languages', () => {
  assert.deepEqual(voiceInfo('af_heart'), {
    id: 'af_heart',
    language: 'American English',
    country: 'us',
    gender: 'female',
    name: 'Heart',
    label: 'Heart (female)',
    group: 'American English',
    fallback: false,
  })
  assert.equal(voiceInfo('bm_george').country, 'gb')
  assert.equal(voiceInfo('pm_alex').language, 'Brazilian Portuguese')
  assert.equal(voiceInfo('zf_xiaoxiao').country, 'cn')
})

test('unknown voices fall back to a globe', () => {
  assert.equal(voiceInfo('xf_test').country, null)
  assert.equal(voiceInfo('xf_test').label, 'Test (female)')
  assert.deepEqual(voiceInfo('custom').country, null)
  assert.equal(voiceInfo('custom').label, 'custom')
})

test('grouping keeps language order and puts unknown last', () => {
  const g = groupVoices(['custom', 'bf_emma', 'af_heart', 'af_bella'])
  assert.deepEqual(
    g.map((x) => [x.name, x.voices.map((v) => v.id)]),
    [
      ['American English', ['af_heart', 'af_bella']],
      ['British English', ['bf_emma']],
      ['Other', ['custom']],
    ],
  )
})

test('espeak codes map to flags, with base-code fallback', () => {
  assert.equal(languageInfo('de')?.country, 'de')
  assert.equal(languageInfo('de-AT')?.country, 'de')
  assert.equal(languageInfo('ko')?.country, 'kr')
  assert.equal(languageInfo('uk')?.country, 'ua')
  assert.equal(languageInfo('cs')?.country, 'cz')
  assert.equal(languageInfo('xx'), null)
  assert.equal(languageInfo(null), null)
})

test('pack voices use the pack language and are grouped by pack name', () => {
  const details: VoiceDetail[] = [
    { id: 'martin', pack: 'de-martin', language: 'de', fallback: false },
    { id: 'af_heart', pack: null, language: 'en-us', fallback: false },
    { id: 'xm_odd', pack: null, language: null, fallback: true },
    { id: 'anna', pack: 'pl-anna', language: 'pl', fallback: false },
  ]
  const g = groupVoices(['xm_odd', 'anna', 'martin', 'af_heart'], details, { 'de-martin': 'German (Martin)' })
  assert.deepEqual(
    g.map((x) => [x.name, x.country, x.voices.map((v) => v.label)]),
    [
      ['American English', 'us', ['Heart (female)']],
      ['German (Martin)', 'de', ['martin']],
      ['Polish', 'pl', ['anna']], // pack name unknown -> language name
      ['Other', null, ['Odd (male)']],
    ],
  )
  assert.equal(voiceInfo('xm_odd', details[2]).fallback, true)
})

test('Kartoffel TinyVoca voices are German, grouped by the kind assigned by listening', () => {
  const ids = ['m10', 's01', 'f01', 'm02', 'f11']
  const details: VoiceDetail[] = ids.map((id) => ({ id, pack: null, language: 'de', fallback: false }))
  assert.deepEqual(
    groupVoices(ids, details).map((g) => [g.name, g.country, g.voices.map((v) => v.label)]),
    [
      ['German · female', 'de', ['Student3 (female)', 'Warm (female)']],
      ['German · male', 'de', ['Funnystory3 (male)', 'Obelix2 (male)']],
      ['German · studio', 'de', ['Radio6 (studio)']],
    ],
  )
  assert.equal(voiceInfo('m10', details[0]).gender, null) // studio has no gender
  assert.equal(voiceInfo('m02', details[3]).gender, 'female') // the model's m is not what is heard
  assert.equal(voiceInfo('f11', details[4]).name, 'Funnystory3') // the id is not shown
  // Without the sidecar's German detail the id is not taken for a TinyVoca voice.
  assert.equal(voiceInfo('m10').group, 'Other')
  // An id the table does not know keeps the model's own kind.
  const odd: VoiceDetail = { id: 'm99', pack: null, language: 'de', fallback: false }
  assert.deepEqual([voiceInfo('m99', odd).label, voiceInfo('m99', odd).group], ['M99 (male)', 'German · male'])
  // Inside a group the words are sorted alphabetically, numbers in order.
  const order = ['m14', 'f26', 'f14', 'm10'] // male: Announcer, Announcer5 (f14), Announcer4 (f26); studio: Radio6
  const g = groupVoices(order, order.map((id) => ({ id, pack: null, language: 'de', fallback: false })))
  assert.deepEqual(g.flatMap((x) => x.voices.map((v) => v.id)), ['m14', 'f26', 'f14', 'm10'])
})

test('every TinyVoca voice of the sidecar has a kind and a word', () => {
  const py = readFileSync(new URL('../../tts-sidecar/tinyvoca.py', import.meta.url), 'utf8')
  // The sidecar lists f/m ids as numbers and s01-s23 as a range.
  const ids = [
    ...[...py.matchAll(/f"([fm])\{n:02d\}" for n in \(([\d,\s]+)\)/g)].flatMap((m) => m[2].split(',').filter((n) => n.trim()).map((n) => m[1] + n.trim().padStart(2, '0'))),
    ...Array.from({ length: 23 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`),
  ]
  assert.equal(ids.length, 74)
  const details: VoiceDetail[] = ids.map((id) => ({ id, pack: null, language: 'de', fallback: false }))
  const infos = ids.map((id, i) => voiceInfo(id, details[i]))
  assert.ok(infos.every((v) => v.word && v.word !== v.id.toUpperCase()), 'a voice has no word')
  const kinds = infos.map((v) => `${v.group}|${v.word!.toLowerCase()}`)
  assert.equal(new Set(kinds).size, kinds.length, 'two voices of one kind share a word')
  const count = (k: string) => infos.filter((v) => v.group === `German · ${k}`).length
  assert.deepEqual([count('female'), count('male'), count('studio')], [24, 32, 18])
})

test('a voice the engine does not offer falls back to a default', () => {
  const kokoro = ['af_bella', 'af_heart', 'bm_george']
  const tinyvoca = ['f01', 'm02', 'm10', 's01']
  assert.equal(pickVoice(kokoro, 'bm_george'), 'bm_george')
  assert.equal(pickVoice(tinyvoca, 'bm_george'), 'm10') // switched to TinyVoca
  assert.equal(pickVoice(kokoro, 'm10'), 'af_heart') // and back
  assert.equal(pickVoice(['zz_a', 'zz_b'], null), 'zz_a')
  assert.equal(pickVoice([], 'af_heart'), null)
})
