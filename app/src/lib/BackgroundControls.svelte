<script lang="ts">
  // Size and position of the background image behind one character, in Edit model and Edit parts.
  import { BG_DEFAULT, BG_LIMITS, normBackground, storedBackground, type Background } from './background'
  import Icon from './Icon.svelte'

  let {
    place = $bindable(),
    moving = $bindable(),
    shown,
    disabled = false,
    onBegin,
    onEnd,
  }: {
    place: Background
    /** The pointer moves the image in the preview (BackgroundLayer.svelte). */
    moving: boolean
    /** An image is chosen and the background is transparent. */
    shown: boolean
    disabled?: boolean
    /** Before every change, and after the last one of a slider drag. */
    onBegin?: () => void
    onEnd?: () => void
  } = $props()

  const ROWS: [keyof Background, string, string][] = [
    ['scale', 'Size', 'Size of the image; at 100 % it just covers the view'],
    ['x', 'Sideways', "Moves the image to the right (positive) or left, as a share of the view's width"],
    ['y', 'Down', "Moves the image down (positive) or up, as a share of the view's height"],
  ]
</script>

{#if shown}
  <div class="bgc">
    <button
      type="button"
      class="sm"
      aria-pressed={moving}
      {disabled}
      title={moving ? 'Back to the normal preview' : 'Drag the image in the preview to move it; the wheel changes its size'}
      onclick={() => (moving = !moving)}><Icon name={moving ? 'check' : 'maximize'} />{moving ? 'Done moving' : 'Move image'}</button
    >
    {#each ROWS as [k, label, title] (k)}
      <label class="field" {title}>
        <span class="label">{label}</span>
        <span class="range">
          <input
            type="range"
            min={BG_LIMITS[k][0]}
            max={BG_LIMITS[k][1]}
            step="1"
            value={place[k]}
            {disabled}
            oninput={(e) => {
              onBegin?.()
              place = normBackground({ ...place, [k]: +e.currentTarget.value })
            }}
            onchange={() => onEnd?.()}
          />
          <output>{Math.round(place[k])}%</output>
        </span>
      </label>
    {/each}
    <button
      type="button"
      class="sm"
      disabled={disabled || !storedBackground(place)}
      title="Size and position back to the default: the image covers the view, centred"
      onclick={() => {
        onBegin?.()
        place = { ...BG_DEFAULT }
        onEnd?.()
      }}><Icon name="refresh" />Reset image</button
    >
    <p class="help">Saved with this character. The part you see also depends on the shape of the window or dock.</p>
  </div>
{:else}
  <p class="help">Nothing to place yet: in the Avatar card, set Background to Transparent and choose a background image. Its size and position are then set here for this character.</p>
{/if}

<style>
  .bgc {
    display: grid;
    gap: 8px;
  }
  .bgc > button {
    justify-self: start;
  }
  p {
    margin: 0;
  }
</style>
