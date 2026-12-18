// Sentence splitting for streamed speech. Pure module, tested with `node --test`.

// End of a sentence: . ! ? or an ellipsis followed by whitespace (optionally after a closing quote/bracket),
// CJK full-width terminators (no space follows them), or a newline.
const SENTENCE_END = /[.!?…]+["')\]]*\s+|[。！？]+|\n+/g

/** The sidecar rejects texts over 2000 characters; stay well below. */
export const MAX_CHUNK = 1500

/** Words that end in a dot without ending the sentence (lower case, without the dot). */
const ABBREVIATIONS = new Set(['ca', 'bzw', 'usw', 'etc', 'dr', 'prof', 'nr', 'vs', 'ggf', 'evtl', 'inkl', 'max', 'min', 'sog', 'mr', 'mrs', 'ms'])

/** Words after which "3." is an ordinal ("am 3. Mai"), the same triggers the German normaliser in the sidecar uses. */
const ORDINAL_TRIGGERS = new Set(['am', 'zum', 'vom', 'im', 'seit', 'ab', 'den', 'dem', 'des', 'der', 'die', 'das', 'einem', 'einen', 'eine', 'ein'])

/**
 * A single dot after an ordinal ("am 3. Mai"), a list number at the start of a line ("1. Step"), a lone letter
 * ("z. B.", "d. h.") or an abbreviation is no sentence end: read alone, such fragments sound broken and cost a
 * synthesis request each. A number elsewhere ("Kapitel 3. Dann ...") does end it.
 * shortcut: "Plan B. Then" is joined into one sentence; it is only read as one piece, so that is harmless.
 */
function continues(before: string, end: string): boolean {
  if (!/^\.[^\S\n]+$/.test(end)) return false
  const words = before.split(/\s+/).map((w) => w.replace(/^["'(\[]+/, ''))
  const word = words[words.length - 1]
  if (/^\d{1,3}$/.test(word)) return before.trim() === word || ORDINAL_TRIGGERS.has((words[words.length - 2] ?? '').toLowerCase())
  return /^\p{L}$/u.test(word) || ABBREVIATIONS.has(word.toLowerCase())
}

/** Splits off every complete sentence; `rest` is the unfinished tail to keep for the next chunk. */
export function splitSentences(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = []
  let from = 0
  SENTENCE_END.lastIndex = 0
  for (let m: RegExpExecArray | null; (m = SENTENCE_END.exec(text)); ) {
    if (continues(text.slice(from, m.index), m[0])) continue
    sentences.push(text.slice(from, m.index + m[0].length))
    from = m.index + m[0].length
  }
  return { sentences, rest: text.slice(from) }
}

/**
 * Streaming text -> speakable sentences, skipping fenced code blocks (lines starting with ```), even when a
 * fence marker arrives split across chunks. Inline `code` is left to the caller's markdown cleanup.
 */
export class SpeechText {
  private inFence = false
  /** Start of the current line while it may still turn out to be a fence marker. */
  private head = ''
  private mode: 'undecided' | 'prose' | 'skip' = 'undecided'
  private prose = ''

  /** Feeds a chunk; returns the sentences completed by it. */
  feed(text: string): string[] {
    for (const ch of text) {
      if (this.mode !== 'undecided') {
        if (this.mode === 'prose') this.prose += ch
        if (ch === '\n') this.mode = 'undecided'
        continue
      }
      this.head += ch
      if (ch === '\n') {
        this.endLine()
        continue
      }
      const t = this.head.trimStart()
      if ('```'.startsWith(t)) continue // '', '`', '``' or '```': could still be a fence marker
      if (t.startsWith('```')) {
        this.inFence = !this.inFence // marker line; the rest (e.g. a language tag) is skipped
        this.mode = 'skip'
      } else {
        this.mode = this.inFence ? 'skip' : 'prose'
        if (this.mode === 'prose') this.prose += this.head
      }
      this.head = ''
    }
    return this.take()
  }

  /** End of the reply: returns everything left (an unclosed fence stays skipped) and resets the state. */
  flush(): string[] {
    if (this.mode === 'undecided' && this.head) this.endLine()
    const out = this.take()
    if (this.prose.trim()) out.push(this.prose)
    this.inFence = false
    this.head = this.prose = ''
    this.mode = 'undecided'
    return out
  }

  private endLine() {
    if (this.head.trim().startsWith('```')) this.inFence = !this.inFence
    else if (!this.inFence) this.prose += this.head
    this.head = ''
    this.mode = 'undecided'
  }

  private take(): string[] {
    const { sentences, rest } = splitSentences(this.prose)
    this.prose = rest
    return sentences
  }
}

/**
 * Removes what should not be read aloud: code fences, HTML tags, link and image targets (label or alt text stay),
 * bare URLs, list bullets, rules and table separators, and the remaining Markdown markers.
 */
export function speakable(s: string): string {
  return s
    // A list number at the start ("1. Open") becomes "1) Open": the German speech engine reads that as "Erstens, Open"
    // (not as the ordinal "erster Open"), other engines as the plain number.
    .replace(new RegExp(`^\\s*(\\d{1,3})[.)]\\s+(?!(?:${MONTHS})(?!\\p{L}))`, 'u'), '$1) ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<?\b(?:https?|ftp):\/\/[^\s>)]+>?/g, ' ')
    .replace(/^\s*[-+*]\s+/gm, '')
    .replace(/[-=_*]{3,}|:?-{2,}:?/g, ' ')
    .replace(/[*_#>`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const MONTHS = 'Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember'

/** Cuts text longer than `max` at the last space or comma before the limit (hard cut if there is none). */
export function chunkLong(text: string, max = MAX_CHUNK): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    const window = rest.slice(0, max)
    const cut = Math.max(window.lastIndexOf(' '), window.lastIndexOf(','), window.lastIndexOf('，'))
    const at = cut > 0 ? cut + 1 : max
    out.push(rest.slice(0, at).trim())
    rest = rest.slice(at)
  }
  if (rest.trim()) out.push(rest.trim())
  return out
}
