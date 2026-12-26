// Files dropped on the Characters card: what each one is, and whether the drop landed on the card.

export type DropKind = 'image' | 'package' | 'model' | 'animation'

const IMAGES = ['png', 'jpg', 'jpeg', 'webp']
/**
 * 3D models: VRM, glTF, MMD, FBX (a .pmx or .fbx, or a .zip holding one) and Blender files (.blend). A .gltf and the
 * older MMD files (.pmd, motions .vmd, poses .vpd) are passed on too, so the backend can say why they are refused.
 */
export const MODELS = ['vrm', 'glb', 'gltf', 'pmx', 'fbx', 'blend', 'zip', 'pmd', 'vmd', 'vpd']

/** A Blender file, converted by an installed Blender (slow: the UI says so while it runs). */
export const isBlend = (path: string) => /\.blend$/i.test(path)

/** What a dropped file is, judged by its extension (the backend checks the content again); null = not importable. */
export function dropKind(path: string): DropKind | null {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return ext === 'tbavatar' ? 'package' : ext === 'json' ? 'animation' : MODELS.includes(ext) ? 'model' : IMAGES.includes(ext) ? 'image' : null
}

/** Splits a drop into the importable files (in drop order) and the names of the rest. */
export function sortDrop(paths: string[]): { files: { path: string; kind: DropKind }[]; skipped: string[] } {
  const files: { path: string; kind: DropKind }[] = []
  const skipped: string[] = []
  for (const path of paths) {
    const kind = dropKind(path)
    if (kind) files.push({ path, kind })
    else skipped.push(path.split(/[\\/]/).pop() || path)
  }
  return { files, skipped }
}

/** Whether a drop position (physical px, relative to the webview) is inside `r` (CSS px). */
export function insideRect(pos: { x: number; y: number }, r: { left: number; top: number; right: number; bottom: number }, dpr: number): boolean {
  const x = pos.x / (dpr || 1)
  const y = pos.y / (dpr || 1)
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
}
