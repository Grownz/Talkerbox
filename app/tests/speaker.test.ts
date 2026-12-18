// Run with `npm test`. Speaker queue and stop behaviour with fake synthesis, audio and avatar.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stubModules } from './hooks.ts'

interface Pending {
  text: string
  resolve: () => void
  reject: (e: Error) => void
}
interface FakeSource {
  stopped: boolean
  onended: (() => void) | null
  connect(): void
  start(): void
  stop(): void
}
const fake = {
  synth: [] as Pending[],
  sources: [] as FakeSource[],
  gains: [] as { gain: { value: number } }[],
  puppet: [] as string[],
  resync: [] as (() => any[])[],
  /** Mood detector calls (detector, text) and how to settle them. */
  classify: [] as { detector: string; text: string; resolve: (e: any) => void; reject: (e: Error) => void }[],
}
;(globalThis as any).__speakerFake = fake

// speaker.ts imports Tauri-backed modules: fakes record what it sends and let each test settle synthesis calls.
stubModules({
  './api': `const f = globalThis.__speakerFake
export const errText = (e) => String(e?.message ?? e)
export const api = { ttsSynthesize: (text) => new Promise((resolve, reject) =>
  f.synth.push({ text, reject, resolve: () => resolve({ wav: new ArrayBuffer(8), fallback: false }) })),
  emotionClassify: (detector, text) => new Promise((resolve, reject) => f.classify.push({ detector, text, resolve, reject })) }`,
  './avatar.svelte': `export const avatarShown = () => false
export const onResync = (f) => globalThis.__speakerFake.resync.push(f)
export const sendToPuppet = (ev) => globalThis.__speakerFake.puppet.push(ev)`,
})

;(globalThis as any).AudioContext = class {
  currentTime = 0
  destination = {}
  resume() {
    return Promise.resolve()
  }
  getOutputTimestamp() {
    return {}
  }
  async decodeAudioData() {
    return { duration: 1, sampleRate: 16000, getChannelData: () => new Float32Array(16) }
  }
  createGain() {
    const g = { gain: { value: 1 }, connect() {} }
    fake.gains.push(g)
    return g
  }
  createBufferSource() {
    const s: FakeSource = {
      stopped: false,
      onended: null,
      connect() {},
      start() {},
      stop() {
        s.stopped = true
      },
    }
    fake.sources.push(s)
    return s
  }
}

const { Speaker } = await import('../src/lib/speaker.ts')
const tick = () => new Promise((r) => setImmediate(r))

function setup() {
  fake.synth.length = 0
  fake.sources.length = 0
  fake.gains.length = 0
  fake.puppet.length = 0
  fake.resync.length = 0
  fake.classify.length = 0
  const sp = new Speaker('test')
  const log = { errors: [] as string[], speaking: [] as boolean[] }
  sp.onError = (m) => log.errors.push(m)
  sp.onSpeaking = (on) => log.speaking.push(on)
  return { sp, log }
}

test('the volume set before the first sound applies, and a change reaches speech that is already playing', async () => {
  const { sp } = setup()
  sp.volume = 50
  sp.feed('One.')
  sp.flush()
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.gains.length, 1)
  assert.equal(fake.gains[0].gain.value, 0.25)
  sp.volume = 100
  assert.equal(fake.gains[0].gain.value, 1)
  sp.volume = 0
  assert.equal(fake.gains[0].gain.value, 0)
})

test('sentences are synthesised one at a time, in order, and played back to back', async () => {
  const { sp, log } = setup()
  sp.feed('One. Two. Thr')
  sp.flush()
  assert.deepEqual(log.speaking, [true])
  assert.deepEqual(fake.synth.map((p) => p.text.trim()), ['One.']) // the next waits for this one
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
  assert.deepEqual(fake.synth.map((p) => p.text.trim()), ['One.', 'Two.'])
  fake.synth[1].resolve()
  await tick()
  fake.synth[2].resolve()
  await tick()
  assert.equal(fake.synth[2].text.trim(), 'Thr')
  assert.equal(fake.sources.length, 3)
  assert.equal(sp.speaking, true) // still playing
  for (const s of fake.sources) s.onended!()
  assert.deepEqual(log.speaking, [true, false])
  assert.equal(log.errors.length, 0)
})

test('stop drops the queue, stops playback, and a late synthesis result is never played', async () => {
  const { sp, log } = setup()
  sp.feed('One. Two. Three. ')
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
  sp.stop()
  assert.ok(fake.sources[0].stopped)
  assert.ok(fake.puppet.includes('avatar://stop'))
  assert.equal(sp.speaking, true) // the synthesis of "Two." is still in flight
  fake.synth[1].resolve()
  await tick()
  assert.equal(fake.sources.length, 1) // not played
  assert.equal(fake.synth.length, 2) // "Three." was dropped
  assert.deepEqual(log.speaking, [true, false])
})

test('a failure of a cancelled sentence is not reported; a current one is, and speech goes on', async () => {
  const { sp, log } = setup()
  sp.feed('One. Two. ')
  sp.stop()
  fake.synth[0].reject(new Error('sidecar stopped'))
  await tick()
  assert.deepEqual(log.errors, [])

  sp.feed('Three. Four. ')
  fake.synth[1].reject(new Error('boom'))
  await tick()
  assert.deepEqual(log.errors, ['Speech failed: boom'])
  assert.equal(fake.synth[2].text.trim(), 'Four.')
  fake.synth[2].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
})

test('new text right after stop is spoken once the cancelled synthesis returns', async () => {
  const { sp } = setup()
  sp.feed('Old. ')
  sp.stop()
  sp.feed('New. ')
  assert.equal(fake.synth.length, 1) // one synthesis at a time
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.sources.length, 0) // the old sentence is discarded
  assert.equal(fake.synth[1].text.trim(), 'New.')
  fake.synth[1].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
})

test('an avatar that appears mid-speech gets the sentences still playing', async () => {
  const { sp } = setup()
  sp.feed('One. ')
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.puppet.filter((e) => e === 'avatar://sentence').length, 0) // no avatar was shown: nothing sent yet
  const active = fake.resync.flatMap((f) => f())
  assert.equal(active.length, 1)
  assert.equal(active[0].source, 'test')
  assert.ok(active[0].envelope.length > 0 && active[0].sentMs > 0)
  fake.sources[0].onended!()
  assert.equal(fake.resync.flatMap((f) => f()).length, 0) // over: nothing to hand on
})

test('the avatar gets the mood of what is said, neutral text carries none', async () => {
  const { sp } = setup()
  sp.feed('Das freut mich sehr! ')
  sp.feed('Der Zug fährt ab. ')
  sp.flush()
  fake.synth[0].resolve()
  await tick()
  fake.synth[1].resolve()
  await tick()
  const active = fake.resync.flatMap((f) => f())
  assert.equal(active.length, 2)
  assert.equal(active[0].emotion.kind, 'joy')
  assert.equal(active[1].emotion, undefined)
})

/** Moods of the sentences scheduled so far, as an avatar joining now would get them. */
const moods = () => fake.resync.at(-1)!().map((m) => m.emotion?.kind ?? 'neutral')

test('the word list alone asks no detector', async () => {
  const { sp } = setup()
  sp.feed('I am so happy! ')
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.classify.length, 0)
  assert.deepEqual(moods(), ['joy'])
})

test('a detector answer that arrives before playback is used; a late or failed one falls back to the word list, in order', async () => {
  const { sp, log } = setup()
  sp.detector = 'gemma'
  sp.feed('The printer is upstairs. I am so happy! What a lovely day. ')
  await tick()
  assert.deepEqual(fake.classify.map((c) => c.text.trim()), ['The printer is upstairs.']) // Gemma: one call at a time
  fake.classify[0].resolve({ kind: 'anger', strength: 0.6 }) // answered in time
  await tick()
  assert.deepEqual(fake.classify.map((c) => [c.detector, c.text.trim()]).at(-1), ['gemma', 'I am so happy!'])
  fake.classify[1].reject(new Error('Ollama is not running')) // failed: word list
  await tick()
  fake.synth[0].resolve()
  await tick()
  fake.synth[1].resolve()
  await tick()
  fake.synth[2].resolve() // its detector has not answered yet: word list, speech does not wait
  await tick()
  assert.equal(fake.sources.length, 3)
  fake.classify[2].resolve({ kind: 'sadness', strength: 0.5 }) // too late for a sentence already scheduled
  await tick()
  assert.deepEqual(moods(), ['anger', 'joy', 'neutral'])
  assert.deepEqual(log.errors, [])
})

test('Gemma is not asked about sentences that already played or were stopped', async () => {
  const { sp } = setup()
  sp.detector = 'gemma'
  sp.feed('One here. Two here. Three here. ')
  await tick()
  assert.equal(fake.classify.length, 1)
  fake.synth[0].resolve() // "One" plays before its answer; "Two" is synthesised meanwhile
  await tick()
  fake.synth[1].resolve()
  await tick()
  fake.classify[0].resolve({ kind: 'joy', strength: 0.5 }) // late; "Two" already played: skipped, "Three" is asked
  await tick()
  assert.deepEqual(fake.classify.map((c) => c.text.trim()), ['One here.', 'Three here.'])
  sp.stop()
  sp.feed('Four here. ')
  await tick()
  fake.classify[1].resolve({ kind: 'joy', strength: 0.5 })
  await tick()
  assert.deepEqual(fake.classify.map((c) => c.text.trim()), ['One here.', 'Three here.', 'Four here.']) // "Three" was dropped by stop
})

test('the encoder\'s neutral gives way to a thinking cue of the word list', async () => {
  const { sp } = setup()
  sp.detector = 'encoder'
  sp.feed('Hmm, maybe we should wait? Hmm, maybe later? ')
  fake.classify[0].resolve({ kind: 'neutral', strength: 0 })
  fake.classify[1].resolve({ kind: 'surprise', strength: 0.5 })
  await tick()
  fake.synth[0].resolve()
  await tick()
  fake.synth[1].resolve()
  await tick()
  assert.deepEqual(moods(), ['thinking', 'surprise'])
})
