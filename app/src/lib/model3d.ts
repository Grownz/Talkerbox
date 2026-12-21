// 3D characters: the `model3d.json` manifest (mirror of src-tauri/src/model3d.rs) and its licence in plain words.

/** A yes/no licence flag; `unknown` when the model does not say. */
export type Allow = 'yes' | 'no' | 'unknown'

/** Licence and author data in the VRM 1.0 terms (VRM 0.x and plain glTF values are mapped by the backend). */
export interface ModelMeta {
  name?: string
  version?: string
  authors: string[]
  copyrightInformation?: string
  contactInformation?: string
  references: string[]
  licenseUrl?: string
  otherLicenseUrl?: string
  /** VRM 0.x and plain glTF only. */
  licenseName?: string
  /** VRM 0.x only. */
  otherPermissionUrl?: string
  /** Plain glTF and FBX only: the tool that wrote the file. */
  generator?: string
  /** MMD and FBX only: the model's comment, where MMD models state their terms of use as free text (plain text, never HTML). */
  comment?: string
  avatarPermission: string
  commercialUsage: string
  creditNotation: string
  modification: string
  allowRedistribution: Allow
  allowExcessivelyViolentUsage: Allow
  allowExcessivelySexualUsage: Allow
  allowAntisocialOrHateUsage: Allow
  allowPoliticalOrReligiousUsage: Allow
}

export interface ModelManifest {
  version: number
  /** `vrm`, `glb` for a plain rigged glTF model, `pmx` for an MMD model, `fbx` or `blend` (converted to glTF at import). */
  format: 'vrm' | 'glb' | 'pmx' | 'fbx' | 'blend'
  /** `model.vrm`, `model.glb`, `mmd.glb`, `fbx.glb` or `blend.glb`. */
  file: string
  originalName: string
  bytes: number
  /** VRM: `1.0` or `0.x`; plain glTF: its glTF version (`2.0`); MMD: its PMX version (`2.0` or `2.1`); FBX: `7.1` to `7.7`. */
  specVersion: string
  stats: { nodes: number; meshes: number; materials: number; textures: number; images: number; imageBytes: number; triangles: number; joints: number; springChains: number | null }
  /** The character image is the model's own thumbnail or a preview rendered by the app (else a placeholder). */
  thumbnail: boolean
  meta: ModelMeta
  /** MMD, FBX and Blender only: textures that are missing or could not be used (`path: reason`); those parts show a flat colour. */
  missingTextures?: string[]
  /** Blender only: materials whose nodes could not be translated; they show a plain colour. */
  untranslatedMaterials?: string[]
  /** Blender only: what the conversion simplified or left out, one sentence each. */
  conversionNotices?: string[]
}

/** Short description of the model file for the character list: `VRM 1.0`, `GLB (glTF 2.0)`, `MMD (PMX 2.0)` or `FBX 7.4`. */
export const formatText = (m: Pick<ModelManifest, 'format' | 'specVersion'>) =>
  m.format === 'glb'
    ? `GLB (glTF ${m.specVersion})`
    : m.format === 'pmx'
      ? `MMD (PMX ${m.specVersion})`
      : m.format === 'blend'
        ? `Blender ${m.specVersion}`
        : `${m.format.toUpperCase()} ${m.specVersion}`

const NOT_STATED = 'Not stated'
const WHO: Record<string, string> = {
  onlyAuthor: 'Only the author',
  onlySeparatelyLicensedPerson: 'Only people the author licensed separately',
  everyone: 'Everyone',
}
const COMMERCIAL: Record<string, string> = {
  personalNonProfit: 'Personal, non-profit use only',
  personalProfit: 'Personal use, also for profit',
  corporation: 'Allowed, also for companies',
}
const CREDIT: Record<string, string> = { required: 'Required', unnecessary: 'Not needed' }
const MODIFY: Record<string, string> = {
  prohibited: 'Not allowed',
  allowModification: 'Allowed, but changed versions may not be shared',
  allowModificationRedistribution: 'Allowed, changed versions may be shared',
}
const yesNo = (a: Allow) => (a === 'yes' ? 'Allowed' : a === 'no' ? 'Not allowed' : NOT_STATED)

/** The licence as label/value rows, in plain words. */
export function licenceRows(m: ModelMeta): [string, string][] {
  return [
    ['Use as an avatar', WHO[m.avatarPermission] ?? NOT_STATED],
    ['Commercial use', COMMERCIAL[m.commercialUsage] ?? NOT_STATED],
    ['Credit', CREDIT[m.creditNotation] ?? NOT_STATED],
    ['Changes', MODIFY[m.modification] ?? NOT_STATED],
    ['Sharing the model file', yesNo(m.allowRedistribution)],
    ['Violent content', yesNo(m.allowExcessivelyViolentUsage)],
    ['Sexual content', yesNo(m.allowExcessivelySexualUsage)],
    ['Antisocial or hateful content', yesNo(m.allowAntisocialOrHateUsage)],
    ['Political or religious content', yesNo(m.allowPoliticalOrReligiousUsage)],
  ]
}

/** Exporting the model needs the user's yes unless its licence clearly allows sharing it. */
export const needsRightsConfirm = (m: ModelMeta) => m.allowRedistribution !== 'yes'

const authorText = (m: ModelMeta) => (m.authors.length ? m.authors.join(', ') : 'the author')

/** Points the user should know before using or sharing the model. */
export function licenceWarnings(m: ModelMeta): string[] {
  const w: string[] = []
  if (!m.authors.length) w.push('No author is named.')
  if (m.comment) w.push('The terms of use are only given as free text in the model comment; read them before you use or share the model.')
  else if (!m.licenseUrl && !m.otherLicenseUrl && !m.licenseName) w.push('No licence is given; ask the author before you use it in public.')
  if (m.creditNotation === 'required') w.push(`Credit required: name ${authorText(m)} when you show this avatar.`)
  if (m.creditNotation === 'unknown') w.push('The model does not say whether credit is needed; naming the author is the safe choice.')
  if (needsRightsConfirm(m)) w.push(`Sharing the model file is ${m.allowRedistribution === 'no' ? 'not allowed' : 'not stated'} by its licence.`)
  return w
}

/** The question asked before exporting a model whose licence does not clearly allow sharing it. */
export function rightsQuestion(character: string, m: ModelMeta): string {
  const licence = m.licenseUrl ?? m.otherLicenseUrl ?? m.licenseName ?? (m.comment ? 'see the terms of use in the model comment' : 'none given')
  return (
    `The licence of the 3D model in "${character}" ${m.allowRedistribution === 'no' ? 'does not allow' : 'does not say whether it allows'} ` +
    `sharing the model file. The .tbavatar file contains the full model.\n\nAuthor: ${authorText(m)}\nLicence: ${licence}\n\n` +
    'Export it anyway? Only do so if you have the right to share it (for example, for your own backup).'
  )
}
