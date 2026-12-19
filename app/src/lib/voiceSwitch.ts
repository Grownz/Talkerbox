// Where a voice change cuts into the sentence being heard (Speaker.switchVoice). Pure, so it is tested without Web Audio.
import type { AvatarSentence } from './avatarQueue.ts'

/**
 * The rest of `text` from the first word the voice reaches at fraction `frac` of the sentence's playing time, assuming
 * time runs in proportion to characters; `at` is where that word starts, as a fraction of the sentence. null when no
 * word with a letter or digit is left.
 */
export function remainderAt(text: string, frac: number): { text: string; at: number } | null {
  for (const m of text.matchAll(/\S+/g)) {
    if (m.index < frac * text.length) continue
    const rest = text.slice(m.index)
    return /[\p{L}\p{N}]/u.test(rest) ? { text: rest, at: m.index / text.length } : null
  }
  return null
}

/** `s` cut off `ms` after its start (its voice faded out there), so the avatar's mouth stops with the sound. */
export function cutSentence(s: AvatarSentence, ms: number): AvatarSentence {
  const n = Math.max(0, Math.ceil(ms / s.hopMs))
  return { ...s, envelope: s.envelope.slice(0, n), wide: s.wide?.slice(0, n), fric: s.fric?.slice(0, n), close: s.close?.slice(0, n) }
}
