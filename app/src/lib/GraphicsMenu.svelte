<script lang="ts">
  // The "Graphics" button of the Avatar card and its menu: the graphics settings of all 3D characters (graphics3d.ts).
  // A popover without a backdrop, so the docked figure stays visible while a value is changed.
  import {
    CHOICES,
    GRAPHICS_LIMITS,
    GRAPHICS_OFF,
    PRESETS,
    changeGraphics,
    choosePreset,
    graphicsOf,
    type Graphics,
    type GraphicsSettings,
    type Preset,
  } from './graphics3d'
  import Icon from './Icon.svelte'

  let { value = $bindable(), fps = $bindable(), cloth = $bindable(), note }: { value: GraphicsSettings; fps: boolean; cloth: boolean; note: string } = $props()

  const shown = $derived(graphicsOf(value))
  const PRESET_LABELS: Record<Preset, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High', custom: 'Custom' }

  function set(key: keyof Graphics, v: string | boolean) {
    value = changeGraphics(value, { [key]: typeof GRAPHICS_OFF[key] === 'number' ? +v : v })
  }
</script>

{#snippet pick(key: keyof typeof CHOICES, label: string, title: string)}
  <label class="field" {title}>
    <span class="label">{label}</span>
    <span class="select-wrap">
      <select value={String(shown[key])} onchange={(e) => set(key, e.currentTarget.value)}>
        {#each Object.entries(CHOICES[key]) as [v, text] (v)}<option value={v}>{text}</option>{/each}
      </select><Icon name="chev-down" />
    </span>
  </label>
{/snippet}
{#snippet slide(key: keyof typeof GRAPHICS_LIMITS, label: string, title: string, disabled = false)}
  <label class="field" {title}>
    <span class="label">{label}</span>
    <span class="range">
      <input type="range" min={GRAPHICS_LIMITS[key][0]} max={GRAPHICS_LIMITS[key][1]} step="5" value={shown[key]} {disabled} oninput={(e) => set(key, e.currentTarget.value)} />
      <output>{shown[key] ? `${shown[key]}%` : 'Off'}</output>
    </span>
  </label>
{/snippet}

{#snippet check(key: 'groundShadow' | 'animeLook' | 'hardeningShadows', label: string, title: string)}
  <label class="check" {title}><input type="checkbox" checked={shown[key]} onchange={(e) => set(key, e.currentTarget.checked)} />{label}</label>
{/snippet}

<button type="button" class="sm" popovertarget="graphics-menu" title="Rendering quality and effects of 3D characters"><Icon name="sliders" />Graphics</button>
<div id="graphics-menu" popover="auto" role="dialog" aria-labelledby="graphics-h">
  <div class="head">
    <h3 id="graphics-h">Graphics of 3D characters</h3>
    <button type="button" class="icon-only sm ghost" popovertarget="graphics-menu" popovertargetaction="hide" title="Close (Escape)" aria-label="Close"><Icon name="x" /></button>
  </div>
  {#if note}<p class="help" role="note">{note}</p>{/if}
  <label class="field" title="Off draws the figure without any extra effect; changing a value below makes it Custom">
    <span class="label">Preset</span>
    <span class="select-wrap">
      <select value={value.preset} onchange={(e) => (value = choosePreset(value, e.currentTarget.value as Preset))}>
        {#each PRESETS as p (p)}<option value={p}>{PRESET_LABELS[p]}</option>{/each}
      </select><Icon name="chev-down" />
    </span>
  </label>
  <div class="grid">
    {@render pick('aa', 'Edge smoothing', 'Smooths edges in the finished picture, also inside textures. Standard is the multisampling that is always on')}
    {@render pick('supersampling', 'Supersampling', 'Draws the picture larger and scales it down: the finest result and the highest cost')}
    {@render pick('anisotropy', 'Texture filtering', 'Keeps textures sharp on surfaces seen at an angle (anisotropic filtering)')}
    {@render pick('shadowMap', 'Shadow detail', 'Resolution of the shadow the figure casts on itself; whether it has one is set per character in Edit model')}
    {@render slide('sharpen', 'Sharpening', 'Brings out fine detail')}
    {@render slide('bloom', 'Bloom', 'A soft glow around bright areas')}
    {@render pick('toneMapping', 'Tone mapping', 'How bright light is brought into the range of the screen; changes the colours a little')}
    {@render slide('exposure', 'Exposure', shown.toneMapping === 'none' ? 'Choose a tone mapping first' : 'Brightness before tone mapping', shown.toneMapping === 'none')}
    {@render pick('environment', 'Surroundings', 'Light and reflections from around the figure; VRM models with toon materials do not use them')}
    {@render pick('look', 'Colour look', 'Changes the colours of the finished picture')}
    {@render slide('ambientOcclusion', 'Ambient occlusion', 'Darkens creases and places where parts are close together')}
    {@render slide('contactShadows', 'Contact shadows', 'Short shadows where hair and clothes lie on the figure, away from the main light')}
    {@render slide('skinGlow', 'Skin glow', 'Light that scatters under the skin: a warm edge between light and shade. Only on materials whose name says skin; while it is on, Edit model shows which ones')}
    {@render slide('hairHighlight', 'Hair highlight', 'A bright ring on the hair that moves with the head and the light. Only on materials whose name says hair; while it is on, Edit model shows which ones')}
    {@render slide('lightWrap', 'Light wrap', "The background's colour (app theme, green screen or the average of the background image) on the edges of the figure. On a green screen it tints the edges green, which makes keying harder")}
    <div class="checks">
      {@render check('groundShadow', 'Ground shadow', "The figure's own shadow on the floor, from the main light, instead of the round one; its strength is set per character in Edit model. With the main light lower than 10 degrees the round one stays")}
      {@render check('hardeningShadows', 'Contact-hardening shadows', "The main light's shadow is sharp where it touches what throws it and softer further away, on the figure and with Ground shadow on the floor")}
      <label class="check" title="Frames drawn per second, in a corner of the avatar window and the docked view. Also for 2D characters; no preset changes it"><input type="checkbox" bind:checked={fps} />Show FPS</label>
      <label class="check" title="Simulates the parts chosen under Loose clothes in Edit model; off, they only follow the bones. No preset changes it"><input type="checkbox" bind:checked={cloth} />Cloth-Simulation</label>
      {@render check('animeLook', 'Anime look', 'Draws glTF, FBX, Blender and MMD models like VRM ones: toon shading with outlines. The model file stays as it is; VRM models do not change. Outlines are switched per character in Edit model')}
    </div>
  </div>
  <p class="help">
    For the avatar window, the docked view and the preview in Edit model. Docked, the picture is drawn at no more than 1.5x, because it
    shares its time with the chat; supersampling has little or no effect there. Light, shadow and outline of a character are in Edit model.
  </p>
</div>

<style>
  button[popovertarget] {
    anchor-name: --graphics-button;
  }
  .head button {
    anchor-name: none;
    margin-left: auto;
  }
  [popover] {
    width: min(460px, calc(100vw - 16px));
    max-height: calc(100vh - 16px);
    padding: 12px 16px;
    overflow-y: auto;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    box-shadow: var(--shadow-3);
  }
  [popover]:popover-open {
    display: grid;
    gap: 12px;
  }
  /* Below the button, or above it where there is more room. A WebView2 without anchor positioning centres the menu. */
  @supports (position-area: bottom) {
    [popover] {
      position-anchor: --graphics-button;
      position-area: bottom span-right;
      position-try: most-height flip-block;
      margin: 4px 0;
      max-height: calc(100% - 8px);
    }
  }
  .head {
    display: flex;
    align-items: center;
  }
  h3 {
    margin: 0;
    font: 650 var(--fs) var(--font-display);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 10px 16px;
  }
  .checks {
    display: grid;
    align-content: center;
    gap: 6px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .select-wrap select {
    width: 100%;
  }
  p {
    margin: 0;
  }
</style>
