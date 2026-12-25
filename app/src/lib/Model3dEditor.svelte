<script lang="ts">
  // "Edit model" for a 3D character: which parts (meshes) are shown, which model expression drives each mouth shape, blink and mood, which joint is
  // which bone (plain glTF models), face landmarks for models without expressions (face3d.ts), light, outline, shadow, camera, swinging parts (bone chains found by name and zones placed on the model, swing3d.ts), spring values and the spring-bone collider size, with a live preview of the real 3D view (vrmPuppet.ts, loaded
  // lazily like in the avatar window) driven by the same PoseGen path. Saved as `look3d` in rig.json (look3d.ts).
  import { ask } from '@tauri-apps/plugin-dialog'
  import { onMount } from 'svelte'
  import { api, errText, type Settings } from './api'
  import { normBackground, shownBackground, storedBackground } from './background'
  import BackgroundControls from './BackgroundControls.svelte'
  import BackgroundLayer from './BackgroundLayer.svelte'
  import { EnvelopeQueue, type AvatarSentence } from './avatarQueue'
  import { MOODS, type Mood } from './emotion'
  import { testEnvelope } from './envelope'
  import { BONE_LABELS } from './humanoidMap'
  import Icon from './Icon.svelte'
  import {
    BONE_TARGETS,
    CLOTH_GAP,
    CLOTH_PCT, looksLoose,
    FACE_PREFIX,
    FACE_REQUIRED,
    FACE_ROLES,
    FACE_TARGETS,
    FRAMINGS,
    LIGHT_PRESETS,
    LIMITS,
    MAX_CLOTH_PARTS,
    MAX_ZONES,
    SWING_KINDS,
    TARGETS,
    ZONE_SIZE,
    afterSave,
    autoMap,
    buildKey,
    defaultLook3d,
    faceReady,
    normLook3d,
    resolveMap,
    shownParts,
    type FaceRole,
    type Look3d,
    type SwingKind,
    type SwingZone,
    type Target,
    type Vec3,
  } from './look3d'
  import { missingExpressionPresets } from './pose3d'
  import { PoseGen } from './poseGen'
  import type { Rig } from './rig'
  import { graphicsOf, needsPost } from './graphics3d'
  import { MAX_SPRING_PCT, MIN_DAMPING_PCT, notice3d } from './view3d'
  import { testVisemes } from './viseme'
  import type { BoneTarget } from './look3d'
  import type { ChainKind } from './swing3d'
  import type { VrmPuppet } from './vrmPuppet'

  /** `onSaved`: the look was stored; `onImage`: only the preview image was. */
  let { rig, settings, onClose, onSaved, onImage }: { rig: Rig; settings: Settings; onClose: () => void; onSaved: (r: Rig) => void; onImage: () => void } = $props()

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
  const FACE_LABELS: Record<FaceRole, string> = {
    eyeL: 'Left eye',
    eyeR: 'Right eye',
    browL: 'Left brow',
    browR: 'Right brow',
    lipU: 'Upper lip',
    lipL: 'Lower lip',
    mouth: 'Mouth centre',
    mouthL: 'Left mouth corner',
    mouthR: 'Right mouth corner',
  }
  const ZONE_LABELS: Record<SwingKind, string> = { hair: 'Hair', ear: 'Ear', tail: 'Tail', bust: 'Bust' }
  /** Where the two clicks of a zone go. */
  const ZONE_SPOTS: Record<SwingKind, { root: string; tip: string }> = {
    hair: { root: 'where the strand starts to hang loose', tip: 'the end of the strand' },
    ear: { root: 'the middle of the base of the ear', tip: 'the tip of the ear' },
    tail: { root: 'where the tail grows out of the body', tip: 'the tip of the tail' },
    bust: { root: 'the top of one breast, where it starts', tip: 'its foremost point' },
  }
  const ZONE_DEFAULT: Record<SwingKind, number> = { hair: 4, ear: 3.5, tail: 6, bust: 5 }
  const CHAIN_LABELS: Record<ChainKind, string> = { hair: 'hair', ear: 'ears', tail: 'tail', bust: 'bust', skirt: 'skirt', cloth: 'ribbons and cloth' }
  const PRESET_LABELS = { neutral: 'Neutral', warm: 'Warm', cool: 'Cool', dim: 'Dim' }
  const FRAMING_LABELS = { auto: 'Auto (by window shape)', bust: 'Head and chest', full: 'Whole figure' }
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
  let outlines = $state(true)
  /** Materials Skin glow and Hair highlight apply to. */
  const recognised = $derived(puppet?.recognised)
  let names = $state<string[]>([])
  let lookAt = $state(true)
  let traits = $state<VrmPuppet['traits']>({ outline: true, springs: true, missingBones: [], skeleton: null, head: true, parts: [], chains: [], noAnchor: [] })
  /** MMD, FBX and Blender models: textures and materials that are missing or could not be converted (from the manifest). */
  let missingTextures = $state<string[]>([])
  let plainMaterials = $state<string[]>([])
  let conversionNotices = $state<string[]>([])

  // Parts / outfit: the model's meshes with a checkbox each in a dropdown.
  /** Above this many parts the list has a filter box. */
  const FILTER_FROM = 12
  let partsOpen = $state(false)
  let partFilter = $state('')
  let partsWrap = $state<HTMLDivElement>()
  const shown = $derived(shownParts(traits.parts, draft.hidden))
  const listed = $derived(traits.parts.map((p, i) => ({ ...p, on: shown[i] })).filter((p) => p.label.toLowerCase().includes(partFilter.trim().toLowerCase())))
  /** Switches the parts `keys` on or off; from then on the character has its own list. */
  function setParts(keys: string[], on: boolean) {
    draft.hidden = traits.parts.filter((p, i) => (keys.includes(p.key) ? !on : !shown[i])).map((p) => p.key)
  }
  function closeParts() {
    partsOpen = false
    partFilter = ''
  }

  // Loose clothes: the parts that are simulated, and why they are not.
  let clothNote = $state<string | null>(null)
  function setCloth(key: string, on: boolean) {
    const parts = (draft.cloth?.parts ?? []).filter((k) => k !== key)
    if (on) parts.push(key)
    if (parts.length) draft.cloth = { hold: 30, free: 50, ...draft.cloth, parts }
    else delete draft.cloth
  }
  $effect(() => {
    void JSON.stringify([draft.cloth, draft.hidden])
    clothNote = null
  })

  // The global background image, if it is shown now: its place behind this character. `moving`: the pointer moves it, not the view.
  const image = $derived(shownBackground(settings.avatarBg, settings.avatarBgImage))
  let place = $state.raw(normBackground())
  let cleanPlace = $state('')
  let moving = $state(false)
  let imageColour = $state('')
  $effect(() => {
    if (placing || !image) moving = false
  })

  let host: HTMLDivElement
  let dialog: HTMLDivElement

  // Preview controls: talking (a silent test sentence, repeated), blink and each mood (percent, as in the parts editor).
  let talking = $state(false)
  let blink = $state(0)
  let moods = $state<Record<Mood, number>>({ joy: 0, sadness: 0, anger: 0, surprise: 0, thinking: 0 })
  function resetPose() {
    blink = 0
    for (const k of MOODS) moods[k] = 0
  }

  // Face parts: the landmark being placed (a click on the model sets it) or dragged, and whether the dots show.
  // Ends of swing zones are placed the same way: `root:<n>` and `tip:<n>` of zone n.
  type Mark = FaceRole | `${'root' | 'tip'}:${number}`
  let placing = $state<Mark | null>(null)
  let drag = $state<{ role: Mark; p: Vec3 | null } | null>(null)
  let showDots = $state(true)

  // Swing zones: the one being added (its second point follows) and the one whose skin is coloured.
  let adding = $state<{ kind: SwingKind; root: Vec3 | null } | null>(null)
  let activeZone = $state<number | null>(null)
  const zoneOf = (m: Mark | null | undefined) => {
    const [end, n] = (m ?? '').split(':')
    return n === undefined ? null : { end: end as 'root' | 'tip', n: Number(n) }
  }
  const zoneName = (i: number) => {
    const kind = draft.zones[i].kind
    const same = draft.zones.filter((z) => z.kind === kind)
    return `${ZONE_LABELS[kind]}${same.length > 1 ? ` ${draft.zones.slice(0, i + 1).filter((z) => z.kind === kind).length}` : ''}`
  }
  function addZone(kind: SwingKind) {
    if (adding?.kind === kind) return stopPlacing()
    adding = { kind, root: null }
    placing = `root:${draft.zones.length}`
    activeZone = null
  }
  function stopPlacing() {
    placing = adding = null
  }
  function mirrorZone(i: number) {
    if (!puppet || draft.zones.length >= MAX_ZONES) return
    stopPlacing()
    draft.zones.push(puppet.mirror($state.snapshot(draft.zones[i]) as SwingZone))
    activeZone = draft.zones.length - 1
  }
  function removeZone(i: number) {
    stopPlacing()
    draft.zones.splice(i, 1)
    activeZone = null
  }
  /** A click or drag set an end of a zone; after the start of a new one its end is next. */
  function setZonePoint(end: 'root' | 'tip', n: number, p: Vec3) {
    if (adding && placing) {
      if (end === 'root') {
        adding.root = p
        placing = `tip:${n}`
        return
      }
      draft.zones.push({ kind: adding.kind, root: adding.root!, tip: p, size: ZONE_DEFAULT[adding.kind] })
      stopPlacing()
    } else draft.zones[n][end] = p
    activeZone = n
  }
  const zoneHint = $derived(
    adding
      ? `Click ${ZONE_SPOTS[adding.kind][adding.root ? 'tip' : 'root']} on the model in the preview; Esc cancels.`
      : 'Choose what swings, then click where it starts and where it ends on the model. Drag a marker to move it.',
  )
  /** The found chains in words: `hair (3), tail`. */
  const foundChains = $derived(
    Object.entries(traits.chains.reduce<Record<string, number>>((n, c) => ({ ...n, [c.kind]: (n[c.kind] ?? 0) + 1 }), {}))
      .map(([k, n]) => `${CHAIN_LABELS[k as ChainKind]}${n > 1 ? ` (${n})` : ''}`)
      .join(', '),
  )

  const key = () => JSON.stringify(draft)
  const dirty = $derived(loaded && (key() !== clean || JSON.stringify(place) !== cleanPlace))
  const auto = $derived(autoMap(names))
  const resolved = $derived(resolveMap(draft.map, names))
  const targets = $derived(TARGETS.filter((t) => t !== 'lookUp' || !lookAt))
  const missing = $derived(loaded ? missingExpressionPresets(targets.filter((t) => resolved[t]), lookAt) : [])
  /** The model has none of the expressions face landmarks stand in for (or landmarks are set already). */
  const ownAuto = $derived(autoMap(names.filter((n) => !n.startsWith(FACE_PREFIX))))
  const showFace = $derived(loaded && (FACE_TARGETS.every((t) => !ownAuto[t]) || Object.keys(draft.face).length > 0))
  const faceHint = $derived(
    placing && placing in FACE_LABELS
      ? `Click the ${FACE_LABELS[placing as FaceRole].toLowerCase()} on the model in the preview; Esc cancels.`
      : faceReady(draft.face)
        ? draft.face.lipU && draft.face.lipL
          ? 'Drag a marker to move it; the expressions are made again when you let go. Check them with Talk, Blink and the mood sliders.'
          : 'Place the upper and the lower lip as well (the middle of their outer edges): the lips then part when the mouth opens.'
        : `Press Place, then click the part on the model in the preview. Needed: ${FACE_REQUIRED.map((r) => FACE_LABELS[r].toLowerCase()).join(', ')}. Place each lip at the middle of its outer edge (the top of the upper lip, the bottom of the lower lip).`,
  )

  function placeNext(role: FaceRole) {
    // After a needed part, the next needed one that is still missing is armed, so the clicks follow each other.
    placing = FACE_REQUIRED.includes(role) ? (FACE_REQUIRED.find((r) => !draft.face[r]) ?? null) : null
  }
  let pickRaf = 0
  /** Moving the camera with the mouse: where the pointer and the view were when the button went down. */
  let grab = $state.raw<{ x: number; y: number; pan: number; panX: number } | null>(null)
  function stageDown(e: PointerEvent) {
    if (!puppet || (e.button !== 0 && e.button !== 2)) return
    // The left button sets and drags face parts first; the right one always moves the view.
    const role = e.button === 0 ? (placing ?? (showDots ? (puppet.markerAt(e.clientX, e.clientY) as Mark | null) : null)) : null
    e.preventDefault()
    if (role) {
      const z = zoneOf(role)
      if (z) activeZone = placing ? null : z.n
      drag = { role, p: puppet.pick(e.clientX, e.clientY, !!z) ?? (z ? draft.zones[z.n]?.[z.end] : draft.face[role as FaceRole]) ?? null }
    }
    else grab = { x: e.clientX, y: e.clientY, pan: draft.pan, panX: draft.panX }
    host.setPointerCapture(e.pointerId)
  }
  function stageMove(e: PointerEvent) {
    if (grab) {
      // The figure follows the pointer: percent of the view height, as the sliders.
      const to = (k: 'pan' | 'panX', v: number) => (draft[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(v * 10) / 10)))
      to('pan', grab.pan + ((e.clientY - grab.y) / host.clientHeight) * 100)
      to('panX', grab.panX - ((e.clientX - grab.x) / host.clientHeight) * 100)
      return
    }
    if (!drag || pickRaf) return
    const [x, y] = [e.clientX, e.clientY]
    // One ray per frame: a ray over a large skinned mesh is not free.
    pickRaf = requestAnimationFrame(() => {
      pickRaf = 0
      const p = drag && puppet?.pick(x, y, !!zoneOf(drag.role))
      if (drag && p) drag = { ...drag, p }
    })
  }
  function stageUp() {
    grab = null
    if (!drag) return
    const { role, p } = drag
    drag = null
    if (!p) return
    const z = zoneOf(role)
    if (z) return setZonePoint(z.end, z.n, p)
    draft.face[role as FaceRole] = p
    if (placing === role) placeNext(role as FaceRole)
  }
  /** The zones with the one being added and the marker being dragged. */
  const zonesNow = $derived.by(() => {
    const zones: { kind: SwingKind; root: Vec3 | null; tip: Vec3 | null; size: number }[] = $state.snapshot(draft.zones)
    if (adding) zones.push({ ...adding, tip: null, size: ZONE_DEFAULT[adding.kind] })
    const z = zoneOf(drag?.role)
    if (z && drag?.p && zones[z.n]) zones[z.n][z.end] = drag.p
    return zones
  })
  $effect(() => {
    const face = $state.snapshot(draft.face) as Look3d['face']
    if (drag?.p && drag.role in FACE_LABELS) face[drag.role as FaceRole] = drag.p
    const marks: { id: Mark; p: Vec3; on: SwingKind | null }[] = showFace ? FACE_ROLES.flatMap((r) => (face[r] ? [{ id: r, p: face[r], on: null }] : [])) : []
    zonesNow.forEach((z, i) => (['root', 'tip'] as const).forEach((end) => z[end] && marks.push({ id: `${end}:${i}`, p: z[end], on: z.kind })))
    puppet?.showMarkers(marks, drag?.role ?? placing, showDots)
  })
  // The skin of the zone in work, so its size can be judged (hidden parts are not coloured).
  $effect(() => {
    void draft.hidden
    const z = zonesNow[activeZone ?? (adding ? draft.zones.length : -1)]
    puppet?.tint(showDots && z?.root && z.tip ? (z as SwingZone) : null)
  })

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

  // Smooth shading recomputes the normals (seconds on a large model): only once the slider rests.
  let smooth = $state(0)
  $effect(() => {
    const v = draft.smooth
    const timer = setTimeout(() => (smooth = v), 250)
    return () => clearTimeout(timer)
  })
  $effect(() => {
    const look = $state.snapshot(draft) as Look3d
    puppet?.setLook({ ...look, smooth })
  })
  let turn = $state(0)
  $effect(() => puppet?.turn(turn))
  $effect(() => puppet?.springs(settings.avatar3dStiffness, settings.avatar3dDamping))
  $effect(() => puppet?.clothes(settings.avatarCloth))
  $effect(() => {
    puppet?.graphics(graphicsOf(settings.avatarGraphics), imageColour)
    // The anime look gives outlines to models that have none.
    outlines = puppet?.traits.outline ?? true
  })
  /** Own spring values start from the global ones, so nothing jumps; without them the global sliders apply. */
  function setOwnSprings(own: boolean) {
    if (own) draft.springs = { stiffness: settings.avatar3dStiffness, damping: settings.avatar3dDamping }
    else delete draft.springs
  }

  // The preview: loaded at the start and again when the bone choices, the swinging parts or the complete face landmarks
  // change (the humanoid, the springs and the generated expressions are built at load) or the graphics settings need
  // another canvas, once a slider rests.
  let alive = true
  let shownKey = ''
  let reloads = 0
  let reloadError = ''
  let bytes: Promise<ArrayBuffer> | null = null
  async function loadPreview() {
    const look = $state.snapshot(draft) as Look3d
    shownKey = buildKey(draft)
    const token = ++reloads
    const { loadVrm, release, VrmPuppet } = await import('./vrmPuppet')
    const v = await loadVrm(() => (bytes ??= api.avatarModel(rig.id)).then((b) => b.slice(0)), look, !needsPost(graphicsOf(settings.avatarGraphics)))
    if (!alive || token !== reloads) return release(v.renderer, v.scene)
    puppet?.destroy()
    smooth = draft.smooth
    const p = new VrmPuppet(host, v, false, `Preview of ${base.name}`, $state.snapshot(draft) as Look3d, true, graphicsOf(settings.avatarGraphics))
    clothNote = null
    p.onCloth = (problem) => (clothNote = problem)
    names = p.expressions.names
    lookAt = p.expressions.lookAt
    traits = p.traits
    puppet = p
  }
  $effect(() => {
    const fits = puppet?.fits(graphicsOf(settings.avatarGraphics)) ?? true
    if (!loaded || drag || (buildKey(draft) === shownKey && fits)) return
    const timer = setTimeout(() => {
      const run = loadPreview()
      const token = reloads
      run.then(
        () => {
          if (reloadError && status === reloadError) [failed, status] = [false, '']
          reloadError = ''
        },
        (e) => {
          // A newer reload is on its way: this one no longer matters.
          if (token !== reloads) return
          failed = true
          status = reloadError = `The preview could not be reloaded: ${errText(e)}`
        },
      )
    }, 250)
    return () => clearTimeout(timer)
  })

  function resetCamera() {
    const d = defaultLook3d()
    Object.assign(draft, { framing: d.framing, zoom: d.zoom, pan: d.pan, panX: d.panX })
  }
  function resetAll() {
    stopPlacing()
    activeZone = null
    draft = defaultLook3d()
    place = normBackground()
  }

  async function save() {
    if (saving || !loaded || !dirty) return
    saving = true
    failed = false
    try {
      const sent = key()
      const sentPlace = JSON.stringify(place)
      base = await api.avatarSave({ ...base, look3d: $state.snapshot(draft) as Look3d, background: storedBackground(place) })
      cleanPlace = sentPlace
      const s = afterSave(draft, key(), sent, base.look3d)
      if (s.draft !== draft) draft = s.draft
      clean = s.clean
      status = 'Saved. The avatar window shows the new settings.'
      onSaved(base)
    } catch (e) {
      failed = true
      status = `Saving failed: ${errText(e)}`
    } finally {
      saving = false
    }
  }

  // The preview as it is shown now (pose, camera, sliders) becomes the character's image in the list.
  let shooting = $state(false)
  async function updateImage() {
    if (!puppet || shooting) return
    shooting = true
    failed = false
    try {
      const png = await puppet.snapshot()
      if (!png) throw new Error('the preview could not be encoded')
      const r = await api.avatarSetThumbnail(rig.id, png)
      base = { ...base, image: r.image, updatedAt: r.updatedAt }
      status = 'Preview image updated.'
      onImage()
    } catch (e) {
      failed = true
      status = `Updating the preview image failed: ${errText(e)}`
    } finally {
      shooting = false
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
      if (partsOpen) {
        closeParts()
        partsWrap?.querySelector('button')?.focus()
      } else if (placing) stopPlacing()
      else if (moving) moving = false
      else void requestClose()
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
    let pose: ReturnType<typeof gen.step> | undefined
    let at = 0
    const frame = (t: number) => {
      if (talking && !queue.size) {
        const envelope = testEnvelope(3000)
        const s: AvatarSentence = { startMs: now() + 100, hopMs: 20, envelope, ...testVisemes(envelope.length), source: 'test' }
        queue.push(s)
      } else if (!talking && queue.size) queue.clear()
      const m = queue.sample(now())
      // The figure holds still while a face part is dragged or about to be placed (pointer over the preview).
      const hold = !!drag || (!!placing && host.matches(':hover'))
      if (!hold || !pose) {
        pose = gen.step(t, m.level, still.matches, m)
        at = still.matches ? 0 : t
      }
      // The sliders hold blink and moods as the parts editor's preview does (pose3d maps them like in the avatar window).
      pose.blink = Math.max(pose.blink, blink / 100)
      for (const k of MOODS) pose[k] = moods[k] / 100
      // While a face part is placed or dragged the face rests: its place is stored for the rest pose.
      if (placing || drag) Object.assign(pose, { mouth: 0, wide: 0, blink: 0 }, Object.fromEntries(MOODS.map((k) => [k, 0])))
      puppet?.frame(pose, at, hold)
      raf = requestAnimationFrame(frame)
    }
    ;(async () => {
      try {
        const fresh = await api.avatarLoad(rig.id)
        base = fresh
        api.avatarModelInfo(rig.id).then((m) => ((missingTextures = m.missingTextures ?? []), (plainMaterials = m.untranslatedMaterials ?? []), (conversionNotices = m.conversionNotices ?? [])), () => {})
        draft = normLook3d(fresh.look3d)
        clean = key()
        place = normBackground(fresh.background)
        cleanPlace = JSON.stringify(place)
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
      cancelAnimationFrame(pickRaf)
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
      <output>{Math.round(draft[k])}{unit}</output>
    </span>
  </label>
{/snippet}

<svelte:window onpointerdown={(e) => partsOpen && !partsWrap?.contains(e.target as Node) && closeParts()} />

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
        <div class="view">
          <BackgroundLayer name={image} bind:place {moving} onColour={(c) => (imageColour = c)} />
          <!-- svelte-ignore a11y_no_static_element_interactions (placing face parts needs a pointer on the model, the parts list has the buttons; the camera also has sliders) -->
          <div
            class="stage"
            class:placing
            class:grab={!!grab}
            bind:this={host}
            title={placing || drag ? undefined : 'Drag to move the view (with the right button also over a marker); the wheel zooms'}
            onpointerdown={stageDown}
            onpointermove={stageMove}
            onpointerup={stageUp}
            onpointercancel={() => (drag = grab = null)}
            oncontextmenu={(e) => e.preventDefault()}
          ></div>
        </div>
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
          <button type="button" class="icon-only sm ghost" title="Blink and moods back to 0" aria-label="Reset pose" disabled={!loaded} onclick={resetPose}
            ><Icon name="refresh" /></button
          >
          {#if traits.springs}
            <button
              type="button"
              class="sm"
              disabled={!loaded}
              title="Push the figure as if its window was dragged, to see hair, tail and clothes swing"
              onclick={() => puppet?.nudge(4, 1)}><Icon name="wave" />Nudge</button
            >
          {/if}
          <button
            type="button"
            class="sm"
            disabled={!loaded || shooting}
            title="Use the preview as it is shown now (pose, camera, sliders) as the character's picture in the list"
            onclick={updateImage}><Icon name="user" />Update preview image</button
          >
          <label class="field" title="Turns the preview around the figure, to reach a tail or the hair at the back (not saved)">
            <span class="label">Turn view</span>
            <span class="range"><input type="range" min="-180" max="180" step="5" bind:value={turn} disabled={!loaded} /><output>{turn}°</output></span>
          </label>
          <label class="field" title="How far the eyes are closed">
            <span class="label">Blink</span>
            <span class="range"><input type="range" min="0" max="100" step="1" bind:value={blink} disabled={!loaded} /><output>{blink}%</output></span>
          </label>
          {#each MOODS as k (k)}
            <label class="field" title={`How much the face shows ${MOOD_LABELS[k].toLowerCase()} (in the avatar window this follows the mood of the spoken text)`}>
              <span class="label">{MOOD_LABELS[k]}</span>
              <span class="range"><input type="range" min="0" max="100" step="1" bind:value={moods[k]} disabled={!loaded} /><output>{moods[k]}%</output></span>
            </label>
          {/each}
        </div>
      </div>

      <div class="side">
        {#if traits.parts.length > 1}
          <section aria-labelledby="m3-parts">
            <h3 id="m3-parts">Parts / outfit</h3>
            <div class="parts" bind:this={partsWrap} onfocusout={(e) => e.relatedTarget && !partsWrap?.contains(e.relatedTarget as Node) && closeParts()}>
              <button
                type="button"
                class="parts-btn"
                aria-expanded={partsOpen}
                aria-controls="m3-parts-pop"
                disabled={!loaded}
                title="Switch clothes and other parts of the model on and off"
                onclick={() => (partsOpen ? closeParts() : (partsOpen = true))}
                ><span>{shown.filter(Boolean).length} of {traits.parts.length} parts shown</span><Icon name="chev-down" /></button
              >
              {#if partsOpen}
                <!-- Focusable, so a click on a row keeps the focus inside: without it the focus moves to the dialog and the list closes. -->
                <div class="parts-pop" id="m3-parts-pop" role="group" aria-labelledby="m3-parts" tabindex="-1">
                  <div class="parts-tools">
                    {#if traits.parts.length > FILTER_FROM}
                      <input type="text" placeholder="Filter" aria-label="Filter the parts by name" spellcheck="false" bind:value={partFilter} />
                    {/if}
                    <button type="button" class="sm" title="Show every part in the list" disabled={!listed.length} onclick={() => setParts(listed.map((p) => p.key), true)}>Select all</button>
                    <button type="button" class="sm" title="Hide every part in the list" disabled={!listed.length} onclick={() => setParts(listed.map((p) => p.key), false)}>Select none</button>
                  </div>
                  <div class="parts-list">
                    {#each listed as p (p.key)}
                      <label title={p.off ? `${p.label} (hidden in the Blender file)` : p.label}
                        ><input type="checkbox" checked={p.on} onchange={(e) => setParts([p.key], e.currentTarget.checked)} /><span>{p.label}</span></label
                      >
                    {:else}
                      <p class="help">No part has this name.</p>
                    {/each}
                  </div>
                </div>
              {/if}
            </div>
            <p class="help">Only whole meshes of the model can be switched; parts that are one mesh with the body stay.</p>
          </section>
        {/if}

        {#if showFace}
          <section aria-labelledby="m3-face">
            <h3 id="m3-face">Face parts</h3>
            <p class="help">
              This model has no expressions of its own. Mark its eyes and lips on the preview and mouth shapes, blinking
              and moods are made from them. Left and right are the figure's own (its left eye is on your right); brows,
              mouth corners and the mouth centre (where the lips meet; else between them) are optional.
            </p>
            {#if !traits.head}
              <p class="warn" role="status"><Icon name="alert" />No head bone found: choose the head joint under Bones first.</p>
            {:else}
              <p class="help" role="status">{faceHint}</p>
              <div class="map">
                {#each FACE_ROLES as r (r)}
                  <span class="label">{FACE_LABELS[r]}{FACE_REQUIRED.includes(r) ? '' : ' (optional)'}</span>
                  <span class="face-row">
                    <span class={draft.face[r] ? 'ok-text' : 'dim'}>{draft.face[r] ? 'Placed' : 'Not set'}</span>
                    <button
                      type="button"
                      class="sm"
                      aria-pressed={placing === r}
                      disabled={!loaded}
                      title={`Click the ${FACE_LABELS[r].toLowerCase()} on the model in the preview`}
                      onclick={() => ((adding = null), (placing = placing === r ? null : r))}>{placing === r ? 'Cancel' : 'Place'}</button
                    >
                    <button type="button" class="sm ghost" disabled={!draft.face[r]} title={`Remove the ${FACE_LABELS[r].toLowerCase()}`} onclick={() => delete draft.face[r]}
                      >Clear</button
                    >
                  </span>
                {/each}
              </div>
              <div class="checks">
                <label title="Dots at the face parts in the preview; drag one to move it"><input type="checkbox" bind:checked={showDots} />Show markers</label>
              </div>
              <button type="button" class="sm" disabled={!Object.keys(draft.face).length} title="Remove all face parts (saved with Save)" onclick={() => ((draft.face = {}), (placing = null))}
                ><Icon name="refresh" />Reset face parts</button
              >
            {/if}
          </section>
        {/if}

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
          {#if plainMaterials.length}
            <p class="warn" role="status">
              <Icon name="alert" />{plainMaterials.length === 1 ? 'One material' : `${plainMaterials.length} materials`} could not be translated and {plainMaterials.length === 1 ? 'is' : 'are'}
              shown plain: {plainMaterials.join(', ')}.
            </p>
          {/if}
          {#if conversionNotices.length}<p class="help" role="status">{conversionNotices.join(' ')}</p>{/if}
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
            <label title={outlines ? "The model's outlines (toon style)" : 'This model has no outlines of its own; Anime look in the Graphics menu of the Avatar card draws them'}
              ><input type="checkbox" bind:checked={draft.outline} disabled={!loaded || !outlines} />Outline</label
            >
            <label title="A soft shadow under the feet and the shadow the model casts on itself"><input type="checkbox" bind:checked={draft.shadow} disabled={!loaded} />Shadow</label>
          </div>
          {#if draft.shadow}{@render slider('shadowStrength', 'Shadow strength', '%', 'How dark the shadow under the feet and the shadow the model casts on itself are', 5)}{/if}
          {#if traits.skeleton}
            {@render slider('smooth', 'Smooth shading', '°', "Rounds the shading across the model's edges up to this angle, so a faceted mesh looks smooth; sharper edges stay hard. 0 keeps the model's own shading", 5)}
          {/if}
          {#if recognised}
            {@const g = graphicsOf(settings.avatarGraphics)}
            {#each [['Skin glow', 'skin', g.skinGlow], ['Hair highlight', 'hair', g.hairHighlight]] as const as [label, kind, on] (kind)}
              {#if on}
                <p class="help" role="status">
                  {label}: {recognised[kind].length} of {recognised.all} materials recognised as {kind} by name{recognised[kind].length ? `: ${recognised[kind].join(', ')}` : ', so it shows nothing here'}.
                </p>
              {/if}
            {/each}
          {/if}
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
          {@render slider('zoom', 'Zoom', '%', 'How close the camera is (also the mouse wheel over the preview). In the avatar window and the dock only Head and chest uses it; the whole figure always fills the view', 5)}
          {@render slider('pan', 'Height', '%', 'Moves the view up (positive) or down, as a share of its height (also by dragging the preview). Used like the zoom')}
          {@render slider('panX', 'Sideways', '%', 'Moves the view to the right (positive) or left, as a share of its height (also by dragging the preview). Used like the zoom')}
          <p class="help">
            Drag the preview to move the view; the wheel zooms. Use the right button to drag over a face marker or while one
            is being placed. The avatar window and the dock use this for head and chest only; the whole figure always fills the view.
          </p>
          <button type="button" class="sm" disabled={!loaded} title="Framing, zoom and position back to the automatic framing" onclick={resetCamera}><Icon name="refresh" />Reset camera</button>
        </section>

        <section aria-labelledby="m3-bg">
          <h3 id="m3-bg">Background image</h3>
          <BackgroundControls
            bind:place
            bind:moving={() => moving, (on) => {
              if (on) stopPlacing()
              moving = on
            }}
            shown={!!image}
            disabled={!loaded}
          />
        </section>

        <section aria-labelledby="m3-swing">
          <h3 id="m3-swing">Swinging parts</h3>
          {#if traits.skeleton}
            <div class="checks">
              <label title="Bones whose names say hair, tail, skirt, bust, ear or ribbon swing by themselves"
                ><input type="checkbox" bind:checked={draft.autoChains} disabled={!loaded || !traits.chains.length} />Swing the model's own bones</label
              >
            </div>
            <p class="help" title={traits.chains.map((c) => c.name).join('\n')}>
              {foundChains ? `Found by name: ${foundChains}.` : 'This model has no bones named as hair, tail, skirt or the like.'}
            </p>
          {/if}
          <p class="help" role="status">
            Zones make parts swing that have no bones. {zoneHint}
          </p>
          <div class="zone-add">
            {#each SWING_KINDS as k (k)}
              {@const off = traits.noAnchor.includes(k)}
              <button
                type="button"
                class="sm"
                aria-pressed={adding?.kind === k}
                disabled={!loaded || off || draft.zones.length >= MAX_ZONES}
                title={off ? `The bone the zone hangs on (${k === 'tail' ? 'hips' : k === 'bust' ? 'chest' : 'head'}) was not found: choose it under Bones first` : draft.zones.length >= MAX_ZONES ? `At most ${MAX_ZONES} zones` : `Add a zone: click ${ZONE_SPOTS[k].root}, then ${ZONE_SPOTS[k].tip}`}
                onclick={() => addZone(k)}><Icon name={adding?.kind === k ? 'x' : 'plus'} />{ZONE_LABELS[k]}</button
              >
            {/each}
          </div>
          {#each draft.zones as z, i (i)}
            {@const name = zoneName(i)}
            <div class="zone">
              <button
                type="button"
                class="sm"
                aria-pressed={activeZone === i}
                title="Colour the skin that swings with this zone in the preview"
                onclick={() => (activeZone = activeZone === i ? null : i)}>{name}</button
              >
              <span class="range"
                ><input
                  type="range"
                  aria-label="Size of {name}"
                  title="How far around its line the zone reaches, percent of the figure's height"
                  min={ZONE_SIZE[0]}
                  max={ZONE_SIZE[1]}
                  step="0.5"
                  bind:value={z.size}
                  onpointerdown={() => (activeZone = i)}
                  onfocus={() => (activeZone = i)}
                /><output>{z.size}%</output></span
              >
              {#if z.kind !== 'tail'}
                <button type="button" class="sm ghost" disabled={draft.zones.length >= MAX_ZONES} title="Add the same zone on the other side" onclick={() => mirrorZone(i)}>Mirror</button>
              {/if}
              <button type="button" class="icon-only sm ghost" title={`Remove ${name}`} aria-label={`Remove ${name}`} onclick={() => removeZone(i)}><Icon name="trash" /></button>
            </div>
          {/each}
          {#if draft.zones.length}
            <div class="checks">
              <label title="Dots at the ends of the zones (and at the face parts), and the skin of the zone in work in blue"><input type="checkbox" bind:checked={showDots} />Show markers and colour</label>
            </div>
          {/if}
        </section>

        <section aria-labelledby="m3-phys">
          <h3 id="m3-phys">Hair and clothes</h3>
          {#if traits.springs}
            {@render slider('colliderRadius', 'Collision size', '%', "Size of the model's collision shapes that keep hair and clothes out of the body; 100 % is the model's own size", 5)}
            <p class="help">
              Use sparingly: larger values lift hair and clothes off the body, which helps where they cut into it but looks
              puffed up quickly.
            </p>
            <div class="checks">
              <label title="Off: this character has its own stiffness and damping"
                ><input type="checkbox" checked={!draft.springs} disabled={!loaded} onchange={(e) => setOwnSprings(!e.currentTarget.checked)} />Use the global stiffness and damping</label
              >
            </div>
            {#if draft.springs}
              <label class="field" title="How firmly this character's hair and clothes spring back into shape; 100 % is the model's own setting">
                <span class="label">Stiffness</span>
                <span class="range"><input type="range" min="0" max={MAX_SPRING_PCT} step="5" bind:value={draft.springs.stiffness} disabled={!loaded} /><output>{draft.springs.stiffness}%</output></span>
              </label>
              <label class="field" title="How soon this character's hair and clothes stop swinging; 100 % is the model's own setting, 10 % (the lowest) lets them swing long">
                <span class="label">Damping</span>
                <span class="range"><input type="range" min={MIN_DAMPING_PCT} max={MAX_SPRING_PCT} step="5" bind:value={draft.springs.damping} disabled={!loaded} /><output>{draft.springs.damping}%</output></span>
              </label>
              <p class="help">The sliders in the Avatar card do not change this character.</p>
            {:else}
              <p class="help">Now {settings.avatar3dStiffness}% stiffness and {settings.avatar3dDamping}% damping, set in the Avatar card for all 3D characters without values of their own.</p>
            {/if}
          {:else}
            <p class="help">Nothing swings on this model. Add zones under Swinging parts{traits.chains.length ? " or turn on the model's own bones" : ''}.</p>
          {/if}
        </section>

        {#if traits.parts.length > 1}
          <section aria-labelledby="m3-cloth">
            <h3 id="m3-cloth">Loose clothes</h3>
            <p class="help">
              Moves the chosen parts as cloth that hangs and swings on the body. Only for loose clothes such as long dresses and wide skirts:
              tight ones look better without. Parts whose name sounds loose are marked. Needs a graphics card with WebGPU.
            </p>
            <div class="parts-list cloth" role="group" aria-label="Parts that move as cloth">
              {#each traits.parts.filter((p, i) => shown[i] || draft.cloth?.parts.includes(p.key)) as p (p.key)}
                {@const on = !!draft.cloth?.parts.includes(p.key)}
                <label title={p.label}
                  ><input
                    type="checkbox"
                    checked={on}
                    disabled={!loaded || (!on && (draft.cloth?.parts.length ?? 0) >= MAX_CLOTH_PARTS)}
                    onchange={(e) => setCloth(p.key, e.currentTarget.checked)}
                  /><span>{p.label}{looksLoose(p.label) ? ' (suggested)' : ''}</span></label
                >
              {/each}
            </div>
            {#if draft.cloth}
              {#if !settings.avatarCloth}<p class="help" role="note">Cloth-Simulation is switched off in the Graphics menu.</p>{/if}
              <label class="field" title="Down to here the part is held to the body, percent of its height from its top. For a skirt about 25, for a long dress the height of the hips, about 30">
                <span class="label">Held down to</span>
                <span class="range"
                  ><input
                    type="range"
                    min={CLOTH_PCT[0]}
                    max={CLOTH_PCT[1] - CLOTH_GAP}
                    step="1"
                    bind:value={draft.cloth.hold}
                    oninput={() => draft.cloth && (draft.cloth.free = Math.max(draft.cloth.free, draft.cloth.hold + CLOTH_GAP))}
                  /><output>{Math.round(draft.cloth.hold)}%</output></span
                >
              </label>
              <label class="field" title="From here on the part hangs freely, percent of its height from its top. For a skirt about 60, for a long dress about 45">
                <span class="label">Free from</span>
                <span class="range"
                  ><input
                    type="range"
                    min={CLOTH_PCT[0] + CLOTH_GAP}
                    max={CLOTH_PCT[1]}
                    step="1"
                    bind:value={draft.cloth.free}
                    oninput={() => draft.cloth && (draft.cloth.hold = Math.min(draft.cloth.hold, draft.cloth.free - CLOTH_GAP))}
                  /><output>{Math.round(draft.cloth.free)}%</output></span
                >
              </label>
              {#if clothNote}<p class="warn" role="status"><Icon name="alert" />These parts only follow the bones now: {clothNote}</p>{/if}
            {/if}
          </section>
        {/if}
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
  .view {
    position: relative;
    flex: 1;
    min-height: 160px;
    border: 1px solid var(--border);
    border-radius: var(--r);
    overflow: hidden;
    background: var(--surface-2);
  }
  /* Positioned, so it is drawn over the background image. */
  .stage {
    position: absolute;
    inset: 0;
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
  .stage {
    cursor: grab;
  }
  .stage.placing {
    cursor: crosshair;
  }
  .stage.grab {
    cursor: grabbing;
  }
  .parts {
    position: relative;
  }
  .parts-btn {
    width: 100%;
    justify-content: space-between;
  }
  .parts-pop {
    position: absolute;
    z-index: 5;
    inset: calc(100% + 4px) 0 auto;
    display: grid;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--r);
    background: var(--surface);
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.3);
  }
  .parts-tools {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .parts-tools input {
    flex: 1 1 100%;
    min-width: 0;
  }
  .parts-list {
    max-height: 300px;
    overflow: auto;
    display: grid;
    gap: 2px;
  }
  .parts-list.cloth {
    max-height: 160px;
  }
  .parts-list label {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 4px;
    border-radius: 4px;
    cursor: pointer;
    user-select: none;
  }
  .parts-list label:hover {
    background: var(--acc-soft);
  }
  .parts-list span {
    overflow-wrap: anywhere;
  }
  .parts-list input {
    flex: none;
    accent-color: var(--acc);
  }
  .face-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .face-row > span {
    flex: 1;
    font-size: var(--fs-sm);
  }
  .zone,
  .zone-add {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .zone .range {
    flex: 1 1 110px;
  }
  .dim {
    color: var(--text-3);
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
