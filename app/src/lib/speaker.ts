// Sentence-by-sentence speech: streamed text in, WebAudio playback out.
import { api, errText } from './api'
import { avatarShown, onResync, sendToPuppet } from './avatar.svelte'
import { moodOf, type Detector, type Emotion } from './emotion'
import { envelope } from './envelope'
import type { AvatarSentence } from './avatarQueue'
import { chunkLong, speakable, SpeechText } from './sentences'
import { visemes } from './viseme'
import { gainOf } from './volume'

const HOP_MS = 20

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
  voice = ''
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
  private queue: { text: string; emotion: () => Emotion }[] = []
  private gen = 0
  private working = false
  private sources = new Set<AudioBufferSourceNode>()
  /** Sentences scheduled and not yet over; `msg` is their avatar data, computed when first needed. */
  private live = new Set<{ buf: AudioBuffer; at: number; emotion: Emotion; msg?: AvatarSentence }>()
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
    // read while the sentence is synthesised and taken when it plays.
    const d = this.detector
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
    this.queue.push(...chunks.map((t) => ({ text: t, emotion })))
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
        const { text, emotion } = this.queue.shift()!
        try {
          const { wav, fallback } = await api.ttsSynthesize(text, this.voice, this.speed)
          if (fallback) this.onFallback(this.voice)
          if (gen !== this.gen) break
          this.unlock()
          const buf = await this.ctx!.decodeAudioData(wav)
          if (gen !== this.gen) break
          this.play(buf, emotion())
        } catch (e) {
          // A sentence cancelled by stop() (e.g. speech switched off) failing is no error worth reporting.
          if (gen === this.gen) this.onError(`Speech failed: ${errText(e)}`)
        }
      }
    } finally {
      this.working = false
      if (this.queue.length) void this.run()
      else this.update()
    }
  }

  private sentence(e: { buf: AudioBuffer; at: number; emotion: Emotion; msg?: AvatarSentence }): AvatarSentence {
    const { buf, at } = e
    const pcm = buf.getChannelData(0)
    e.msg ??= {
      startMs: epochAt(this.ctx!, at),
      hopMs: HOP_MS,
      envelope: envelope(pcm, buf.sampleRate, HOP_MS),
      ...visemes(pcm, buf.sampleRate, HOP_MS),
      source: this.source,
      ...(e.emotion.kind !== 'neutral' && { emotion: e.emotion }),
    }
    return { ...e.msg, sentMs: performance.timeOrigin + performance.now() }
  }

  /** Avatar data of the sentences still playing or waiting to play (for an avatar that joins mid-speech). */
  private activeSentences(): AvatarSentence[] {
    const now = this.ctx?.currentTime ?? 0
    return [...this.live].filter((e) => e.at + e.buf.duration > now).map((e) => this.sentence(e))
  }

  private play(buf: AudioBuffer, emotion: Emotion) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(this.out!)
    const at = Math.max(ctx.currentTime, this.nextStart)
    src.start(at)
    this.nextStart = at + buf.duration
    this.sources.add(src)
    const entry = { buf, at, emotion }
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
