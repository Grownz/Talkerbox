<script lang="ts">
  // "Edit model" for a 3D character: which model expression drives each mouth shape, blink and mood, which joint is
  // which bone (plain glTF models), light, outline, shadow, camera and the spring-bone collider size, with a live preview of the real 3D view (vrmPuppet.ts, loaded
  // lazily like in the avatar window) driven by the same PoseGen path. Saved as `look3d` in rig.json (look3d.ts).
  import { ask } from '@tauri-apps/plugin-dialog'
  import { onMount } from 'svelte'
  import { api, errText, type Settings } from './api'
  import { EnvelopeQueue, type AvatarSentence } from './avatarQueue'
  import { MOODS, type Mood } from './emotion'
  import { testEnvelope } from './envelope'
  import Icon from './Icon.svelte'
  import { BONE_TARGETS, FRAMINGS, LIGHT_PRESETS, LIMITS, TARGETS, autoMap, defaultLook3d, normLook3d, resolveMap, type Look3d, type Target } from './look3d'
  import { missingExpressionPresets } from './pose3d'
  import { PoseGen } from './poseGen'
  import type { Rig } from './rig'
  import { notice3d } from './view3d'
  import { testVisemes } from './viseme'
  import type { BoneTarget } from './look3d'
  import type { VrmPuppet } from './vrmPuppet'

  let { rig, settings, onClose, onSaved }: { rig: Rig; settings: Settings; onClose: () => void; onSaved: (r: Rig) => void } = $props()

  const LABELS: Record<Target, string> = {
    aa: 'Mouth A (aa)',
    ih: 'Mouth I (ih)',
    ee: 'Mouth E (ee)',
    oh: 'Mouth O (oh)',
    ou: 'Mouth U (ou)',
    blink: 'Blink',
    happy: 'Joy (happy)',
    sad: 'Sadness (sad)',
    angry: 'Anger (angry)',
    surprised: 'Surprise (surprised)',
    lookUp: 'Look up (thinking)',
  }
  const MOOD_LABELS: Record<Mood, string> = { joy: 'Joy', sadness: 'Sadness', anger: 'Anger', surprise: 'Surprise', thinking: 'Thinking' }
  const PRESET_LABELS = { neutral: 'Neutral', warm: 'Warm', cool: 'Cool', dim: 'Dim' }
  const FRAMING_LABELS = { auto: 'Auto (by window shape)', bust: 'Head and chest', full: 'Whole figure' }
  const BONE_LABELS: Record<string, string> = {
    head: 'head',
    leftUpperArm: 'left upper arm',
    rightUpperArm: 'right upper arm',
    leftLowerArm: 'left forearm',
    rightLowerArm: 'right forearm',
  }
  const BONE_NAMES: Record<BoneTarget, string> = {
    hips: 'Hips',
    spine: 'Spine',
    chest: 'Chest',
    neck: 'Neck',
    head: 'Head',
    leftUpperArm: 'Left upper arm',
    leftLowerArm: 'Left forearm',
    leftHand: 'Left hand',
    rightUpperArm: 'Right upper arm',
    rightLowerArm: 'Right forearm',
    rightHand: 'Right hand',
  }

  // svelte-ignore state_referenced_locally (the editor works on its own copy; the card reopens it for another character)
  let base = $state<Rig>(rig)
  let draft = $state<Look3d>(defaultLook3d())
  let clean = $state('')
  let loaded = $state(false)
  let saving = $state(false)
  let status = $state('')
  let failed = $state(false)
  let puppet = $state.raw<VrmPuppet | null>(null)
  let names = $state<string[]>([])
  let lookAt = $state(true)
  let traits = $state<VrmPuppet['traits']>({ outline: true, springs: true, missingBones: [], skeleton: null })
  /** MMD and FBX models: textures that are missing or could not be converted (from the manifest). */
  let missingTextures = $state<string[]>([])
  let host: HTMLDivElement
  let dialog: HTMLDivElement

  // Preview controls: talking (a silent test sentence, repeated), and a mood held at a strength.
  let talking = $state(false)
  let mood = $state<Mood | 'neutral'>('neutral')
  let strength = $state(100)

  const key = () => JSON.stringify(draft)
  const dirty = $derived(loaded && key() !== clean)
  const auto = $derived(autoMap(names))
  const resolved = $derived(resolveMap(draft.map, names))
  const targets = $derived(TARGETS.filter((t) => t !== 'lookUp' || !lookAt))
  const missing = $derived(loaded ? missingExpressionPresets(targets.filter((t) => resolved[t]), lookAt) : [])

  /** Select value of a target: `a:` detected, `n:` none, `e:<name>` a chosen expression. */
  const jointLabel = (key: string | undefined) => (key === undefined ? 'none found' : (traits.skeleton?.joints.find((j) => j.key === key)?.label ?? key))
  /** The Auto choice of a bone: its found joint, unless another bone was given that joint. */
  function autoText(b: BoneTarget) {
    const key = traits.skeleton?.auto[b]
    const taken = BONE_TARGETS.find((o) => o !== b && draft.bones[o] === key)
    return key !== undefined && taken ? `none: ${jointLabel(key).split(' ')[0]} is the ${BONE_NAMES[taken].toLowerCase()}` : jointLabel(key)
  }
  const guessed = $derived(Object.keys(traits.skeleton?.guessed ?? {}) as BoneTarget[])
  function chooseBone(b: BoneTarget, v: string) {
    if (v === '') delete draft.bones[b]
    else draft.bones[b] = v
  }

  const choice = (t: Target) => (draft.map[t] === undefined ? 'a:' : draft.map[t] === '' ? 'n:' : `e:${draft.map[t]}`)
  function choose(t: Target, v: string) {
    if (v === 'a:') delete draft.map[t]
    else draft.map[t] = v === 'n:' ? '' : v.slice(2)
  }

  $effect(() => {
    const look = $state.snapshot(draft) as Look3d
    puppet?.setLook(look)
  })
  $effect(() => puppet?.springs(settings.avatar3dStiffness, settings.avatar3dDamping))

  // The preview: loaded at the start and again when the bone choices change (the humanoid is built at load).
  let alive = true
  let shownBones = ''
  let reloads = 0
  let bytes: Promise<ArrayBuffer> | null = null
  async function loadPreview() {
    const bones = $state.snapshot(draft.bones) as Look3d['bones']
    shownBones = JSON.stringify(bones)
    const token = ++reloads
    const { loadVrm, release, VrmPuppet } = await import('./vrmPuppet')
    const v = await loadVrm(() => (bytes ??= api.avatarModel(rig.id)).then((b) => b.slice(0)), bones)
    if (!alive || token !== reloads) return release(v.renderer, v.scene)
    puppet?.destroy()
    const p = new VrmPuppet(host, v, false, `Preview of ${base.name}`, $state.snapshot(draft) as Look3d)
    names = p.expressions.names
    lookAt = p.expressions.lookAt
    traits = p.traits
    puppet = p
  }
  $effect(() => {
    if (loaded && JSON.stringify(draft.bones) !== shownBones)
      loadPreview().catch((e) => {
        failed = true
        status = `The preview could not be reloaded: ${errText(e)}`
      })
  })

  function resetCamera() {
    const d = defaultLook3d()
    Object.assign(draft, { framing: d.framing, zoom: d.zoom, pan: d.pan })
  }
  function resetAll() {
    draft = defaultLook3d()
  }

  async function save() {
    if (saving || !loaded || !dirty) return
    saving = true
    failed = false
    try {
      base = await api.avatarSave({ ...base, look3d: $state.snapshot(draft) as Look3d })
      draft = normLook3d(base.look3d)
      clean = key()
      status = 'Saved. The avatar window shows the new settings.'
      onSaved(base)
    } catch (e) {
      failed = true
      status = `Saving failed: ${errText(e)}`
    } finally {
      saving = false
    }
  }

  async function requestClose() {
    if (
      dirty &&
      !(await ask('Close the model editor and discard your unsaved changes?', { title: 'Unsaved changes', kind: 'warning', okLabel: 'Discard', cancelLabel: 'Keep editing' }))
    )
      return
    onClose()
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      void requestClose()
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      void save()
    } else if (e.key === 'Tab') {
      // Tab and Shift+Tab stay inside the dialog (as in SystemPromptDialog.svelte).
      const items = [...dialog.querySelectorAll<HTMLElement>('button, input, select')].filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent)
      const [first, last] = [items[0], items[items.length - 1]]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
  }

  onMount(() => {
    const prev = document.activeElement as HTMLElement | null
    dialog.focus()
    let raf = 0
    const queue = new EnvelopeQueue()
    const now = () => performance.timeOrigin + performance.now()
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const gen = new PoseGen(Math.random, performance.now())
    const frame = (t: number) => {
      if (talking && !queue.size) {
        const envelope = testEnvelope(3000)
        const s: AvatarSentence = { startMs: now() + 100, hopMs: 20, envelope, ...testVisemes(envelope.length), source: 'test' }
        queue.push(s)
      } else if (!talking && queue.size) queue.clear()
      gen.setExpression(settings.avatarExpression, settings.avatarMoods)
      const m = queue.sample(now())
      const emotion = mood === 'neutral' ? m.emotion : { kind: mood, strength: strength / 100 }
      puppet?.frame(gen.step(t, m.level, still.matches, { ...m, emotion }), still.matches ? 0 : t)
      raf = requestAnimationFrame(frame)
    }
    ;(async () => {
      try {
        const fresh = await api.avatarLoad(rig.id)
        base = fresh
        api.avatarModelInfo(rig.id).then((m) => (missingTextures = m.missingTextures ?? []), () => {})
        draft = normLook3d(fresh.look3d)
        clean = key()
        await loadPreview()
        if (!alive) return
        loaded = true
        raf = requestAnimationFrame(frame)
      } catch (e) {
        failed = true
        // A View3dError says why (no WebGL, software rendering, broken model); anything else is a failed load.
        status = e instanceof Error ? e.message : `${notice3d(e)} (${errText(e)})`
      }
    })()
    // The wheel over the preview zooms like the slider.
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const [lo, hi] = LIMITS.zoom
      draft.zoom = Math.round(Math.min(hi, Math.max(lo, draft.zoom * Math.exp(-e.deltaY * 0.001))))
    }
    host.addEventListener('wheel', wheel, { passive: false })
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      host.removeEventListener('wheel', wheel)
      puppet?.destroy()
      prev?.focus()
    }
  })
</script>

{#snippet slider(k: keyof typeof LIMITS, label: string, unit: string, title: string, step = 1)}
  <label class="field" {title}>
    <span class="label">{label}</span>
    <span class="range">
      <input type="range" min={LIMITS[k][0]} max={LIMITS[k][1]} {step} bind:value={draft[k]} disabled={!loaded} />
      <output>{draft[k]}{unit}</output>
    </span>
  </label>
{/snippet}

<div class="scrim m3-scrim">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (keyboard shortcuts for the whole editor) -->
  <div class="dialog m3-ed" role="dialog" aria-modal="true" aria-labelledby="m3-title" tabindex="-1" bind:this={dialog} onkeydown={onKey}>
    <div class="dlg-head">
      <span class="ico acc"><Icon name="cube" /></span>
      <h2 id="m3-title">Edit model: {base.name}</h2>
      <button type="button" class="icon-only ghost" title="Close the editor (Esc); asks before discarding unsaved changes" aria-label="Close" onclick={requestClose}
        ><Icon name="x" /></button
      >
    </div>

    <div class="body">
      <div class="preview">
        <div class="stage" bind:this={host}></div>
        {#if !loaded}<div class="stage-msg">{failed ? status : 'Loading model…'}</div>{/if}
        <div class="pv-bar">
          <button
            type="button"
            class="sm"
            aria-pressed={talking}
            disabled={!loaded}
            title={talking ? 'Stop the silent talking test' : 'Move the mouth with a silent test sentence, over and over'}
            onclick={() => (talking = !talking)}><Icon name={talking ? 'stop' : 'play'} />{talking ? 'Stop talking' : 'Talk'}</button
          >
          <label class="field mood" title="Hold a mood in the preview (the strength settings of the Avatar card apply)">
            <span class="label">Mood</span>
            <span class="select-wrap">
              <select bind:value={mood} disabled={!loaded}>
                <option value="neutral">Neutral</option>
                {#each MOODS as m (m)}<option value={m}>{MOOD_LABELS[m]}</option>{/each}
              </select><Icon name="chev-down" />
            </span>
          </label>
          <label class="field" title="How strongly the preview shows the mood">
            <span class="label">Strength</span>
            <span class="range">
              <input type="range" min="0" max="100" step="5" bind:value={strength} disabled={!loaded || mood === 'neutral'} />
              <output>{strength}%</output>
            </span>
          </label>
        </div>
      </div>

      <div class="side">
        <section aria-labelledby="m3-expr">
          <h3 id="m3-expr">Expressions</h3>
          <p class="help">Which of the model's expressions shows each mouth shape, the blink and each mood. Auto picks the one with the same or an equivalent name.</p>
          <div class="map">
            {#each targets as t (t)}
              <label class="map-row" for="m3-map-{t}">
                <span class="label">{LABELS[t]}</span>
                {#if loaded && !resolved[t]}<span class="miss" title="Nothing drives this part: it does not move"><Icon name="alert" /></span>{/if}
              </label>
              <span class="select-wrap">
                <select id="m3-map-{t}" value={choice(t)} disabled={!loaded} onchange={(e) => choose(t, e.currentTarget.value)}>
                  <option value="a:">Auto ({auto[t] ?? 'none found'})</option>
                  <option value="n:">None</option>
                  {#each names as n (n)}<option value={`e:${n}`}>{n}</option>{/each}
                </select><Icon name="chev-down" />
              </span>
            {/each}
          </div>
          {#if missing.length}
            <p class="warn" role="status"><Icon name="alert" />No expression for {missing.map((t) => LABELS[t as Target]).join(', ')}: {missing.length === 1 ? 'this part does' : 'these parts do'} not move.</p>
          {/if}
          {#if traits.missingBones.length}
            <p class="warn" role="status">
              <Icon name="alert" />No bone found for the {traits.missingBones.map((b) => BONE_LABELS[b] ?? b).join(', ')} (neither the skeleton's bone names nor
              its shape show it): {traits.missingBones.length === 1 ? 'this part does' : 'these parts do'} not move. Choose the joints under Bones.
            </p>
          {/if}
        </section>

        {#if traits.skeleton}
          {@const sk = traits.skeleton}
          <section aria-labelledby="m3-bones">
            <h3 id="m3-bones">Bones</h3>
            <p class="help">Which joint of the skeleton moves as each part. Auto takes the joint found by its name or, for skeletons without usable names, by the skeleton's shape.</p>
            {#if guessed.length}
              <p class="warn" role="status" title={guessed.map((b) => `${b}: ${jointLabel(sk.auto[b])}, ${Math.round((sk.guessed[b] ?? 0) * 100)} % sure`).join('\n')}>
                <Icon name="alert" />Bones were guessed from the skeleton shape: {BONE_TARGETS.filter((b) => sk.auto[b] !== undefined)
                  .map((b) => `${BONE_NAMES[b].toLowerCase()} = ${jointLabel(sk.auto[b]).split(' ')[0]}`)
                  .join(', ')}. Check the preview and choose other joints below if a part moves wrongly.
              </p>
            {/if}
            <div class="map">
              {#each BONE_TARGETS as b (b)}
                <label class="map-row" for="m3-bone-{b}"><span class="label">{BONE_NAMES[b]}</span></label>
                <span class="select-wrap">
                  <select id="m3-bone-{b}" value={draft.bones[b] ?? ''} disabled={!loaded} onchange={(e) => chooseBone(b, e.currentTarget.value)}>
                    <option value="">Auto ({autoText(b)})</option>
                    {#each sk.joints as j (j.key)}<option value={j.key}>{j.label}</option>{/each}
                  </select><Icon name="chev-down" />
                </span>
              {/each}
            </div>
          </section>
        {/if}

        <section aria-labelledby="m3-look">
          <h3 id="m3-look">Light and look</h3>
          {#if missingTextures.length}
            <p class="warn" role="status" title={missingTextures.join('\n')}>
              <Icon name="alert" />{missingTextures.length === 1 ? 'One texture is' : `${missingTextures.length} textures are`} missing or could not be converted;
              {missingTextures.length === 1 ? 'its parts show' : 'their parts show'} a flat colour (see Licence for the list).
            </p>
          {/if}
          <label class="field" title="Colour and brightness of the light">
            <span class="label">Light</span>
            <span class="select-wrap">
              <select bind:value={draft.light} disabled={!loaded}>
                {#each LIGHT_PRESETS as p (p)}<option value={p}>{PRESET_LABELS[p]}</option>{/each}
              </select><Icon name="chev-down" />
            </span>
          </label>
          {@render slider('lightAzimuth', 'Light direction', '°', 'Where the main light comes from: 0 is from the front, positive from the figure\'s left', 5)}
          {@render slider('lightElevation', 'Light height', '°', 'How high the main light is: 0 is level with the figure, 85 from above', 5)}
          {@render slider('lightIntensity', 'Light strength', '%', 'Brightness of the lights', 5)}
          {@render slider('ambient', 'Ambient light', '%', 'Light from all sides: higher values soften the shading', 5)}
          <div class="checks">
            <label title={traits.outline ? "The model's outlines (toon style)" : 'The outline needs a MToon (VRM) model; this model has none'}
              ><input type="checkbox" bind:checked={draft.outline} disabled={!loaded || !traits.outline} />Outline</label
            >
            <label title="A soft shadow under the feet"><input type="checkbox" bind:checked={draft.shadow} disabled={!loaded} />Shadow</label>
          </div>
          {#if draft.shadow}{@render slider('shadowStrength', 'Shadow strength', '%', 'How dark the shadow under the feet is', 5)}{/if}
        </section>

        <section aria-labelledby="m3-cam">
          <h3 id="m3-cam">Camera</h3>
          <label class="field" title="What the view shows; Auto shows the whole figure in a tall window and the head and chest in a square or wide one">
            <span class="label">Framing</span>
            <span class="select-wrap">
              <select bind:value={draft.framing} disabled={!loaded}>
                {#each FRAMINGS as f (f)}<option value={f}>{FRAMING_LABELS[f]}</option>{/each}
              </select><Icon name="chev-down" />
            </span>
          </label>
          {@render slider('zoom', 'Zoom', '%', 'How close the camera is (also the mouse wheel over the preview)', 5)}
          {@render slider('pan', 'Height', '%', 'Moves the view up (positive) or down, as a share of its height')}
          <button type="button" class="sm" disabled={!loaded} title="Framing, zoom and height back to the automatic framing" onclick={resetCamera}><Icon name="refresh" />Reset camera</button>
        </section>

        <section aria-labelledby="m3-phys">
          <h3 id="m3-phys">Hair and clothes</h3>
          {#if traits.springs}
            {@render slider('colliderRadius', 'Collision size', '%', "Size of the model's collision shapes that keep hair and clothes out of the body; 100 % is the model's own size", 5)}
            <p class="help">
              Use sparingly: larger values lift hair and clothes off the body, which helps where they cut into it but looks
              puffed up quickly. Stiffness and damping apply to all 3D characters and are set in the Avatar card.
            </p>
          {:else}
            <p class="help">This model has no spring bones: its hair and clothes do not move.</p>
          {/if}
        </section>
      </div>
    </div>

    <div class="dlg-foot">
      <span class="msg" role="status">{#if status}<span class={failed ? 'err-text' : 'ok-text'}>{status}</span>{/if}</span>
      <button type="button" disabled={!loaded} title="Set everything back to the defaults (saved with Save)" onclick={resetAll}><Icon name="refresh" />Reset to defaults</button>
      <button type="button" title="Close the editor (Esc)" onclick={requestClose}>Cancel</button>
      <button type="button" class="primary" title={dirty ? 'Save (Ctrl+S); the avatar window updates' : 'Nothing to save'} disabled={!dirty || saving} onclick={save}
        ><Icon name="check" />{saving ? 'Saving…' : 'Save'}</button
      >
    </div>
  </div>
</div>

<style>
  .m3-scrim {
    padding: 12px;
  }
  .m3-ed {
    width: 100%;
    height: 100%;
    max-width: 1400px;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
    gap: 16px;
    padding: 0 16px;
  }
  .preview {
    position: relative;
    flex: 1 1 50%;
    min-width: 200px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .stage {
    flex: 1;
    min-height: 160px;
    border: 1px solid var(--border);
    border-radius: var(--r);
    overflow: hidden;
    background: var(--surface-2);
  }
  .stage-msg {
    position: absolute;
    inset: 0 0 56px;
    display: grid;
    place-items: center;
    padding: 16px;
    text-align: center;
    color: var(--text-3);
  }
  .pv-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 8px 16px;
  }
  .pv-bar > .field {
    flex: 1 1 140px;
  }
  .pv-bar > .mood {
    flex: 0 1 160px;
  }
  .side {
    flex: 0 1 380px;
    min-width: 260px;
    overflow: auto;
    display: grid;
    align-content: start;
    gap: 18px;
    padding-bottom: 8px;
  }
  section {
    display: grid;
    gap: 8px;
  }
  h3 {
    font: 650 var(--fs) / 1.3 var(--font-display);
    margin: 0;
  }
  .map {
    display: grid;
    grid-template-columns: max-content 1fr;
    align-items: center;
    gap: 4px 12px;
  }
  .map-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .miss,
  .warn {
    color: var(--busy);
  }
  .miss :global(.i),
  .warn :global(.i) {
    width: 16px;
    height: 16px;
    flex: none;
  }
  .warn {
    margin: 0;
    display: flex;
    gap: 6px;
    align-items: flex-start;
    font-size: var(--fs-sm);
  }
  .checks {
    display: flex;
    gap: 16px;
  }
  .checks label {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
  .checks input {
    accent-color: var(--acc);
  }
  section > .sm {
    justify-self: start;
  }
  .m3-ed .dlg-foot {
    margin-top: 10px;
    align-items: center;
  }
  .msg {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-sm);
  }
  @media (max-width: 720px) {
    .body {
      flex-direction: column;
      overflow: auto;
    }
    .side {
      flex: none;
      overflow: visible;
    }
  }
</style>
