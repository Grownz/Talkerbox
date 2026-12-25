// Guesses the mood of a sentence from its words, punctuation and emoji (German and English), so the avatar can
// show it. A word list, not a model: it runs instantly, offline and without any download, and it only has to be
// right often enough for a smile or a frown to fit; neutral is the answer whenever the evidence is thin.
// Pure, unit-tested (tests/emotion.test.ts).

export type EmotionKind = 'neutral' | 'joy' | 'sadness' | 'anger' | 'surprise' | 'thinking'
export const MOODS = ['joy', 'sadness', 'anger', 'surprise', 'thinking'] as const
export type Mood = (typeof MOODS)[number]
export interface Emotion {
  kind: EmotionKind
  /** 0..1: how strongly the sentence shows it (a single clear word is about 0.4, two or an exclamation 0.7 and more). */
  strength: number
}
export const NEUTRAL: Emotion = { kind: 'neutral', strength: 0 }
/** Who reads the mood (Settings.avatarEmotion): this word list, Gemma 4 through Ollama, or the encoder in the sidecar. */
export type Detector = 'lexicon' | 'gemma' | 'encoder'

/** Word starts (so "freue", "freut" and "freuen" all match "freu") and whole words, per mood. Lower case. */
const STEMS: Record<Mood, string[]> = {
  joy: [
    'freu', 'froh', 'fröhl', 'glück', 'wunderbar', 'großartig', 'grossartig', 'fantastisch', 'herrlich', 'begeister', 'spaß', 'spass',
    'lach', 'lächel', 'gratul', 'juhu', 'hurra', 'prima', 'genial', 'super', 'klasse', 'liebe', 'lieben', 'happy', 'glad', 'great',
    'wonderful', 'awesome', 'fantastic', 'amazing', 'excellent', 'delight', 'enjoy', 'laugh', 'smile', 'congrat', 'hooray', 'yay',
    'haha', 'hihi', 'love', 'thank', 'danke', 'toll', 'schön', 'nice',
  ],
  sadness: [
    'traurig', 'trauer', 'leider', 'schade', 'bedauer', 'entschuldig', 'vermiss', 'einsam', 'weinen', 'weint', 'schmerz', 'verlust',
    'unglück', 'enttäusch', 'hoffnungslos', 'sorry', 'sad', 'unfortunate', 'regret', 'miss', 'lonely', 'cry', 'grief', 'pain', 'loss',
    'disappoint', 'hopeless', 'apolog', 'elend', 'verzweif',
  ],
  anger: [
    'wütend', 'wut', 'ärger', 'sauer', 'verdammt', 'mist', 'nervig', 'nervt', 'unverschämt', 'hass', 'frechheit', 'ekelhaft', 'genug',
    'angry', 'furious', 'annoy', 'hate', 'damn', 'outrage', 'stupid', 'rage', 'mad', 'enough', 'unacceptable', 'inakzeptabel',
  ],
  surprise: [
    'wow', 'oh', 'erstaun', 'überrasch', 'unglaublich', 'plötzlich', 'krass', 'wahnsinn', 'nanu', 'hoppla', 'huch', 'whoa', 'surpris',
    'incredible', 'unbelievable', 'suddenly', 'omg', 'gosh', 'sudden', 'tatsächlich', 'ernsthaft', 'really',
  ],
  thinking: [
    'hmm', 'hm', 'überleg', 'vielleicht', 'eventuell', 'möglicherweise', 'wahrscheinlich', 'eigentlich', 'nachdenk', 'warum', 'wieso',
    'weshalb', 'maybe', 'perhaps', 'possibly', 'probably', 'wonder', 'consider', 'whether', 'hmmm', 'ob', 'why', 'think', 'denke',
  ],
}
/** Words that must match whole (too short or too common as the start of other words). */
const EXACT = new Set(['oh', 'ob', 'hm', 'mad', 'miss', 'sad', 'mist', 'wut', 'love', 'nice', 'think', 'why', 'wow', 'omg', 'gosh', 'yay'])

const EMOJI: Record<Mood, string> = {
  joy: '😀😃😄😁😊🙂😍🥳🎉❤😂🤣👍😆😉',
  sadness: '😢😭☹🙁😞😔🥺',
  anger: '😠😡🤬',
  surprise: '😮😲😱🤯😯',
  thinking: '🤔🧐',
}

const NEGATIONS = new Set(['nicht', 'kein', 'keine', 'keinen', 'nie', 'niemals', 'not', 'never', 'no', "don't", "doesn't", "isn't", "wasn't", "can't", "won't", 'cannot'])
const OPPOSITE: Partial<Record<Mood, Mood>> = { joy: 'sadness', sadness: 'joy' }

function mood(word: string): Mood | null {
  for (const m of MOODS) for (const s of STEMS[m]) if (EXACT.has(s) ? word === s : word.startsWith(s)) return m
  return null
}

/** A sentence that opens with a greeting (German, English) or has a waving hand: the figure waves (gestureRecipes.ts). */
const GREETING =
  /^[^\p{L}]*(hallo|hi|hey|huhu|hello|servus|moin|(herzlich )?willkommen|welcome|grüß (dich|euch|gott)|guten (morgen|tag|abend)|good (morning|afternoon|evening))(?![\p{L}'-])/iu
export const isGreeting = (text: string) => GREETING.test(text) || text.includes('👋')

export function analyseEmotion(text: string): Emotion {
  const score: Record<Mood, number> = { joy: 0, sadness: 0, anger: 0, surprise: 0, thinking: 0 }
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? []
  words.forEach((w, i) => {
    const m = mood(w.replace(/^'+|'+$/g, ''))
    if (!m) return
    // "nicht froh" is not joy; for joy and sadness the opposite counts a little instead.
    const negated = words.slice(Math.max(0, i - 2), i).some((p) => NEGATIONS.has(p) || p.endsWith("n't"))
    if (!negated) score[m] += 1
    else if (OPPOSITE[m]) score[OPPOSITE[m]!] += 0.5
  })
  if (/tut mir leid|i'?m sorry/i.test(text)) score.sadness += 1
  for (const m of MOODS) for (const ch of EMOJI[m]) if (text.includes(ch)) score[m] += 1.5
  // Shouting: a word of capitals boosts anger, and joy or surprise when the words already point there.
  const shout = /\b\p{Lu}{3,}\b/u.test(text) ? 0.5 : 0
  const bangs = (text.match(/!/g) ?? []).length
  const excl = Math.min(1, bangs * 0.4) + shout
  if (/[?!]*\?[?!]*!|!+\?/.test(text)) score.surprise += 1
  if (/\?/.test(text)) score.thinking += 0.6
  if (/\.\.\.|…/.test(text)) {
    score.thinking += 0.4
    score.sadness += 0.3
  }
  let best: Mood | null = null
  for (const m of MOODS) if (score[m] >= 1 && (!best || score[m] > score[best])) best = m
  if (!best) return NEUTRAL
  const boost = best === 'joy' || best === 'anger' || best === 'surprise' ? excl * 0.5 : 0
  return { kind: best, strength: Math.min(1, 0.4 * score[best] + boost + (best === 'anger' || best === 'surprise' ? 0.1 : 0)) }
}

/**
 * Starts `detect` on a sentence and returns what to show when it plays: the detector's answer if it has arrived by
 * then, the word list's otherwise (also after a failure), so speech never waits for a detector. `wordsThink`: a
 * neutral answer gives way to the word list's "thinking" (for a detector without that class).
 */
export function moodOf(raw: string, detect?: (text: string) => Promise<Emotion>, wordsThink = false): () => Emotion {
  const words = analyseEmotion(raw)
  if (!detect) return () => words
  let got: Emotion | undefined
  detect(raw).then(
    (e) => (got = wordsThink && e.kind === 'neutral' && words.kind === 'thinking' ? words : e),
    () => {},
  )
  return () => got ?? words
}
