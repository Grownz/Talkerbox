// Kokoro voice ids are '<lang><gender>_<name>' (see hexgrad/Kokoro-82M VOICES.md), e.g. af_heart, bm_george.
// Language packs add voices whose language comes from the sidecar (espeak-ng code).
// Kartoffel TinyVoca (German) voice ids are '<f|m|s><2 digits>', e.g. m10. The letter is the model's own label and does
// not match what is heard, so the picker shows a kind (female, male, studio) and a word assigned by listening to each voice.
// Pure module (no asset imports) so it can be unit-tested with `node --test`.

/** espeak-ng language code -> display name and ISO 3166 country code of the flag. */
export const ESPEAK: Record<string, { name: string; country: string }> = {
  'en-us': { name: 'American English', country: 'us' },
  'en-gb': { name: 'British English', country: 'gb' },
  en: { name: 'English', country: 'gb' },
  es: { name: 'Spanish', country: 'es' },
  'fr-fr': { name: 'French', country: 'fr' },
  fr: { name: 'French', country: 'fr' },
  hi: { name: 'Hindi', country: 'in' },
  it: { name: 'Italian', country: 'it' },
  ja: { name: 'Japanese', country: 'jp' },
  'pt-br': { name: 'Brazilian Portuguese', country: 'br' },
  pt: { name: 'Portuguese', country: 'pt' },
  cmn: { name: 'Mandarin Chinese', country: 'cn' },
  zh: { name: 'Chinese', country: 'cn' },
  de: { name: 'German', country: 'de' },
  nl: { name: 'Dutch', country: 'nl' },
  pl: { name: 'Polish', country: 'pl' },
  ru: { name: 'Russian', country: 'ru' },
  uk: { name: 'Ukrainian', country: 'ua' },
  cs: { name: 'Czech', country: 'cz' },
  ko: { name: 'Korean', country: 'kr' },
  ar: { name: 'Arabic', country: 'sa' },
  tr: { name: 'Turkish', country: 'tr' },
  sv: { name: 'Swedish', country: 'se' },
  da: { name: 'Danish', country: 'dk' },
  nb: { name: 'Norwegian', country: 'no' },
  fi: { name: 'Finnish', country: 'fi' },
  el: { name: 'Greek', country: 'gr' },
  hu: { name: 'Hungarian', country: 'hu' },
  ro: { name: 'Romanian', country: 'ro' },
  he: { name: 'Hebrew', country: 'il' },
  fa: { name: 'Persian', country: 'ir' },
  vi: { name: 'Vietnamese', country: 'vn' },
  id: { name: 'Indonesian', country: 'id' },
  th: { name: 'Thai', country: 'th' },
}

/** Kokoro voice-id prefix letter -> espeak-ng code. */
export const PREFIX_CODES: Record<string, string> = {
  a: 'en-us',
  b: 'en-gb',
  e: 'es',
  f: 'fr-fr',
  h: 'hi',
  i: 'it',
  j: 'ja',
  p: 'pt-br',
  z: 'cmn',
}

/** Language for an espeak-ng code, falling back to its base code (`de-at` -> `de`); null if unknown. */
export function languageInfo(code: string | null | undefined): { name: string; country: string } | null {
  if (!code) return null
  const c = code.toLowerCase()
  return ESPEAK[c] ?? ESPEAK[c.split('-')[0]] ?? null
}

/** Per-voice data from the sidecar's GET /voices `details`. */
export interface VoiceDetail {
  id: string
  pack: string | null
  language: string | null
  fallback: boolean
}

export interface VoiceInfo {
  id: string
  language: string
  /** Group heading in the picker: the pack name for pack voices, else the language. */
  group: string
  /** null = unknown language, shown with a neutral globe. */
  country: string | null
  gender: 'female' | 'male' | null
  /** e.g. 'Heart'; ids that do not follow the Kokoro pattern are shown as is. */
  name: string
  /** e.g. 'Heart (female)'; ids that do not follow the Kokoro pattern are shown as is. */
  label: string
  /** Spoken with the base model although its language is unknown. */
  fallback: boolean
  /** Kartoffel TinyVoca only: the characterising word, which orders the voices of a group. */
  word?: string
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

type TinyvocaKind = 'female' | 'male' | 'studio'

/** The model's own id letter, the fallback for a voice that is not in `TINYVOCA_TRAITS`. */
const TINYVOCA_KIND: Record<string, TinyvocaKind> = { f: 'female', m: 'male', s: 'studio' }

/** Kind and one characterising word per voice, assigned by listening (a test keeps the table complete). */
const TINYVOCA_TRAITS: Record<string, [TinyvocaKind, string]> = {
  f01: ['female', 'Student3'],
  f02: ['male', 'Funnystory4'],
  f03: ['female', 'Soothing'],
  f04: ['male', 'Storyteller6'],
  f05: ['male', 'Oldtimer'],
  f06: ['female', 'Soft'],
  f07: ['female', 'Announcer'],
  f11: ['male', 'Funnystory3'],
  f12: ['female', 'Sprint'],
  f13: ['female', 'Teacher'],
  f14: ['male', 'Announcer5'],
  f15: ['male', 'Tenor4'],
  f16: ['female', 'News4'],
  f18: ['male', 'Storyteller4'],
  f19: ['male', 'Tenor3'],
  f20: ['female', 'Slow'],
  f21: ['male', 'Tenor2'],
  f24: ['male', 'Storyteller5'],
  f25: ['female', 'Radio1'],
  f26: ['male', 'Announcer4'],
  f27: ['female', 'Student2'],
  f28: ['female', 'Radio2'],
  f29: ['female', 'Soft2'],
  f30: ['male', 'Funnystory5'],
  f31: ['female', 'News3'],
  f32: ['male', 'Oldtimer2'],
  m02: ['female', 'Warm'],
  m03: ['male', 'Tenor5'],
  m04: ['male', 'Tenor'],
  m06: ['female', 'News2'],
  m07: ['male', 'Storyteller1'],
  m08: ['studio', 'Radio4'],
  m09: ['studio', 'Radio5'],
  m10: ['studio', 'Radio6'],
  m11: ['female', 'News1'],
  m12: ['studio', 'News3'],
  m13: ['male', 'Announcer2'],
  m14: ['male', 'Announcer'],
  m15: ['studio', 'Radio2'],
  m16: ['studio', 'Fairytale'],
  m17: ['male', 'Advertising2'],
  m20: ['male', 'Sprint'],
  m21: ['studio', 'Radio3'],
  m22: ['studio', 'Weather'],
  m24: ['studio', 'Radio7'],
  m25: ['female', 'Softer'],
  m26: ['male', 'Reverb'],
  m27: ['female', 'Storyteller1'],
  m29: ['studio', 'News2'],
  m30: ['studio', 'News5'],
  m32: ['studio', 'News4'],
  s01: ['male', 'Obelix2'],
  s02: ['male', 'Storyteller7'],
  s03: ['studio', 'Hiss'],
  s04: ['studio', 'Tagesschau2'],
  s05: ['female', 'Warm2'],
  s06: ['female', 'Storyteller'],
  s07: ['male', 'Storyteller3'],
  s08: ['male', 'Obelix'],
  s09: ['studio', 'News6'],
  s10: ['studio', 'Radio1'],
  s11: ['studio', 'News1'],
  s12: ['male', 'Storyteller2'],
  s13: ['female', 'Soothing2'],
  s14: ['female', 'Student'],
  s15: ['male', 'Announcer6'],
  s16: ['male', 'Funnystory6'],
  s17: ['male', 'Advertising'],
  s18: ['studio', 'Hiss2'],
  s19: ['male', 'Funnystory2'],
  s20: ['male', 'Funnystory1'],
  s21: ['male', 'Announcer3'],
  s22: ['female', 'Student4'],
  s23: ['female', 'Child'],
}

export function voiceInfo(id: string, detail?: VoiceDetail, packName?: string): VoiceInfo {
  const tv = /^([fms])(\d{2})$/.exec(id)
  if (tv && detail?.language === 'de' && !detail.pack) {
    const [kind, word] = TINYVOCA_TRAITS[id] ?? [TINYVOCA_KIND[tv[1]], '']
    const gender = kind === 'studio' ? null : kind
    const name = word || id.toUpperCase()
    return { id, language: 'German', group: `German · ${kind}`, country: 'de', gender, name, label: `${name} (${kind})`, fallback: detail.fallback, word: name }
  }
  const m = /^([a-z])([fm])_(.+)$/.exec(id)
  const gender = m ? (m[2] === 'f' ? 'female' : 'male') : null
  const name = m ? m[3].split('_').map(capitalise).join(' ') : id
  const label = m ? `${name} (${gender})` : id
  const fallback = detail?.fallback ?? false
  if (detail?.pack) {
    const lang = languageInfo(detail.language)
    const language = lang?.name ?? detail.language ?? 'Other'
    return { id, language, group: packName ?? language, country: lang?.country ?? null, gender, name, label, fallback }
  }
  const lang = m ? languageInfo(PREFIX_CODES[m[1]]) : null
  const language = lang?.name ?? 'Other'
  return { id, language, group: language, country: lang?.country ?? null, gender, name, label, fallback }
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const byWord = (voices: VoiceInfo[]) =>
  voices.every((v) => v.word) ? [...voices].sort((a, b) => collator.compare(a.word!, b.word!) || a.id.localeCompare(b.id)) : voices

export interface VoiceGroup {
  name: string
  country: string | null
  voices: VoiceInfo[]
}

/** Groups voices: built-in languages in Kokoro order, then packs by name, then 'Other'. Voice order is kept, except for
 * Kartoffel TinyVoca: its voices are listed alphabetically by their word (numbers in order, the id breaks ties). */
export function groupVoices(ids: string[], details: VoiceDetail[] = [], packNames: Record<string, string> = {}): VoiceGroup[] {
  const byId = new Map(details.map((d) => [d.id, d]))
  const groups = new Map<string, VoiceInfo[]>()
  for (const id of ids) {
    const d = byId.get(id)
    const v = voiceInfo(id, d, d?.pack ? packNames[d.pack] : undefined)
    groups.set(v.group, [...(groups.get(v.group) ?? []), v])
  }
  const base = Object.values(PREFIX_CODES).map((c) => ESPEAK[c].name)
  const rank = (name: string) => (name === 'Other' ? 1000 : base.includes(name) ? base.indexOf(name) : 100)
  return [...groups.keys()]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((name) => ({ name, country: groups.get(name)![0].country, voices: byWord(groups.get(name)!) }))
}

/** Preferred voice when none is chosen or the chosen one is gone (e.g. after switching the engine). */
export const DEFAULT_VOICES = ['af_heart', 'm10']

/** The stored voice if the engine still offers it, else a default voice, else the first one (null if none). */
export function pickVoice(voices: string[], current: string | null): string | null {
  if (current && voices.includes(current)) return current
  return DEFAULT_VOICES.find((v) => voices.includes(v)) ?? voices[0] ?? null
}
