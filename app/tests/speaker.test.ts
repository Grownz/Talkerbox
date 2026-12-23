// Run with `npm test`. Speaker queue and stop behaviour with fake synthesis, audio and avatar.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stubModules } from './hooks.ts'

interface Pending {
  text: string
  voice: string
  resolve: () => void
  reject: (e: Error) => void
}
interface FakeSource {
  stopped: boolean
  startAt?: number
  stopAt?: number
  onended: (() => void) | null
  connect(): void
  start(at?: number): void
  stop(at?: number): void
}
interface FakeGain {
  gain: {
    value: number
    /** Scheduled automation as [kind, value, time]. */
    events: [string, number, number][]
    setValueAtTime(v: number, t: number): void
    linearRampToValueAtTime(v: number, t: number): void
    cancelScheduledValues(t: number): void
  }
  connect(): void
}
const fake = {
  synth: [] as Pending[],
  sources: [] as FakeSource[],
  gains: [] as FakeGain[],
  puppet: [] as string[],
  /** Payloads sent to the avatar, in order, next to `puppet`'s event names. */
  sent: [] as { ev: string; payload: any }[],
  shown: false,
  ctx: null as { currentTime: number } | null,
  resync: [] as (() => any[])[],
  /** Mood detector calls (detector, text) and how to settle them. */
  classify: [] as { detector: string; text: string; resolve: (e: any) => void; reject: (e: Error) => void }[],
}
;(globalThis as any).__speakerFake = fake

// speaker.ts imports Tauri-backed modules: fakes record what it sends and let each test settle synthesis calls.
stubModules({
  './api': `const f = globalThis.__speakerFake
export const errText = (e) => String(e?.message ?? e)
export const api = { ttsSynthesize: (text, voice) => new Promise((resolve, reject) =>
  f.synth.push({ text, voice, reject, resolve: () => resolve({ wav: new ArrayBuffer(8), fallback: false }) })),
  emotionClassify: (detector, text) => new Promise((resolve, reject) => f.classify.push({ detector, text, resolve, reject })) }`,
  './avatar.svelte': `const f = globalThis.__speakerFake
export const avatarShown = () => f.shown
export const onResync = (r) => f.resync.push(r)
export const sendToPuppet = (ev, payload) => (f.puppet.push(ev), f.sent.push({ ev, payload }))`,
})

;(globalThis as any).AudioContext = class {
  currentTime = 0
  destination = {}
  constructor() {
    fake.ctx = this
  }
  resume() {
    return Promise.resolve()
  }
  getOutputTimestamp() {
    return {}
  }
  async decodeAudioData() {
    // One second of a tone, so the avatar data has an envelope of 50 hops.
    return { duration: 1, sampleRate: 16000, getChannelData: () => new Float32Array(16000).map((_, i) => Math.sin(i / 4) * 0.5) }
  }
  createGain() {
    const events: [string, number, number][] = []
    const g: FakeGain = {
      gain: {
        value: 1,
        events,
        setValueAtTime: (v, t) => void events.push(['set', v, t]),
        linearRampToValueAtTime: (v, t) => void events.push(['ramp', v, t]),
        cancelScheduledValues: (t) => void events.push(['cancel', 0, t]),
      },
      connect() {},
    }
    fake.gains.push(g)
    return g
  }
  createBufferSource() {
    const s: FakeSource = {
      stopped: false,
      onended: null,
      connect() {},
      start(at) {
        s.startAt = at
      },
      stop(at) {
        s.stopped = true
        s.stopAt = at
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
  fake.sent.length = 0
  fake.shown = false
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
  assert.equal(fake.gains[0].gain.value, 0.25) // the output gain; each sentence has its own after it, left at 1
  assert.equal(fake.gains[1].gain.value, 1)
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

test('without an avatar no detector is asked; an avatar that joins gets the mood of the word list', async () => {
  for (const d of ['gemma', 'encoder'] as const) {
    const { sp } = setup()
    sp.detector = d
    sp.feed('I am so happy! ')
    fake.synth[0].resolve()
    await tick()
    assert.equal(fake.classify.length, 0)
    assert.deepEqual(moods(), ['joy'])
    // Shown from now on: the next sentence is asked about.
    fake.shown = true
    sp.feed('Another one. ')
    await tick()
    assert.equal(fake.classify.length, 1)
  }
})

test('a detector answer that arrives before playback is used; a late or failed one falls back to the word list, in order', async () => {
  const { sp, log } = setup()
  fake.shown = true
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
  fake.shown = true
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
  fake.shown = true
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

// ---------- voice change while speaking ----------

const LONG = 'One two three four five six seven eight. '
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} != ${b}`)

test('a voice change before anything plays synthesises the sentence again with the new voice', async () => {
  const { sp, log } = setup()
  sp.voice = 'A'
  sp.feed('One. Two. ')
  assert.equal(fake.synth[0].voice, 'A')
  sp.voice = 'B'
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.sources.length, 0) // the old voice's audio is dropped
  assert.deepEqual([fake.synth[1].text.trim(), fake.synth[1].voice], ['One.', 'B'])
  fake.synth[1].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
  assert.deepEqual([fake.synth[2].text.trim(), fake.synth[2].voice], ['Two.', 'B'])
  assert.deepEqual(log.errors, [])
})

test('a voice change while silent only sets the voice; the same voice again changes nothing', async () => {
  const { sp } = setup()
  sp.voice = 'A'
  sp.voice = 'B'
  assert.equal(fake.synth.length, 0)
  assert.equal(fake.puppet.length, 0)
  sp.feed('One. ')
  assert.equal(fake.synth[0].voice, 'B')
  sp.voice = 'B'
  fake.synth[0].resolve()
  await tick()
  assert.equal(fake.sources.length, 1) // not dropped
  assert.equal(fake.synth.length, 1)
})

test('a voice change mid-sentence fades the old voice out and the rest of the sentence in with the new one', async () => {
  const { sp } = setup()
  fake.shown = true
  sp.voice = 'A'
  sp.feed(LONG + 'Next one. ')
  fake.synth[0].resolve()
  await tick()
  fake.synth[1].resolve()
  await tick()
  assert.equal(fake.sources[1].startAt, 1) // back to back
  fake.ctx!.currentTime = 0.25
  fake.sent.length = 0
  sp.voice = 'B'
  assert.ok(fake.sources[1].stopped) // "Next one." was not audible yet: cancelled and queued again
  assert.ok(!fake.sources[0].stopped) // the old voice goes on until the new one is ready
  assert.deepEqual(fake.sent.map((s) => s.ev), ['avatar://stop', 'avatar://sentence']) // and out of the mouth data
  const first = fake.synth[0].text
  const cutAt = first.indexOf('four') / first.length // 0.25 of the time, snapped to the next word
  assert.deepEqual([fake.synth[2].text, fake.synth[2].voice], [first.slice(first.indexOf('four')), 'B'])

  fake.sent.length = 0
  fake.synth[2].resolve()
  await tick()
  // gains: output, the old sentence, the cancelled one, the rest
  assert.deepEqual(fake.gains[1].gain.events.map((e) => e.slice(0, 2)), [['set', 1], ['ramp', 0]])
  near(fake.gains[1].gain.events[0][2], cutAt)
  near(fake.gains[1].gain.events[1][2], cutAt + 0.1)
  near(fake.sources[0].stopAt, cutAt + 0.1)
  near(fake.sources[2].startAt, cutAt)
  assert.deepEqual(fake.gains[3].gain.events.map((e) => e.slice(0, 2)), [['set', 0], ['ramp', 1]])
  near(fake.gains[3].gain.events[1][2], cutAt + 0.1)
  // The mouth: the old sentence ends at the fade, the rest starts at the cut.
  assert.deepEqual(fake.sent.map((s) => s.ev), ['avatar://stop', 'avatar://sentence', 'avatar://sentence'])
  const [, old, rest] = fake.sent.map((s) => s.payload)
  assert.equal(old.envelope.length, Math.ceil(((cutAt + 0.1 - 0) * 1000) / 20))
  assert.ok(rest.startMs > old.startMs && rest.envelope.length === 50)

  assert.deepEqual([fake.synth[3].text.trim(), fake.synth[3].voice], ['Next one.', 'B'])
  fake.synth[3].resolve()
  await tick()
  near(fake.sources[3].startAt, cutAt + 1) // after the rest
  assert.equal(sp.speaking, true)
})

test('a rest that is ready after the old sentence ended is dropped; the next sentence takes the new voice', async () => {
  const { sp } = setup()
  sp.voice = 'A'
  sp.feed(LONG + 'Next one. ')
  fake.synth[0].resolve()
  await tick()
  fake.ctx!.currentTime = 0.25
  sp.voice = 'B' // "Next one." is still being synthesised with A
  fake.synth[1].resolve()
  await tick()
  assert.deepEqual(fake.synth.slice(2).map((p) => p.voice), ['B']) // the rest first; A's "Next one." was dropped
  fake.ctx!.currentTime = 1
  fake.sources[0].onended!()
  fake.synth[2].resolve()
  await tick()
  assert.equal(fake.sources.length, 1) // the old voice had said it all
  assert.deepEqual([fake.synth[3].text.trim(), fake.synth[3].voice], ['Next one.', 'B'])
  fake.synth[3].resolve()
  await tick()
  assert.equal(fake.sources.length, 2)
  near(fake.sources[1].startAt, 1)
})

test('two quick voice changes: only the latest voice speaks the rest', async () => {
  const { sp } = setup()
  sp.voice = 'A'
  sp.feed(LONG)
  fake.synth[0].resolve()
  await tick()
  fake.ctx!.currentTime = 0.25
  sp.voice = 'B'
  sp.voice = 'C'
  fake.synth[1].resolve() // B's rest: outdated
  await tick()
  assert.deepEqual(fake.synth.map((p) => p.voice), ['A', 'B', 'C'])
  fake.synth[2].resolve()
  await tick()
  assert.equal(fake.sources.length, 2) // the old sentence and C's rest only
  assert.ok(fake.sources[0].stopAt! > 0.25)
  assert.equal(fake.synth.length, 3)
})

test('stop during a voice change ends everything; the new rest is never played', async () => {
  const { sp, log } = setup()
  fake.shown = true
  sp.voice = 'A'
  sp.feed(LONG)
  fake.synth[0].resolve()
  await tick()
  fake.ctx!.currentTime = 0.25
  sp.voice = 'B'
  sp.stop()
  assert.ok(fake.sources[0].stopped)
  fake.synth[1].resolve()
  await tick()
  assert.equal(fake.sources.length, 1)
  assert.equal(fake.puppet.at(-1), 'avatar://stop')
  assert.deepEqual(log.speaking, [true, false])
})
