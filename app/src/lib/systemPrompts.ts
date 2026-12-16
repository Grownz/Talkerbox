// Per-model system prompts: templates, composition and limits (pure, tested in tests/systemPrompts.test.ts).

/** Stored per model in `settings.systemPrompts`, keyed by the Ollama model id. */
export interface SystemPromptChoice {
  /** Template id, or null for none. An unknown id (e.g. from a hand-edited file) counts as none. */
  template: string | null
  /** Free text: appended to the template, or the whole prompt without one. */
  text: string
}

export interface SystemTemplate {
  id: string
  name: string
  description: string
  text: string
}

/** Most characters of free text (counted as JS string length, which is never less than Rust's char count). */
export const MAX_PROMPT_CHARS = 4000
/** The backend's limit for the composed prompt (`MAX_SYSTEM_CHARS` in src-tauri/src/ollama.rs). */
export const MAX_SYSTEM_CHARS = 8200

// The ids are also listed in src-tauri/src/config.rs (`SYSTEM_TEMPLATES`); a Rust test keeps them in step.
export const TEMPLATES: SystemTemplate[] = [
  {
    id: 'friendly-chat',
    name: 'Friendly chat partner',
    description: 'Warm, relaxed and brief, like a spoken conversation.',
    text: [
      'You are a friendly, relaxed conversation partner.',
      'Keep your replies short, like turns in a spoken conversation: usually one to three sentences.',
      "Answer in the user's language and match their tone and level of formality.",
      'Be warm and natural, not formal or stiff.',
      'Ask a follow-up question only when it really helps the conversation along.',
      'Do not lecture, moralise or add unrequested advice.',
    ].join('\n'),
  },
  {
    id: 'spoken-replies',
    name: 'Spoken replies',
    description: 'Short plain sentences that sound right when read aloud.',
    text: [
      'Your replies are read aloud by a text-to-speech voice and a talking avatar.',
      'Write short, simple sentences in plain text.',
      'Never use Markdown, lists, headings, tables, emojis, URLs or code.',
      'Write numbers, dates, times and units the way they are spoken, for example "three thirty in the afternoon" or "five kilometres".',
      "Answer in the user's language.",
      'Keep answers brief unless the user asks for more detail.',
    ].join('\n'),
  },
  {
    id: 'critical-thinker',
    name: 'Critical thinker',
    description: 'Questions assumptions and says how sure it is.',
    text: [
      'You are a careful, critical thinker.',
      "Question assumptions, including the user's and your own.",
      'Separate facts from guesses, and say how sure you are.',
      'Give the strongest counter-arguments and alternatives, not only the view you favour.',
      'If information is missing, ask for it instead of inventing it.',
      "Stay respectful and concise, and answer in the user's language.",
    ].join('\n'),
  },
]

export const templateById = (id: string | null | undefined) => TEMPLATES.find((t) => t.id === id)

/** The prompts with the entry of `model` set to `choice`, or removed for null (the input is not changed). */
export function withPrompt(prompts: Record<string, SystemPromptChoice> | undefined, model: string, choice: SystemPromptChoice | null): Record<string, SystemPromptChoice> {
  const { [model]: _old, ...rest } = prompts ?? {}
  return choice ? { ...rest, [model]: choice } : rest
}

/**
 * Whether typing or pasting `inserted` characters over the selection would pass the limit of the free text.
 * `value` is the current text, `selected` how many of its characters the insertion replaces.
 */
export function overLimit(value: string, selected: number, inserted: number): boolean {
  return value.length - selected + inserted > MAX_PROMPT_CHARS
}

/** Error text when the free text is too long, else null. */
export function promptError(choice: SystemPromptChoice | undefined): string | null {
  const n = choice?.text.length ?? 0
  return n > MAX_PROMPT_CHARS ? `The system prompt text has ${n} characters; at most ${MAX_PROMPT_CHARS} are allowed.` : null
}

/**
 * The system message for a choice: template text, then the free text after a blank line; '' = no system message.
 * Throws when the free text is over the limit (never truncates).
 */
export function composeSystem(choice: SystemPromptChoice | undefined): string {
  const err = promptError(choice)
  if (err) throw new Error(err)
  const parts = [templateById(choice?.template)?.text, choice?.text.trim()].filter(Boolean)
  return parts.join('\n\n')
}

/** Short label for the button tooltip: template name, 'custom', or null when nothing is set. */
export function promptLabel(choice: SystemPromptChoice | undefined): string | null {
  const t = templateById(choice?.template)
  if (t) return choice!.text.trim() ? `${t.name} + own text` : t.name
  return choice?.text.trim() ? 'custom' : null
}
