// Sentence-by-sentence speech: streamed text in, WebAudio playback out.
import { api, errText } from './api'
import { avatarShown, onResync, sendToPuppet } from './avatar.svelte'
import { isGreeting, moodOf, type Detector, type Emotion } from './emotion'
import { envelope } from './envelope'
import type { AvatarSentence } from './avatarQueue'
import { chunkLong, speakable, SpeechText } from './sentences'
import { visemes } from './viseme'
import { cutSentence, remainderAt } from './voiceSwitch'
import { gainOf } from './volume'

const HOP_MS = 20
/** Crossfade of a voice change mid-sentence (s): short, but long enough not to click. */
const FADE = 0.1

type Item = { text: string; emotion: () => Emotion; greet?: boolean; cut?: Cut }
/** A sentence scheduled and not yet over; `msg` is its avatar data, computed when first needed. */
type Live = {
  buf: AudioBuffer
  at: number
  emotion: Emotion
  greet?: boolean
  msg?: AvatarSentence
  text: string
  src: AudioBufferSourceNode
  gain: GainNode
  /** Context time its voice fades out at (a voice change cut it). */
  cutAt?: number
  /** Set on the rest of a sentence spoken with a new voice: what it replaces from when. */
  cut?: Cut
}
/** A voice change cuts `entry` at context time `at`; the rest of its text follows with the new voice. */
type Cut = { entry: Live; at: number }

/** Epoch ms at which audio scheduled for context time `at` reaches the speakers. */
function epochAt(ctx: AudioContext, at: number): number {
  const ts = ctx.getOutputTimestamp()
  // performanceTime is 0 until the output has started; fall back to currentTime + reported latency.
  const perf = ts.performanceTime
    ? ts.performanceTime + (at - (ts.contextTime ?? 0)) * 1000
    : performance.now() + (at - ctx.currentTime + (ctx.outputLatency || ctx.baseLatency || 0)) * 1000
  return performance.timeOrigin + perf
}

export class Speaker {
  private v = ''
  get voice() {
    return this.v
  }
  /** A change while speaking takes over from about the word being said (see switchVoice). */
  set voice(id: string) {
    if (id === this.v) return
    this.v = id
    this.switchVoice()
  }
  speed = 1
  /** Reads the mood of each sentence (Settings.avatarEmotion); the word list stands in until it answers. */
  detector: Detector = 'lexicon'
  onError: (msg: string) => void = () => {}
  /** The sidecar reported (X-TTS-Fallback) that it used the base model for this voice. */
  onFallback: (voice: string) => void = () => {}
  /** Called when speech starts (sentences queued, synthesising or playing) and when it is over. */
  onSpeaking: (on: boolean) => void = () => {}
  private on = false
  /** Sentences are queued, being synthesised or playing. */
  get speaking() {
    return this.on
  }

  private ctx: AudioContext | null = null
  private out: GainNode | null = null
  private level = 1
  /** Output volume in percent (0-100); takes effect at once, also for sentences already scheduled. */
  set volume(percent: number) {
    this.level = gainOf(percent)
    if (this.out) this.out.gain.value = this.level
  }
  private text = new SpeechText()
  private queue: Item[] = []
  private gen = 0
  private working = false
  /** The sentence being synthesised; `switches` counts voice changes, so a result for an old voice is dropped. */
  private inflight: Item | null = null
  private switches = 0
  /** Seconds the last synthesis took: how far ahead a voice change cuts the sentence being heard. */
  private synthSec = 0.5
  private sources = new Set<AudioBufferSourceNode>()
  private live = new Set<Live>()
  private nextStart = 0

  /** `source` tags this speaker's avatar events, so stopping it never clears another speaker's mouth. */
  private source: string
  constructor(source = 'chat') {
    this.source = source
    // An avatar that appears mid-speech (window opened or recreated, docked or undocked) asks for what is playing.
    onResync(() => this.activeSentences())
  }

  /** Call from a user gesture so the browser allows audio playback. */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext()
      this.out = this.ctx.createGain()
      this.out.gain.value = this.level
      this.out.connect(this.ctx.destination)
    }
    void this.ctx.resume()
  }

  /** Feeds streamed text; every completed sentence is queued for synthesis. */
  feed(text: string) {
    for (const s of this.text.feed(text)) this.enqueue(s)
  }

  /** Queues whatever text is left (end of reply). */
  flush() {
    for (const s of this.text.flush()) this.enqueue(s)
  }

  stop() {
    this.gen++
    this.queue = []
    this.inflight = null
    this.text = new SpeechText()
    for (const s of this.sources) s.stop()
    this.sources.clear()
    this.live.clear()
    this.nextStart = 0
    sendToPuppet('avatar://stop', { source: this.source })
    this.update()
  }

  private update() {
    const on = this.working || this.queue.length > 0 || this.sources.size > 0
    if (on !== this.on) this.onSpeaking((this.on = on))
  }

  private enqueue(raw: string) {
    const text = speakable(raw)
    if (!/[\p{L}\p{N}]/u.test(text)) return
    // The mood comes from the sentence as written (emoji and all), not from the cleaned-up text that is spoken. It is
    // read while the sentence is synthesised and taken when it plays. Only the avatar shows it: without one the word
    // list is enough (for an avatar that joins mid-speech).
    const d = avatarShown() ? this.detector : 'lexicon'
    const chunks = chunkLong(text)
    let left = chunks.length
    const gen = this.gen
    // Gemma shares Ollama with the chat model: one call at a time, and none for a sentence that has already played
    // (its answer would be unused) or that stop() dropped. The encoder is cheap and runs per sentence.
    const detect =
      d === 'lexicon'
        ? undefined
        : d === 'encoder'
          ? (t: string) => api.emotionClassify(d, t)
          : (t: string) => this.serial(() => (left > 0 && gen === this.gen ? api.emotionClassify(d, t) : Promise.reject(new Error('skipped'))))
    const mood = moodOf(raw, detect, d === 'encoder')
    const emotion = () => {
      left--
      return mood()
    }
    const greet = isGreeting(raw)
    // Only the first chunk carries the greeting: a pause before the next one must not wave again.
    this.queue.push(...chunks.map((t, i) => ({ text: t, emotion, greet: greet && i === 0 })))
    this.update()
    void this.run()
  }

  private classifying: Promise<unknown> = Promise.resolve()
  /** Runs `call` once the previous serial call has settled. */
  private serial<T>(call: () => Promise<T>): Promise<T> {
    const p = this.classifying.then(call)
    this.classifying = p.catch(() => {})
    return p
  }

  // Synthesis of the next sentence overlaps with playback of the current one.
  private async run() {
    if (this.working) return
    this.working = true
    const gen = this.gen
    try {
      while (this.queue.length && gen === this.gen) {
        const item = (this.inflight = this.queue.shift()!)
        const { text, emotion, greet } = item
        const switches = this.switches
        try {
          const voice = this.voice
          const t0 = performance.now()
          const { wav, fallback } = await api.ttsSynthesize(text, voice, this.speed)
          if (fallback) this.onFallback(voice)
          if (gen !== this.gen) break
          this.unlock()
          const buf = await this.ctx!.decodeAudioData(wav)
          if (gen !== this.gen) break
          // A voice change meanwhile has queued this text again for the new voice.
          if (switches !== this.switches) continue
          this.synthSec = (performance.now() - t0) / 1000
          if (item.cut) this.crossfade(item.cut, buf, text)
          else this.play(buf, emotion(), text, undefined, greet)
        } catch (e) {
          // A sentence cancelled by stop() (e.g. speech switched off) or by a voice change failing is no error to report.
          if (gen === this.gen && switches === this.switches) this.onError(`Speech failed: ${errText(e)}`)
        } finally {
          if (this.inflight === item) this.inflight = null
        }
      }
    } finally {
      this.working = false
      if (this.queue.length) void this.run()
      else this.update()
    }
  }

  private sentence(e: Live): AvatarSentence {
    const { buf, at } = e
    const pcm = buf.getChannelData(0)
    e.msg ??= {
      startMs: epochAt(this.ctx!, at),
      hopMs: HOP_MS,
      envelope: envelope(pcm, buf.sampleRate, HOP_MS),
      ...visemes(pcm, buf.sampleRate, HOP_MS),
      source: this.source,
      ...(e.emotion.kind !== 'neutral' && { emotion: e.emotion }),
      ...(e.greet && { greet: true }),
    }
    return { ...e.msg, sentMs: performance.timeOrigin + performance.now() }
  }

  /** Avatar data of the sentences still playing or waiting to play (for an avatar that joins mid-speech). */
  private activeSentences(): AvatarSentence[] {
    const now = this.ctx?.currentTime ?? 0
    return [...this.live].filter((e) => e.at + e.buf.duration > now).map((e) => this.sentence(e))
  }

  /*
   * Voice change mid-reply. Queued text is synthesised just in time, so it takes the new voice anyway; sentences
   * already scheduled but not yet audible, and the one being synthesised, are cancelled and queued again. The sentence
   * being heard is cut: where its voice will be once new audio is likely ready (now + the last synthesis time, twice
   * that while a synthesis is still running) is estimated from its text, assuming time runs in proportion to
   * characters, and snapped to the next word. That rest is synthesised with the new voice and crossfaded in (FADE) when
   * the old voice should reach the word, or as soon as it is ready if later; until then the old voice goes on. Limits:
   * the estimate ignores pauses and silence, so a word may be repeated or skipped; audio ready late repeats what the old
   * voice said meanwhile; a sentence that ends first (or nearly) is finished by the old voice and its rest is dropped.
   */
  private switchVoice() {
    if (!this.on) return
    this.switches++
    const now = this.ctx?.currentTime ?? 0
    const lead = this.synthSec * (this.inflight ? 2 : 1)
    const items: Item[] = []
    let playing: Live | undefined
    for (const e of [...this.live].sort((a, b) => a.at - b.at)) {
      if (e.at > now) {
        // Not heard yet: queued again (a crossfade into it is taken back, so the sentence it cuts plays on).
        if (e.cut) this.uncut(e.cut.entry)
        items.push({ text: e.text, emotion: () => e.emotion, greet: e.greet, cut: e.cut })
        e.src.onended = null
        e.src.stop()
        this.sources.delete(e.src)
        this.live.delete(e)
      } else if (e.cutAt === undefined && now < e.at + e.buf.duration) playing = e
    }
    const cancelled = items.length > 0
    // A rest still being synthesised for an earlier change is replaced by a fresh cut below.
    if (this.inflight && !this.inflight.cut) items.push(this.inflight)
    this.inflight = null
    const p = playing
    if (p && !items.some((i) => i.cut)) {
      const rest = remainderAt(p.text, (now + lead - p.at) / p.buf.duration)
      if (rest) items.unshift({ text: rest.text, emotion: () => p.emotion, cut: { entry: p, at: p.at + rest.at * p.buf.duration } })
    }
    this.queue = [...items, ...this.queue.filter((i) => !i.cut)]
    this.nextStart = Math.max(now, ...[...this.live].map((e) => e.cutAt ?? e.at + e.buf.duration))
    if (cancelled && avatarShown()) this.resendAvatar()
    void this.run()
  }

  /** Takes back a crossfade that has not started yet: `e` plays to its end again. */
  private uncut(e: Live) {
    if (e.cutAt === undefined) return
    e.cutAt = undefined
    e.gain.gain.cancelScheduledValues(0)
    e.gain.gain.value = 1
    // The last stop() call wins (Web Audio), so this replaces the stop at the fade.
    e.src.stop(e.at + e.buf.duration)
    e.msg = undefined
  }

  /** Fades `old` out and the rest of its text (`buf`, new voice) in, unless `old` is over or nearly over by then. */
  private crossfade({ entry: old, at }: Cut, buf: AudioBuffer, text: string) {
    const start = Math.max(this.ctx!.currentTime, at)
    if (!this.live.has(old) || start > old.at + old.buf.duration - FADE) return
    old.cutAt = start
    old.gain.gain.setValueAtTime(1, start)
    old.gain.gain.linearRampToValueAtTime(0, start + FADE)
    old.src.stop(start + FADE)
    // The mouth follows the old voice up to the fade, then the rest (sent by play()).
    old.msg = cutSentence(this.sentence(old), (start + FADE - old.at) * 1000)
    if (avatarShown()) this.resendAvatar()
    this.nextStart = start
    this.play(buf, old.emotion, text, { entry: old, at: start })
  }

  /** Replaces this speaker's sentences in the avatar after some were cancelled or cut. */
  private resendAvatar() {
    sendToPuppet('avatar://stop', { source: this.source })
    for (const s of this.activeSentences()) sendToPuppet('avatar://sentence', s)
  }

  private play(buf: AudioBuffer, emotion: Emotion, text: string, cut?: Cut, greet?: boolean) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = buf
    // Own gain per sentence, so a voice change can fade one out without touching the volume (`out`).
    const gain = ctx.createGain()
    src.connect(gain)
    gain.connect(this.out!)
    const at = Math.max(ctx.currentTime, this.nextStart)
    if (cut) {
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(1, at + FADE)
    }
    src.start(at)
    this.nextStart = at + buf.duration
    this.sources.add(src)
    const entry: Live = { buf, at, emotion, greet, text, src, gain, cut }
    this.live.add(entry)
    if (avatarShown()) sendToPuppet('avatar://sentence', this.sentence(entry))
    src.onended = () => {
      this.sources.delete(src)
      this.live.delete(entry)
      if (!this.sources.size) sendToPuppet('avatar://stop', { source: this.source })
      this.update()
    }
  }
}
