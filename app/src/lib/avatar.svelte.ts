// Main-window side of the avatar: the puppet window, the docked view in the sidebar, and events to both.
import { invoke } from '@tauri-apps/api/core'
import { emitTo, listen } from '@tauri-apps/api/event'
import type { AvatarSentence } from './avatarQueue'
import type { Mood } from './emotion'
import type { GraphicsSettings } from './graphics3d'
import type { VoiceDetail } from './voices'
import { LocalBus } from './localBus'

export type AvatarBg = 'normal' | 'green' | 'transparent'
export interface AvatarOptions {
  bg: AvatarBg
  /** Background image, shown in transparent mode (see Settings.avatarBgImage). */
  image: string | null
  /** 0-100: background alpha in transparent mode, figure opacity otherwise. */
  opacity: number
  /** 0-100: facial expression strength (0 = off) and per-mood intensity (see Settings.avatarExpression). */
  expression: number
  moods: Partial<Record<Mood, number>>
  /** Percent of a 3D model's own spring-bone stiffness (0-200) and damping (10-200) (hair, clothes); see Settings.avatar3dStiffness. */
  stiffness: number
  damping: number
  /** Graphics settings of the 3D view (see Settings.avatarGraphics). */
  graphics: GraphicsSettings
  /** Show the FPS figure (see Settings.avatarShowFps). */
  showFps: boolean
  /** Loose clothes are simulated (see Settings.avatarCloth). */
  cloth: boolean
  /** Saved character id; null = built-in demo figure. */
  character: string | null
  /** Bumped when a saved character changes, so the puppet reloads it. */
  rev: number
  /** Bumped when face animations are added or removed. */
  animRev?: number
}

/**
 * `open` turns true when the puppet page reports ready and false when its window is destroyed.
 * `docked`: the avatar is shown in the main window's sidebar instead (App.svelte keeps `settings.avatarDocked` in sync).
 * `rev` is bumped after a character is saved (see AvatarOptions.rev).
 */
export const avatar = $state({ open: false, docked: false, rev: 0, animRev: 0 })

/** The avatar is shown somewhere (window or sidebar), so speech should send it mouth data. */
export const avatarShown = () => avatar.open || avatar.docked

/** Opens the puppet window, or recreates it when the transparency differs (it can only be set at creation). */
export const puppetOpen = (transparent: boolean) => invoke<void>('puppet_open', { transparent })
/** Only recreates an already open window (transparency is fixed at creation); never opens one. */
export const puppetRetransparent = (transparent: boolean) => invoke<void>('puppet_retransparent', { transparent })
export const puppetClose = () => invoke<void>('puppet_close')
/** The avatar switch: off hides it wherever it is (the docked view or the window), on opens the window. */
export async function toggleAvatar(bg: AvatarBg) {
  if (avatar.docked) avatar.docked = false
  else if (avatar.open) await puppetClose()
  else await puppetOpen(bg === 'transparent')
}
/** Double-click on the docked avatar: back into its own window (with the saved bounds). */
export async function undock(bg: AvatarBg) {
  if (!avatar.docked) return
  avatar.docked = false
  try {
    await puppetOpen(bg === 'transparent')
  } catch (e) {
    avatar.docked = true
    throw e
  }
}

/** Event source of the docked view (PuppetView takes its `listen`). */
export const docked = new LocalBus()

/** Tracks the puppet window; `options` is read whenever a (re)created puppet asks for its settings. */
export function watchPuppet(options: () => AvatarOptions, onOpacity: (v: number) => void): () => void {
  const off = [
    listen('avatar://ready', () => {
      // A window that opens while the avatar is docked is stray (it must not show twice): close it again.
      if (avatar.docked) return void puppetClose().catch(() => {})
      avatar.open = true
      sendToPuppet('avatar://options', options())
      resyncAvatar()
    }),
    listen('avatar://closed', () => (avatar.open = false)),
    // The window's dock button; the backend closes the window right after.
    listen('avatar://dock', () => {
      avatar.open = false
      avatar.docked = true
    }),
    // The avatar window opacity slider; the options effect in App.svelte sends the value back to the window.
    listen<number>('avatar://opacity', (e) => onOpacity(e.payload)),
    // WebView2 keeps a minimised page running; the docked view pauses its drawing like the window does.
    listen<boolean>('app://minimized', (e) => docked.emit('avatar://minimized', e.payload)),
  ]
  // After a reload of this window an avatar window may still be open: it answers with `avatar://ready`.
  void Promise.all(off).then(() => emitTo('puppet', 'avatar://ping').catch(() => {}))
  return () => off.forEach((p) => void p.then((u) => u()))
}

/** The chat's voice list and choice, mirrored by the voice menu in the avatar window's title bar. */
export interface AvatarVoices {
  voices: string[]
  details: VoiceDetail[]
  packNames: Record<string, string>
  value: string | null
}

/** Only the avatar window has the menu (the docked view has no title bar). */
export const sendVoices = (v: AvatarVoices) => void emitTo('puppet', 'avatar://voices', v).catch(() => {})

/** Keeps the avatar window's voice menu in step with the chat's: a window that becomes ready gets `current`, and a voice
 * picked there (`puppet_set_voice`) reaches `choose` only if `current` offers it. */
export function watchVoices(current: () => AvatarVoices, choose: (id: string) => void): () => void {
  const off = [
    listen('avatar://ready', () => sendVoices(current())),
    listen<string>('avatar://voice', (e) => void (current().voices.includes(e.payload) && choose(e.payload))),
  ]
  return () => off.forEach((p) => void p.then((u) => u()))
}

const resyncs = new Set<() => AvatarSentence[]>()
/** A speaker registers what it is playing; `resyncAvatar` hands it to an avatar that has just appeared. */
export const onResync = (active: () => AvatarSentence[]) => void resyncs.add(active)
/** Sends the sentences playing right now to the (new) avatar view, so its mouth carries on instead of stopping. */
export function resyncAvatar() {
  for (const active of resyncs) for (const s of active()) sendToPuppet('avatar://sentence', s)
}

/** Events go to the puppet window while it is open and to the docked view while it is shown. */
export function sendToPuppet(event: string, payload?: unknown) {
  if (avatar.open) void emitTo('puppet', event, payload).catch(() => {})
  if (avatar.docked) docked.emit(event, payload)
}
