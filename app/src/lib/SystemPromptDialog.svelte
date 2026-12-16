<script lang="ts">
  import { onMount, tick } from 'svelte'
  import Icon from './Icon.svelte'
  import { MAX_PROMPT_CHARS, TEMPLATES, overLimit, promptError, templateById, type SystemPromptChoice } from './systemPrompts'

  let {
    model,
    current,
    onSave,
    onClose,
  }: {
    /** Display name of the model the prompt is for. */
    model: string
    current: SystemPromptChoice | undefined
    /** null = remove the prompt for this model. */
    onSave: (choice: SystemPromptChoice | null) => void
    onClose: () => void
  } = $props()

  // svelte-ignore state_referenced_locally (only the initial value is wanted; an unknown id shows as no template)
  let template = $state<string | null>(templateById(current?.template)?.id ?? null)
  // svelte-ignore state_referenced_locally
  let text = $state(current?.text ?? '')
  let dialog: HTMLElement | undefined = $state()

  // Typing or pasting past the limit is refused by `maxlength`; the field shakes and turns red to say why.
  let hit = $state(false)
  let hitTimer: ReturnType<typeof setTimeout> | undefined
  async function limitHit() {
    hit = false
    await tick() // restarts the animation when it is hit again
    hit = true
    clearTimeout(hitTimer)
    hitTimer = setTimeout(() => (hit = false), 900)
  }
  function onBeforeInput(e: InputEvent) {
    if (!e.inputType.startsWith('insert')) return
    const el = e.currentTarget as HTMLTextAreaElement
    const inserted = e.data ?? e.dataTransfer?.getData('text/plain') ?? '\n' // a line break has no data
    if (overLimit(el.value, el.selectionEnd - el.selectionStart, inserted.length)) limitHit()
  }

  const chosen = $derived(templateById(template))
  const error = $derived(promptError({ template, text }))
  const empty = $derived(!chosen && !text.trim())

  function save() {
    if (error) return
    onSave(empty ? null : { template, text: text.trim() })
  }

  onMount(() => dialog?.querySelector<HTMLElement>('input[type=radio]:checked')?.focus())

  // Escape closes; Tab and Shift+Tab stay inside the dialog.
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'Tab' && dialog) {
      const items = [...dialog.querySelectorAll<HTMLElement>('button, input, textarea, [tabindex="0"]')].filter(
        (el) => !(el as HTMLButtonElement).disabled && el.offsetParent && !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked),
      )
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
  }
</script>

<div class="scrim">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (keyboard handling for the whole dialog) -->
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="sp-title" tabindex="-1" bind:this={dialog} onkeydown={onKey}>
    <div class="dlg-head">
      <span class="ico acc"><Icon name="prompt" /></span>
      <h2 id="sp-title">System prompt for <span class="sp-model">{model}</span></h2>
      <button type="button" class="icon-only ghost" title="Close without changes (Escape)" aria-label="Close" onclick={onClose}><Icon name="x" /></button>
    </div>
    <div class="dlg-body">
      <p>Sent to the model before every message, from the next message on. It is not shown in the chat.</p>
      <fieldset class="sp-templates">
        <legend class="label">Template</legend>
        <label class="sp-opt">
          <input type="radio" name="sp-template" value={null} bind:group={template} />
          <span><b>No template</b><span class="muted">Only your own text below; leave it empty for no system prompt.</span></span>
        </label>
        {#each TEMPLATES as t (t.id)}
          <label class="sp-opt">
            <input type="radio" name="sp-template" value={t.id} bind:group={template} />
            <span><b>{t.name}</b><span class="muted">{t.description}</span></span>
          </label>
        {/each}
      </fieldset>
      {#if chosen}
        <label class="field">
          <span class="label">Template text <span class="muted">(sent as shown)</span></span>
          <textarea class="sp-preview" readonly rows="6" title="The template text; read-only">{chosen.text}</textarea>
        </label>
      {/if}
      <label class="field">
        <span class="label">{chosen ? 'Your additions' : 'Your system prompt'} <span class="muted">(optional)</span></span>
        <textarea
          bind:value={text}
          rows="4"
          maxlength={MAX_PROMPT_CHARS}
          class="sp-text"
          class:hit
          onbeforeinput={onBeforeInput}
          aria-describedby="sp-count"
          aria-invalid={!!error}
          title={chosen ? 'Added after the template text, separated by a blank line' : 'Sent as the whole system prompt'}
          placeholder={chosen ? 'e.g. Call me Sam.' : 'e.g. You are a patient language tutor.'}
        ></textarea>
        <span id="sp-count" class="help sp-count" class:err-text={!!error || hit} aria-live="polite">{text.length} / {MAX_PROMPT_CHARS} characters{hit ? ': limit reached' : ''}</span>
      </label>
      {#if error}<p class="err-text" role="alert">{error}</p>{/if}
    </div>
    <div class="dlg-foot">
      <button type="button" class="sp-clear" title="Remove the system prompt for this model" disabled={!current} onclick={() => onSave(null)}><Icon name="eraser" />Clear</button>
      <button type="button" title="Close without changes (Escape)" onclick={onClose}>Cancel</button>
      <button type="button" class="primary" title={error ? 'Shorten the text first' : empty ? 'Save: no system prompt for this model' : 'Use this system prompt from the next message on'} disabled={!!error} onclick={save}><Icon name="check" />Save</button>
    </div>
  </div>
</div>
