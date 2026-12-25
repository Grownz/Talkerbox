//! 3D characters: import checks for VRM models and plain rigged glTF models (both binary glTF, GLB), their licence
//! data and the `model3d.json` manifest stored next to `model.vrm` or `model.glb` in the character folder. The format
//! is told by the content: a GLB with the VRM extension is a VRM, any other GLB a plain glTF model. Nothing in the
//! model is decoded or run here: only the GLB header, its chunk table and the JSON chunk are read; embedded images are
//! checked by their header bytes, and one is at most sliced out as the thumbnail.

use crate::config::{MAX_SPRING_PCT, MIN_DAMPING_PCT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

pub const MANIFEST_FILE: &str = "model3d.json";
pub const MANIFEST_VERSION: u32 = 1;
pub const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
/// Largest model file (the user's choice for v1).
pub const MAX_MODEL_BYTES: u64 = 200 * 1024 * 1024;
/// Largest glTF JSON chunk; real VRM files have well under 2 MB of JSON.
pub const MAX_JSON_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_NODES: usize = 10_000;
pub const MAX_MESHES: usize = 2_000;
pub const MAX_MATERIALS: usize = 1_000;
pub const MAX_TEXTURES: usize = 1_000;
pub const MAX_IMAGES: usize = 1_000;
/// Largest single embedded image (bytes as stored, PNG/JPEG/WebP/AVIF compressed).
pub const MAX_EMBEDDED_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
/// Sum over all primitives (index count / 3 for triangle lists), as often as nodes draw them.
pub const MAX_TRIANGLES: u64 = 1_000_000;
/// Joints of the largest skin (bones that deform one mesh).
pub const MAX_JOINTS: usize = 1_024;
/// Embedded images are decoded to RGBA textures on the GPU: each side at most `rig::MAX_SIDE` (8192 px), and all of
/// them together at most this many GPU bytes, estimated as width x height x 4 bytes x 4/3 for the mipmaps
/// (1 GiB: twelve 4096 x 4096 or 48 2048 x 2048 textures).
pub const MAX_TEXTURE_GPU_BYTES: u64 = 1024 * 1024 * 1024;
/// Accessors the renderer allocates fresh instead of viewing the file's data: those without a buffer view (zero-filled,
/// `count` elements) and sparse ones (copied). Their decoded bytes together at most this much.
pub const MAX_ALLOCATED_ACCESSOR_BYTES: u64 = 512 * 1024 * 1024;
/// Vertex positions of all meshes together; shared accessors count once.
pub const MAX_VERTICES: u64 = 10_000_000;
/// Graphics memory of all morph targets: the renderer takes 16 bytes per vertex, target and attribute (position, normal,
/// colour), for the vertices a primitive uses.
pub const MAX_MORPH_BYTES: u64 = 1024 * 1024 * 1024;
/// Buffer views together. The renderer copies each one it uses, so views that overlap multiply the file's data; those of
/// a sound file add up to at most its size.
pub const MAX_VIEW_BYTES: u64 = 2 * MAX_MODEL_BYTES;
/// Licence texts and names are cut to this many characters, lists to `MAX_LIST` entries.
const MAX_TEXT_CHARS: usize = 2_000;
/// An MMD model's comment (its terms of use) is cut to this many characters.
const MAX_COMMENT_CHARS: usize = 8_000;
const MAX_LIST: usize = 32;
/// The stored original file name (display only) is cut to this many characters.
const MAX_ORIGINAL_NAME_CHARS: usize = 255;
/// Compression extensions need a WebAssembly decoder, which the app's content security policy does not allow. They are
/// refused when only listed in `extensionsUsed` too: the renderer cannot load Draco without a decoder even then, and
/// a Meshopt or Basis fallback is rare enough not to be worth a special path.
const UNSUPPORTED_EXTENSIONS: [(&str, &str); 4] = [
    ("KHR_draco_mesh_compression", "Draco mesh compression"),
    ("EXT_meshopt_compression", "Meshopt compression"),
    ("KHR_meshopt_compression", "Meshopt compression"),
    ("KHR_texture_basisu", "KTX2/Basis texture compression"),
];

/// Shown instead of a thumbnail when the model has none: 1 x 1 transparent PNG.
pub const PLACEHOLDER_PNG: [u8; 68] = [
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0B, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0x60, 0x00, 0x02, 0x00,
    0x00, 0x05, 0x00, 0x01, 0xE9, 0xFA, 0xDC, 0xD8, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

/// Model file format: VRM, a plain rigged glTF model (`glb`), an MMD model (`pmx`), an FBX model (`fbx`) or a Blender
/// file (`blend`); the last three are converted into a plain glTF model at import (pmx.rs, fbx.rs, blend.rs) and told by
/// `pmx::MARKER`, `fbx::MARKER` or `blend::MARKER` in its `asset.extras`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Vrm,
    Glb,
    Pmx,
    Fbx,
    Blend,
}

/// Every model file name a character folder or package can hold (`Format::file`).
pub const MODEL_FILES: [&str; 5] = ["model.vrm", "model.glb", "mmd.glb", "fbx.glb", "blend.glb"];

impl Format {
    /// The model file in the character folder.
    pub fn file(self) -> &'static str {
        match self {
            Format::Vrm => MODEL_FILES[0],
            Format::Glb => MODEL_FILES[1],
            Format::Pmx => MODEL_FILES[2],
            Format::Fbx => MODEL_FILES[3],
            Format::Blend => MODEL_FILES[4],
        }
    }
}

/// A yes/no licence flag; `unknown` when the model does not say.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Allow {
    Yes,
    No,
    #[default]
    Unknown,
}

/// Licence and author data, normalised to the VRM 1.0 terms (VRM 0.x and plain glTF values are mapped). Missing
/// texts are absent; missing or unrecognised permissions are `unknown`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copyright_information: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact_information: Option<String>,
    #[serde(default)]
    pub references: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_license_url: Option<String>,
    /// VRM 0.x and plain glTF only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_name: Option<String>,
    /// VRM 0.x only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_permission_url: Option<String>,
    /// Plain glTF: the tool that wrote the file (`asset.generator`); FBX: the application and exporter that wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generator: Option<String>,
    /// MMD: the model's comment (Japanese, then English), where MMD models state their terms of use as free text; FBX:
    /// the comment of its scene information.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// `onlyAuthor`, `onlySeparatelyLicensedPerson`, `everyone` or `unknown`.
    pub avatar_permission: String,
    /// `personalNonProfit`, `personalProfit`, `corporation` or `unknown`.
    pub commercial_usage: String,
    /// `required`, `unnecessary` or `unknown`.
    pub credit_notation: String,
    /// `prohibited`, `allowModification`, `allowModificationRedistribution` or `unknown`.
    pub modification: String,
    pub allow_redistribution: Allow,
    pub allow_excessively_violent_usage: Allow,
    pub allow_excessively_sexual_usage: Allow,
    pub allow_antisocial_or_hate_usage: Allow,
    pub allow_political_or_religious_usage: Allow,
}

/// What the import counted; shown in the UI and kept for later phases (renderer limits).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub nodes: usize,
    pub meshes: usize,
    pub materials: usize,
    pub textures: usize,
    pub images: usize,
    pub image_bytes: u64,
    pub triangles: u64,
    /// Joints of the largest skin.
    pub joints: usize,
    /// Spring-bone chains (hair, clothes): VRM 1.0 springs, VRM 0.x bone group roots; 0 = a stiff model.
    /// None for characters imported before this was counted.
    #[serde(default)]
    pub spring_chains: Option<usize>,
}

/// `model3d.json` in a 3D character's folder. Written on import from the model itself (never taken from a package).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: u32,
    pub format: Format,
    /// The model file in the character folder (`Format::file`: `model.vrm` or `model.glb`).
    pub file: String,
    /// File name the model was imported from (display only).
    pub original_name: String,
    pub bytes: u64,
    /// `1.0` (VRMC_vrm) or `0.x` (legacy VRM extension); a plain glTF model: its `asset.version` (`2.0`); MMD: the PMX
    /// version (`2.0`, `2.1`); FBX: the FBX version (`7.1` to `7.7`).
    pub spec_version: String,
    pub stats: Stats,
    /// The character image is the model's own thumbnail or a preview rendered by the app (`rig::save_thumbnail`); else a placeholder.
    pub thumbnail: bool,
    pub meta: Meta,
    /// MMD, FBX and Blender only: textures that are missing or could not be used, each `path: reason` (at most `MAX_LIST`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_textures: Vec<String>,
    /// Blender only: materials whose nodes could not be translated; they show a plain colour (at most `MAX_LIST`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub untranslated_materials: Vec<String>,
    /// Blender only: what the conversion simplified or left out, one sentence each (at most `MAX_LIST`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conversion_notices: Vec<String>,
}

/// Animation targets a model expression can be chosen for (`TARGETS` in src/lib/look3d.ts).
pub const LOOK_TARGETS: [&str; 11] = ["aa", "ih", "ee", "oh", "ou", "blink", "happy", "sad", "angry", "surprised", "lookUp"];
/// Bones a joint can be chosen for in "Edit model" (`BONE_TARGETS` in src/lib/look3d.ts).
pub const BONE_TARGETS: [&str; 11] = ["hips", "spine", "chest", "neck", "head", "leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand"];
/// Face landmarks for generated expressions (`FACE_ROLES` in src/lib/look3d.ts).
pub const FACE_ROLES: [&str; 9] = ["eyeL", "eyeR", "browL", "browR", "lipU", "lipL", "mouthL", "mouthR", "mouth"];
/// Largest landmark coordinate, head-bone space in the model's units (`MAX_FACE_COORD` in src/lib/look3d.ts).
pub const MAX_FACE_COORD: f64 = 10000.0;
/// Kinds of swing zones, the most a character has, and the range of their size in percent of the figure's height
/// (`SWING_KINDS`, `MAX_ZONES` and `ZONE_SIZE` in src/lib/look3d.ts).
pub const SWING_KINDS: [&str; 4] = ["hair", "ear", "tail", "bust"];
pub const MAX_ZONES: usize = 16;
pub const ZONE_SIZE: [f64; 2] = [0.5, 20.0];
/// Longest stored expression or joint name (`MAX_EXPRESSION_CHARS` in src/lib/look3d.ts).
pub const MAX_EXPRESSION_CHARS: usize = 128;
/// Most entries of `Look3d::hidden` and the longest one (`MAX_HIDDEN_PARTS` and `MAX_PART_CHARS` in src/lib/look3d.ts).
pub const MAX_HIDDEN_PARTS: usize = 1000;
pub const MAX_PART_CHARS: usize = 128;
/// Most entries of `ClothLook::parts`, the range of its heights and the least way between them (`MAX_CLOTH_PARTS`,
/// `CLOTH_PCT` and `CLOTH_GAP` in src/lib/look3d.ts).
pub const MAX_CLOTH_PARTS: usize = 8;
pub const CLOTH_PCT: [f64; 2] = [0.0, 100.0];
pub const CLOTH_GAP: f64 = 5.0;
const LIGHT_PRESETS: [&str; 4] = ["neutral", "warm", "cool", "dim"];
const FRAMINGS: [&str; 3] = ["auto", "bust", "full"];
/// [min, max] of each number of `Look3d` (`LIMITS` in src/lib/look3d.ts).
pub const LIGHT_AZIMUTH: [f64; 2] = [-180.0, 180.0];
pub const LIGHT_ELEVATION: [f64; 2] = [-30.0, 85.0];
pub const LIGHT_PCT: [f64; 2] = [0.0, 200.0];
pub const SHADOW_PCT: [f64; 2] = [0.0, 100.0];
pub const ZOOM_PCT: [f64; 2] = [50.0, 200.0];
pub const PAN_PCT: [f64; 2] = [-50.0, 50.0];
/// Larger collider radii lift hair and clothes off the body; above 125 % they start to stand off from the head.
pub const COLLIDER_PCT: [f64; 2] = [100.0, 125.0];
/// Crease angle of the smooth shading of plain glTF models, degrees; 0 keeps the model's own normals.
pub const SMOOTH_DEG: [f64; 2] = [0.0, 90.0];

/// Per-character settings of a 3D character (`look3d` in rig.json, edited in "Edit model"). Every field has a default,
/// so older or partial files read; `clamp` brings hand-edited or packaged values back into range.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Look3d {
    /// Target (`LOOK_TARGETS`) -> expression name of the model; "" = none; a missing target is detected by the UI.
    pub map: std::collections::BTreeMap<String, String>,
    /// Bone (`BONE_TARGETS`) -> joint of the model (node name or `#<n>`); a missing bone is found by the UI.
    pub bones: std::collections::BTreeMap<String, String>,
    /// Role (`FACE_ROLES`) -> landmark in head-bone space at rest; the UI generates expressions from it. Empty = none.
    pub face: std::collections::BTreeMap<String, [f64; 3]>,
    /// `neutral`, `warm`, `cool` or `dim`.
    pub light: String,
    pub light_azimuth: f64,
    pub light_elevation: f64,
    pub light_intensity: f64,
    pub ambient: f64,
    pub outline: bool,
    pub shadow: bool,
    pub shadow_strength: f64,
    /// `auto`, `bust` or `full`.
    pub framing: String,
    pub zoom: f64,
    pub pan: f64,
    pub pan_x: f64,
    pub collider_radius: f64,
    pub smooth: f64,
    /// Parts (meshes) switched off: node name or `#<n>`. None: the model's own default (parts hidden in Blender).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden: Option<Vec<String>>,
    /// Loose clothes moved by the cloth simulation of the UI. None: all clothes only follow the bones.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloth: Option<ClothLook>,
    /// The character's own spring stiffness and damping. None: the global settings (`Settings::avatar3d_stiffness`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub springs: Option<Springs>,
    /// Swing zones placed by the user; the UI generates bones, skin weights and springs from them at load.
    pub zones: Vec<SwingZone>,
    /// Models without VRM data: bone chains named as hair, tail, skirt ... swing.
    pub auto_chains: bool,
}

/// A part of the skin that swings although the model has no bones for it: root and tip in the model's own space at rest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SwingZone {
    /// One of `SWING_KINDS`.
    pub kind: String,
    pub root: [f64; 3],
    pub tip: [f64; 3],
    /// Radius around the line from root to tip, percent of the figure's height.
    pub size: f64,
}

/// Parts that move as cloth.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClothLook {
    /// Node names or `#<n>`, as in `Look3d::hidden`.
    pub parts: Vec<String>,
    /// Down to here each part is held to the body, and from here on it hangs freely; percent of its height from its top.
    pub hold: f64,
    pub free: f64,
}

/// Percent of the model's own spring-bone values, in the range of the global sliders.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Springs {
    pub stiffness: f64,
    pub damping: f64,
}

impl Default for Springs {
    fn default() -> Self {
        Self { stiffness: 100.0, damping: 100.0 }
    }
}

impl Default for Look3d {
    fn default() -> Self {
        Self {
            map: Default::default(),
            bones: Default::default(),
            face: Default::default(),
            light: "neutral".into(),
            light_azimuth: 27.0,
            light_elevation: 34.0,
            light_intensity: 100.0,
            ambient: 100.0,
            outline: true,
            shadow: true,
            shadow_strength: 100.0,
            framing: "auto".into(),
            zoom: 100.0,
            pan: 0.0,
            pan_x: 0.0,
            collider_radius: 100.0,
            smooth: 60.0,
            hidden: None,
            cloth: None,
            springs: None,
            zones: Vec::new(),
            auto_chains: true,
        }
    }
}

impl Look3d {
    /// Numbers into their ranges, unknown presets and framings to the default, only known targets and bones with
    /// short names without control characters (bones: not empty), and known face landmarks and swing zones within MAX_FACE_COORD.
    pub fn clamp(&mut self) {
        let d = Look3d::default();
        let fit = |v: &mut f64, [lo, hi]: [f64; 2]| *v = v.clamp(lo, hi);
        fit(&mut self.light_azimuth, LIGHT_AZIMUTH);
        fit(&mut self.light_elevation, LIGHT_ELEVATION);
        fit(&mut self.light_intensity, LIGHT_PCT);
        fit(&mut self.ambient, LIGHT_PCT);
        fit(&mut self.shadow_strength, SHADOW_PCT);
        fit(&mut self.zoom, ZOOM_PCT);
        fit(&mut self.pan, PAN_PCT);
        fit(&mut self.pan_x, PAN_PCT);
        fit(&mut self.collider_radius, COLLIDER_PCT);
        fit(&mut self.smooth, SMOOTH_DEG);
        if let Some(s) = &mut self.springs {
            fit(&mut s.stiffness, [0.0, f64::from(MAX_SPRING_PCT)]);
            fit(&mut s.damping, [f64::from(MIN_DAMPING_PCT), f64::from(MAX_SPRING_PCT)]);
        }
        if !LIGHT_PRESETS.contains(&self.light.as_str()) {
            self.light = d.light;
        }
        if !FRAMINGS.contains(&self.framing.as_str()) {
            self.framing = d.framing;
        }
        let name = |v: &str, max: usize| v.chars().count() <= max && !v.chars().any(char::is_control);
        self.map.retain(|k, v| LOOK_TARGETS.contains(&k.as_str()) && name(v, MAX_EXPRESSION_CHARS));
        self.bones.retain(|k, v| BONE_TARGETS.contains(&k.as_str()) && !v.is_empty() && name(v, MAX_EXPRESSION_CHARS));
        let part_keys = |keys: &mut Vec<String>, most: usize| {
            let mut seen = std::collections::HashSet::new();
            keys.retain(|v| !v.is_empty() && name(v, MAX_PART_CHARS) && seen.insert(v.clone()));
            keys.truncate(most);
        };
        if let Some(h) = &mut self.hidden {
            part_keys(h, MAX_HIDDEN_PARTS);
        }
        if let Some(c) = &mut self.cloth {
            part_keys(&mut c.parts, MAX_CLOTH_PARTS);
            c.hold = c.hold.clamp(CLOTH_PCT[0], CLOTH_PCT[1] - CLOTH_GAP);
            c.free = c.free.max(c.hold + CLOTH_GAP).min(CLOTH_PCT[1]);
        }
        if self.cloth.as_ref().is_some_and(|c| c.parts.is_empty() || !(c.hold + c.free).is_finite()) {
            self.cloth = None;
        }
        self.face.retain(|k, v| FACE_ROLES.contains(&k.as_str()) && v.iter().all(|x| x.is_finite()));
        self.zones.retain(|z| SWING_KINDS.contains(&z.kind.as_str()) && z.root.iter().chain(&z.tip).chain([&z.size]).all(|x| x.is_finite()));
        self.zones.truncate(MAX_ZONES);
        for z in &mut self.zones {
            z.size = z.size.clamp(ZONE_SIZE[0], ZONE_SIZE[1]);
        }
        for x in self.face.values_mut().flatten().chain(self.zones.iter_mut().flat_map(|z| z.root.iter_mut().chain(&mut z.tip))) {
            *x = x.clamp(-MAX_FACE_COORD, MAX_FACE_COORD);
        }
    }
}

/// A parsed model: its manifest and the embedded thumbnail (a PNG, JPEG or WebP within the image limits), if any.
/// Plain glTF models have no thumbnail.
#[derive(Debug)]
pub struct Parsed<'a> {
    pub manifest: Manifest,
    pub thumbnail: Option<&'a [u8]>,
}

const DAMAGED: &str = "The model file is damaged";

fn u32_at(b: &[u8], i: usize) -> Option<usize> {
    b.get(i..i.checked_add(4)?).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
}

/// The JSON chunk and the first BIN chunk of a GLB file, with every length checked against the file.
pub(crate) fn glb_chunks(b: &[u8]) -> Result<(&[u8], &[u8]), String> {
    if b.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    if !b.starts_with(b"glTF") {
        // A .gltf file is JSON with its data in further files (or inline data URIs): content-sniffed, whatever its name.
        let text = b.strip_prefix("\u{feff}".as_bytes()).unwrap_or(b);
        if text.iter().find(|c| !c.is_ascii_whitespace()) == Some(&b'{') {
            return Err("Only self-contained .glb files are supported, not .gltf files with separate data files".into());
        }
        return Err("Not a 3D model (the file is not a binary glTF: .vrm or .glb)".into());
    }
    if u32_at(b, 4) != Some(2) {
        return Err("Only glTF 2.0 models are supported".into());
    }
    if u32_at(b, 8) != Some(b.len()) {
        return Err(format!("{DAMAGED} (its length does not match its header)"));
    }
    let (mut pos, mut json, mut bin) = (12, None, None);
    while pos < b.len() {
        let len = u32_at(b, pos).ok_or(DAMAGED)?;
        let kind = b.get(pos + 4..pos + 8).ok_or(DAMAGED)?;
        let start = pos + 8;
        let end = start.checked_add(len).filter(|&e| e <= b.len()).ok_or(DAMAGED)?;
        let chunk = &b[start..end];
        if json.is_none() {
            if kind != b"JSON" {
                return Err(format!("{DAMAGED} (no JSON chunk)"));
            }
            if len as u64 > MAX_JSON_BYTES {
                return Err(format!("The model's description is larger than {} MB", MAX_JSON_BYTES / 1024 / 1024));
            }
            json = Some(chunk);
        } else if kind == b"BIN\0" && bin.is_none() {
            bin = Some(chunk);
        }
        pos = end;
    }
    Ok((json.ok_or(DAMAGED)?, bin.unwrap_or_default()))
}

fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

fn index(v: &Value, key: &str) -> Option<usize> {
    v.get(key)?.as_u64().and_then(|i| usize::try_from(i).ok())
}

fn cap(what: &str, n: usize, max: usize) -> Result<(), String> {
    if n > max {
        return Err(format!("The model has {n} {what}; at most {max} are supported"));
    }
    Ok(())
}

/// Every accessor reads inside its buffer view (offset, stride and element size in checked arithmetic), sparse ones
/// too, and what the renderer must allocate fresh stays under `MAX_ALLOCATED_ACCESSOR_BYTES`.
fn check_accessors(g: &Value, views: &[(usize, usize, u64)]) -> Result<(), String> {
    let out_of_range = || format!("{DAMAGED} (an accessor is out of range)");
    let size = |c: Option<u64>| match c {
        Some(5120 | 5121) => Some(1u64),
        Some(5122 | 5123) => Some(2),
        Some(5125 | 5126) => Some(4),
        _ => None,
    };
    // Bytes `count` elements of `elem` bytes need from `offset` in a view of `len` bytes with `stride` (0: packed).
    let fits = |offset: u64, count: u64, elem: u64, stride: u64, len: usize| -> Option<bool> {
        if count == 0 {
            return Some(true);
        }
        let end = offset.checked_add((count - 1).checked_mul(stride.max(elem))?)?.checked_add(elem)?;
        Some(end <= len as u64)
    };
    let mut allocated = 0u64;
    for a in arr(g, "accessors") {
        let comps = match a.get("type").and_then(Value::as_str) {
            Some("SCALAR") => 1,
            Some("VEC2") => 2,
            Some("VEC3") => 3,
            Some("VEC4" | "MAT2") => 4,
            Some("MAT3") => 9,
            Some("MAT4") => 16,
            _ => return Err(out_of_range()),
        };
        let elem = comps * size(a.get("componentType").and_then(Value::as_u64)).ok_or_else(out_of_range)?;
        let count = a.get("count").and_then(Value::as_u64).ok_or_else(out_of_range)?;
        let offset = a.get("byteOffset").map_or(Some(0), Value::as_u64).ok_or_else(out_of_range)?;
        let bytes = count.checked_mul(elem).ok_or_else(out_of_range)?;
        match a.get("bufferView") {
            Some(v) => {
                let &(_, len, stride) = v.as_u64().and_then(|i| views.get(usize::try_from(i).ok()?)).ok_or_else(out_of_range)?;
                fits(offset, count, elem, stride, len).filter(|&ok| ok).ok_or_else(out_of_range)?;
            }
            None => allocated = allocated.saturating_add(bytes),
        }
        if let Some(s) = a.get("sparse") {
            let n = s.get("count").and_then(Value::as_u64).filter(|&n| n <= count).ok_or_else(out_of_range)?;
            let part = |key: &str, elem: Option<u64>| -> Option<()> {
                let p = s.get(key)?;
                // Sparse indices are unsigned: byte, short or int.
                let elem = elem.or_else(|| size(p.get("componentType")?.as_u64().filter(|c| matches!(c, 5121 | 5123 | 5125))))?;
                let &(_, len, _) = views.get(index(p, "bufferView")?)?;
                fits(p.get("byteOffset").map_or(Some(0), Value::as_u64)?, n, elem, 0, len)?.then_some(())
            };
            part("indices", None).and(part("values", Some(elem))).ok_or_else(out_of_range)?;
            if a.get("bufferView").is_some() {
                allocated = allocated.saturating_add(bytes);
            }
        }
    }
    if allocated > MAX_ALLOCATED_ACCESSOR_BYTES {
        return Err(format!("The model's mesh data would need more than {} MB of memory", MAX_ALLOCATED_ACCESSOR_BYTES / 1024 / 1024));
    }
    Ok(())
}

/// How often the nodes draw each mesh. The node graph must be the forest glTF asks for: every child exists, has one
/// parent and is not its own ancestor (the renderer would recurse without end).
fn mesh_uses(g: &Value) -> Result<Vec<u64>, String> {
    let bad = || format!("{DAMAGED} (its nodes do not form a tree)");
    let nodes = arr(g, "nodes");
    let mut uses = vec![0u64; arr(g, "meshes").len()];
    let mut has_parent = vec![false; nodes.len()];
    for n in nodes {
        for c in arr(n, "children") {
            let c = c.as_u64().and_then(|c| has_parent.get_mut(usize::try_from(c).ok()?)).ok_or_else(bad)?;
            if std::mem::replace(c, true) {
                return Err(bad());
            }
        }
        if n.get("mesh").is_some() {
            // Instances of the mesh (EXT_mesh_gpu_instancing): one per element of its attributes.
            let instanced = n.get("extensions").and_then(|e| e.get("EXT_mesh_gpu_instancing")?.get("attributes")?.as_object());
            let copies = instanced.map_or(1, |a| {
                let count = |v: &Value| arr(g, "accessors").get(usize::try_from(v.as_u64()?).ok()?)?.get("count")?.as_u64();
                a.values().filter_map(count).max().unwrap_or(1).max(1)
            });
            let u = index(n, "mesh").and_then(|m| uses.get_mut(m)).ok_or_else(|| format!("{DAMAGED} (a node has a mesh that does not exist)"))?;
            *u = u.saturating_add(copies);
        }
    }
    // With one parent each, whatever cannot be reached from a root is a loop.
    let mut todo: Vec<usize> = (0..nodes.len()).filter(|&i| !has_parent[i]).collect();
    let mut reached = 0;
    while let Some(i) = todo.pop() {
        reached += 1;
        todo.extend(arr(&nodes[i], "children").iter().filter_map(|c| c.as_u64().map(|c| c as usize)));
    }
    if reached < nodes.len() { Err(bad()) } else { Ok(uses) }
}

/// The vertex positions of every mesh and morph target are finite numbers (one NaN makes the whole figure vanish), and
/// there are at most `MAX_VERTICES`. The accessors have passed `check_accessors`.
fn check_positions(g: &Value, bin: &[u8], views: &[(usize, usize, u64)]) -> Result<(), String> {
    let sets = arr(g, "meshes").iter().flat_map(|m| arr(m, "primitives")).flat_map(|p| p.get("attributes").into_iter().chain(arr(p, "targets")));
    let used: std::collections::BTreeSet<usize> = sets.filter_map(|s| index(s, "POSITION")).collect();
    let mut vertices = 0u64;
    for a in used.into_iter().filter_map(|i| arr(g, "accessors").get(i)) {
        let count = index(a, "count").unwrap_or(0);
        let sparse = a.get("sparse");
        let stored = sparse.and_then(|s| Some((s.get("values")?, index(s, "count")?)));
        // Floats only: quantised positions are integers.
        let float = a.get("componentType").and_then(Value::as_u64) == Some(5126);
        for (p, n) in [(a, count)].into_iter().chain(stored) {
            let Some(&(off, len, stride)) = index(p, "bufferView").and_then(|v| views.get(v)) else { continue };
            vertices = vertices.saturating_add(n as u64);
            if vertices > MAX_VERTICES {
                return Err(format!("The model has more than {MAX_VERTICES} vertices"));
            }
            let stride = if std::ptr::eq(p, a) { (stride as usize).max(12) } else { 12 };
            let data = bin.get(off..off + len).and_then(|d| d.get(index(p, "byteOffset").unwrap_or(0)..)).unwrap_or_default();
            let finite = |v: &[u8]| v.as_chunks::<4>().0.iter().take(3).all(|c| f32::from_le_bytes(*c).is_finite());
            if float && n > 0 && !data.chunks(stride).take(n).all(finite) {
                return Err(format!("{DAMAGED} (a vertex position is not a number)"));
            }
        }
    }
    Ok(())
}

/// Width and height of an AVIF image from its header (ISO-BMFF): the `ftyp` brand must be `avif` or `avis`, the size
/// comes from the `ispe` properties in `meta/iprp/ipco` (the largest one: a grid or an alpha plane has its own).
pub(crate) fn avif_size(b: &[u8]) -> Result<(u32, u32), String> {
    let damaged = || "The AVIF image is damaged (no readable size)".to_string();
    let be32 = |s: &[u8], i: usize| s.get(i..i + 4).map(|v| u32::from_be_bytes([v[0], v[1], v[2], v[3]]));
    let top = bmff_boxes(b).ok_or_else(damaged)?;
    let brands = match top.first() {
        Some((t, p)) if t == b"ftyp" => p,
        _ => return Err("Only PNG, JPEG, WebP and AVIF images are supported".into()),
    };
    // Major brand, minor version, then compatible brands.
    let compatible = brands.get(8..).unwrap_or_default().as_chunks::<4>().0;
    if !brands.get(..4).into_iter().chain(compatible.iter().map(|c| &c[..])).any(|n| n == b"avif" || n == b"avis") {
        return Err("Only PNG, JPEG, WebP and AVIF images are supported".into());
    }
    // `meta` is a full box: 4 bytes of version and flags before its children.
    let ipco = bmff_child(b, b"meta")
        .and_then(|m| m.get(4..))
        .and_then(|m| bmff_child(m, b"iprp"))
        .and_then(|p| bmff_child(p, b"ipco"))
        .ok_or_else(damaged)?;
    let (mut w, mut h) = (0, 0);
    for (_, p) in bmff_boxes(ipco).ok_or_else(damaged)?.into_iter().filter(|(t, _)| *t == b"ispe") {
        // Full box again, then width and height (big-endian u32).
        let (pw, ph) = be32(p, 4).zip(be32(p, 8)).ok_or_else(damaged)?;
        (w, h) = (w.max(pw), h.max(ph));
    }
    if (w, h) == (0, 0) {
        return Err(damaged());
    }
    if w == 0 || h == 0 || w > crate::rig::MAX_SIDE || h > crate::rig::MAX_SIDE {
        return Err(format!("The image is {w} x {h} px; at most {} px per side is supported", crate::rig::MAX_SIDE));
    }
    Ok((w, h))
}

/// The payload of the first box of `kind` in an ISO-BMFF range.
fn bmff_child<'a>(b: &'a [u8], kind: &[u8]) -> Option<&'a [u8]> {
    bmff_boxes(b)?.into_iter().find(|(t, _)| *t == kind).map(|(_, p)| p)
}

/// The boxes of an ISO-BMFF range as (type, payload); None if a size does not fit (32-bit, 64-bit or 0 = to the end).
fn bmff_boxes(mut b: &[u8]) -> Option<Vec<(&[u8], &[u8])>> {
    let mut out = Vec::new();
    while !b.is_empty() {
        let size = u64::from(u32::from_be_bytes(b.get(..4)?.try_into().ok()?));
        let (head, size) = match size {
            0 => (8, b.len() as u64),
            1 => (16, u64::from_be_bytes(b.get(8..16)?.try_into().ok()?)),
            s => (8, s),
        };
        if size < head || size > b.len() as u64 {
            return None;
        }
        let (this, rest) = b.split_at(size as usize);
        out.push((this.get(4..8)?, &this[head as usize..]));
        b = rest;
    }
    Some(out)
}

/// Checks a model file (VRM or plain rigged glTF, told apart by the content) and reads its manifest. `original_name`
/// is only stored for display.
pub fn parse<'a>(b: &'a [u8], original_name: &str) -> Result<Parsed<'a>, String> {
    let (json, bin) = glb_chunks(b)?;
    let g: Value = serde_json::from_slice(json).map_err(|e| format!("{DAMAGED} (invalid JSON: {e})"))?;
    if !g.get("asset").and_then(|a| a.get("version")).and_then(Value::as_str).is_some_and(|v| v.starts_with("2.")) {
        return Err("Only glTF 2.0 models are supported".into());
    }
    for e in arr(&g, "extensionsRequired").iter().chain(arr(&g, "extensionsUsed")).filter_map(Value::as_str) {
        if let Some((_, what)) = UNSUPPORTED_EXTENSIONS.iter().find(|(id, _)| *id == e) {
            return Err(format!("The model uses {what} ({e}), which is not supported yet; export it without compression"));
        }
    }
    let ext = g.get("extensions");
    let (format, spec_version, meta, thumb_image) = if let Some(v) = ext.and_then(|e| e.get("VRMC_vrm")) {
        let m = v.get("meta").unwrap_or(&Value::Null);
        (Format::Vrm, "1.0".to_string(), meta_v1(m), index(m, "thumbnailImage"))
    } else if let Some(v) = ext.and_then(|e| e.get("VRM")) {
        let m = v.get("meta").unwrap_or(&Value::Null);
        let image = index(m, "texture").and_then(|t| arr(&g, "textures").get(t)).and_then(|t| index(t, "source"));
        (Format::Vrm, "0.x".to_string(), meta_v0(m), image)
    } else if let Some(p) = g["asset"].get("extras").and_then(|e| e.get(crate::pmx::MARKER)).filter(|p| p.is_object()) {
        let version = p.get("version").and_then(Value::as_str).filter(|v| ["2.0", "2.1"].contains(v)).unwrap_or("2.0");
        (Format::Pmx, version.to_string(), meta_pmx(p), None)
    } else if let Some(p) = g["asset"].get("extras").and_then(|e| e.get(crate::fbx::MARKER)).filter(|p| p.is_object()) {
        let version = p.get("version").and_then(Value::as_str).filter(|v| v.len() == 3 && v.starts_with("7.") && ("1"..="7").contains(&&v[2..])).unwrap_or("7.4");
        let meta = Meta { authors: field(p, "author").into_iter().collect(), generator: field(p, "generator"), ..meta_pmx(p) };
        (Format::Fbx, version.to_string(), meta, None)
    } else if let Some(p) = g["asset"].get("extras").and_then(|e| e.get(crate::blend::MARKER)).filter(|p| p.is_object()) {
        // Blender's major.minor version; the licence like any glTF model's (Blender writes custom properties as extras).
        let version = p.get("version").and_then(Value::as_str).filter(|v| (3..=7).contains(&v.len()) && v.split('.').all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())));
        (Format::Blend, version.unwrap_or("?").to_string(), meta_glb(&g), None)
    } else {
        // A plain glTF model has no thumbnail: the main window renders one after the import (rig::save_thumbnail).
        let version = g["asset"]["version"].as_str().unwrap_or("2.0").chars().take(16).collect();
        (Format::Glb, version, meta_glb(&g), None)
    };
    if format != Format::Vrm {
        // Only a skeleton can be animated: at least one skin whose joints are nodes, used by a mesh node.
        let nodes = arr(&g, "nodes");
        let skinned = arr(&g, "skins").iter().any(|s| {
            let joints = arr(s, "joints");
            !joints.is_empty() && joints.iter().all(|j| j.as_u64().is_some_and(|j| (j as usize) < nodes.len()))
        });
        if !skinned || !nodes.iter().any(|n| n.get("skin").is_some() && n.get("mesh").is_some()) {
            return Err("The model has no skeleton (skin); only rigged models can be used".into());
        }
    }
    // AVIF textures need the extension that declares them (EXT_texture_avif); the WebView decodes them itself.
    let avif = arr(&g, "extensionsUsed").iter().any(|e| e.as_str() == Some("EXT_texture_avif"));

    // Only the GLB's own binary chunk may hold data: no external files, no data URIs.
    let buffers = arr(&g, "buffers");
    if buffers.len() > 1 || buffers.iter().any(|x| x.get("uri").is_some()) {
        return Err("The model refers to external or inline data files; only self-contained .vrm and .glb files are supported".into());
    }
    let buf_len = match buffers.first() {
        Some(x) => x.get("byteLength").and_then(Value::as_u64).filter(|&l| l <= bin.len() as u64).ok_or(DAMAGED)?,
        None => 0,
    };
    let views = arr(&g, "bufferViews")
        .iter()
        .map(|v| {
            let off = v.get("byteOffset").map_or(Some(0), Value::as_u64)?;
            let len = v.get("byteLength")?.as_u64()?;
            let stride = v.get("byteStride").map_or(Some(0), Value::as_u64)?;
            (index(v, "buffer") == Some(0) && off.checked_add(len)? <= buf_len).then_some((off as usize, len as usize, stride))
        })
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| format!("{DAMAGED} (a buffer view is out of range)"))?;
    if views.iter().fold(0u64, |n, v| n.saturating_add(v.1 as u64)) > MAX_VIEW_BYTES {
        return Err(format!("{DAMAGED} (its buffer views overlap)"));
    }

    let images = arr(&g, "images");
    cap("images", images.len(), MAX_IMAGES)?;
    let (mut image_bytes, mut gpu_bytes) = (0u64, 0u64);
    let mut image_views = Vec::with_capacity(images.len());
    for img in images {
        if img.get("uri").is_some() {
            return Err("The model refers to external or inline image files; only self-contained .vrm and .glb files are supported".into());
        }
        let &(off, len, _) = index(img, "bufferView").and_then(|i| views.get(i)).ok_or_else(|| format!("{DAMAGED} (an image has no data)"))?;
        if len as u64 > MAX_EMBEDDED_IMAGE_BYTES {
            return Err(format!("An image in the model is larger than {} MB", MAX_EMBEDDED_IMAGE_BYTES / 1024 / 1024));
        }
        // The size from the image header, so a small file that decodes to a huge texture is caught before the GPU sees it.
        let data = &bin[off..off + len];
        let (w, h) = match crate::rig::sniff_image(data) {
            Ok((_, w, h)) => Ok((w, h)),
            Err(_) if avif && data.get(4..8) == Some(b"ftyp") => avif_size(data),
            Err(e) => Err(e),
        }
        .map_err(|e| format!("An image in the model cannot be used: {e}"))?;
        gpu_bytes += u64::from(w) * u64::from(h) * 16 / 3;
        if gpu_bytes > MAX_TEXTURE_GPU_BYTES {
            return Err(format!(
                "The model's textures would need more than {} MB of graphics memory; use smaller textures (2048 x 2048 is plenty for an avatar)",
                MAX_TEXTURE_GPU_BYTES / 1024 / 1024
            ));
        }
        image_bytes += len as u64;
        image_views.push((off, len));
    }
    cap("nodes", arr(&g, "nodes").len(), MAX_NODES)?;
    cap("meshes", arr(&g, "meshes").len(), MAX_MESHES)?;
    check_accessors(&g, &views)?;
    let uses = mesh_uses(&g)?;

    let accessor_count = |i: Option<usize>| i.and_then(|i| arr(&g, "accessors").get(i)).and_then(|a| a.get("count")?.as_u64());
    let (mut triangles, mut morph_bytes) = (0u64, 0u64);
    for (p, uses) in arr(&g, "meshes").iter().zip(&uses).flat_map(|(m, uses)| arr(m, "primitives").iter().map(move |p| (p, uses))) {
        let source = if p.get("indices").is_some() { index(p, "indices") } else { p.get("attributes").and_then(|a| index(a, "POSITION")) };
        let n = accessor_count(source).ok_or_else(|| format!("{DAMAGED} (a mesh has no vertex data)"))?;
        let drawn = match p.get("mode").map_or(Some(4), Value::as_u64) {
            Some(4) => n / 3,
            Some(5 | 6) => n.saturating_sub(2),
            _ => 0,
        };
        triangles = triangles.saturating_add(drawn.saturating_mul((*uses).max(1)));
        let targets = arr(p, "targets");
        let kinds = ["POSITION", "NORMAL", "COLOR_0"].iter().filter(|k| targets.iter().any(|t| t.get(k).is_some())).count();
        let vertices = accessor_count(p.get("attributes").and_then(|a| index(a, "POSITION"))).map_or(n, |v| v.min(n));
        morph_bytes = morph_bytes.saturating_add(vertices.saturating_mul((targets.len() * kinds * 16) as u64));
    }
    let joints = arr(&g, "skins").iter().map(|s| arr(s, "joints").len()).max().unwrap_or(0);
    let springs_v1 = ext.and_then(|e| e.get("VRMC_springBone")).map_or(0, |s| arr(s, "springs").len());
    let springs_v0 = ext.and_then(|e| e.get("VRM")?.get("secondaryAnimation")).map_or(0, |s| arr(s, "boneGroups").iter().map(|b| arr(b, "bones").len()).sum());
    let stats = Stats {
        nodes: arr(&g, "nodes").len(),
        meshes: arr(&g, "meshes").len(),
        materials: arr(&g, "materials").len(),
        textures: arr(&g, "textures").len(),
        images: images.len(),
        image_bytes,
        triangles,
        joints,
        spring_chains: Some(springs_v1 + springs_v0),
    };
    cap("materials", stats.materials, MAX_MATERIALS)?;
    cap("textures", stats.textures, MAX_TEXTURES)?;
    cap("joints in one skin", stats.joints, MAX_JOINTS)?;
    if triangles > MAX_TRIANGLES {
        return Err(format!("The model has about {triangles} triangles; at most {MAX_TRIANGLES} are supported"));
    }
    if morph_bytes > MAX_MORPH_BYTES {
        return Err(format!("The model's expressions (morph targets) would need more than {} MB of graphics memory", MAX_MORPH_BYTES / 1024 / 1024));
    }
    check_positions(&g, bin, &views)?;

    // The thumbnail is optional: a missing, unreadable or oversized one is simply not used.
    let thumbnail = thumb_image
        .and_then(|i| image_views.get(i))
        .and_then(|&(off, len)| bin.get(off..off + len))
        .filter(|s| s.len() as u64 <= crate::rig::MAX_IMAGE_BYTES && crate::rig::sniff_image(s).is_ok());
    // What the app's own converters noted in the model.
    let marker = match format {
        Format::Pmx => Some(crate::pmx::MARKER),
        Format::Fbx => Some(crate::fbx::MARKER),
        Format::Blend => Some(crate::blend::MARKER),
        _ => None,
    };
    let noted = |key: &str| -> Vec<String> {
        let names = marker.map(|m| list(&g["asset"]["extras"][m], key)).unwrap_or_default();
        names.into_iter().map(|t| t.chars().filter(|c| !c.is_control()).collect()).collect()
    };
    let manifest = Manifest {
        version: MANIFEST_VERSION,
        format,
        file: format.file().into(),
        original_name: clean_original_name(original_name),
        bytes: b.len() as u64,
        spec_version,
        stats,
        thumbnail: thumbnail.is_some(),
        meta,
        missing_textures: noted("missingTextures"),
        untranslated_materials: noted("untranslatedMaterials"),
        conversion_notices: noted("notices"),
    };
    Ok(Parsed { manifest, thumbnail })
}

/// A trimmed, non-empty string, cut to `MAX_TEXT_CHARS`.
fn text(v: &Value) -> Option<String> {
    let s = v.as_str()?.trim();
    (!s.is_empty()).then(|| s.chars().take(MAX_TEXT_CHARS).collect())
}

/// The file name only (no folders), without control characters, trimmed and cut to `MAX_ORIGINAL_NAME_CHARS`.
fn clean_original_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let s: String = base.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(MAX_ORIGINAL_NAME_CHARS).collect();
    if s.is_empty() { "model".into() } else { s }
}

fn field(m: &Value, key: &str) -> Option<String> {
    m.get(key).and_then(text)
}

fn list(m: &Value, key: &str) -> Vec<String> {
    arr(m, key).iter().filter_map(text).take(MAX_LIST).collect()
}

/// The value if it is one of `known`, else `unknown`.
fn pick(m: &Value, key: &str, known: &[&str]) -> String {
    m.get(key).and_then(Value::as_str).filter(|v| known.contains(v)).unwrap_or("unknown").to_string()
}

fn allow(m: &Value, key: &str) -> Allow {
    match m.get(key).and_then(Value::as_bool) {
        Some(true) => Allow::Yes,
        Some(false) => Allow::No,
        None => Allow::Unknown,
    }
}

/// VRM 1.0 `VRMC_vrm.meta`.
fn meta_v1(m: &Value) -> Meta {
    Meta {
        name: field(m, "name"),
        version: field(m, "version"),
        authors: list(m, "authors"),
        copyright_information: field(m, "copyrightInformation"),
        contact_information: field(m, "contactInformation"),
        references: list(m, "references"),
        license_url: field(m, "licenseUrl"),
        other_license_url: field(m, "otherLicenseUrl"),
        license_name: None,
        other_permission_url: None,
        generator: None,
        comment: None,
        avatar_permission: pick(m, "avatarPermission", &["onlyAuthor", "onlySeparatelyLicensedPerson", "everyone"]),
        commercial_usage: pick(m, "commercialUsage", &["personalNonProfit", "personalProfit", "corporation"]),
        credit_notation: pick(m, "creditNotation", &["required", "unnecessary"]),
        modification: pick(m, "modification", &["prohibited", "allowModification", "allowModificationRedistribution"]),
        allow_redistribution: allow(m, "allowRedistribution"),
        allow_excessively_violent_usage: allow(m, "allowExcessivelyViolentUsage"),
        allow_excessively_sexual_usage: allow(m, "allowExcessivelySexualUsage"),
        allow_antisocial_or_hate_usage: allow(m, "allowAntisocialOrHateUsage"),
        allow_political_or_religious_usage: allow(m, "allowPoliticalOrReligiousUsage"),
    }
}

/// VRM 0.x `VRM.meta`, mapped to the 1.0 terms. The licence name decides redistribution, modification and credit
/// where it is a Creative Commons licence (CC0: no credit; ND: no modification); `Other` leaves them unknown.
fn meta_v0(m: &Value) -> Meta {
    let s = |key: &str| m.get(key).and_then(Value::as_str);
    let yes_no = |key: &str| match s(key) {
        Some("Allow") => Allow::Yes,
        Some("Disallow") => Allow::No,
        _ => Allow::Unknown,
    };
    let licence = s("licenseName");
    let cc = licence.is_some_and(|l| l.starts_with("CC"));
    let unknown = || "unknown".to_string();
    Meta {
        name: field(m, "title"),
        version: field(m, "version"),
        authors: field(m, "author").into_iter().collect(),
        copyright_information: None,
        contact_information: field(m, "contactInformation"),
        references: field(m, "reference").into_iter().collect(),
        license_url: None,
        other_license_url: field(m, "otherLicenseUrl"),
        license_name: field(m, "licenseName"),
        other_permission_url: field(m, "otherPermissionUrl"),
        generator: None,
        comment: None,
        avatar_permission: match s("allowedUserName") {
            Some("OnlyAuthor") => "onlyAuthor".into(),
            Some("ExplicitlyLicensedPerson") => "onlySeparatelyLicensedPerson".into(),
            Some("Everyone") => "everyone".into(),
            _ => unknown(),
        },
        commercial_usage: match s("commercialUssageName") {
            Some("Allow") => "corporation".into(),
            Some("Disallow") => "personalNonProfit".into(),
            _ => unknown(),
        },
        credit_notation: match licence {
            Some("CC0") => "unnecessary".into(),
            Some(_) if cc => "required".into(),
            _ => unknown(),
        },
        modification: match licence {
            Some(l) if cc && l.contains("ND") => "prohibited".into(),
            Some(_) if cc => "allowModificationRedistribution".into(),
            _ => unknown(),
        },
        allow_redistribution: match licence {
            Some("Redistribution_Prohibited") => Allow::No,
            Some(_) if cc => Allow::Yes,
            _ => Allow::Unknown,
        },
        allow_excessively_violent_usage: yes_no("violentUssageName"),
        allow_excessively_sexual_usage: yes_no("sexualUssageName"),
        allow_antisocial_or_hate_usage: Allow::Unknown,
        allow_political_or_religious_usage: Allow::Unknown,
    }
}

/// A plain glTF model's name, author and licence from the usual places: `asset.copyright` and `asset.generator`, and
/// `title`, `author`, `license`, `licenseUrl` and `source` in `asset.extras` (as Sketchfab writes them), the scene's
/// `extras` (Blender custom properties) or the top-level `extras`, in that order. Permissions come only from an
/// unambiguous Creative Commons licence id (`cc_licence`); everything else stays unknown.
fn meta_glb(g: &Value) -> Meta {
    let asset = g.get("asset").unwrap_or(&Value::Null);
    let scene = arr(g, "scenes").get(index(g, "scene").unwrap_or(0));
    let extras: Vec<&Value> = [asset.get("extras"), scene.and_then(|s| s.get("extras")), g.get("extras")].into_iter().flatten().collect();
    let find = |keys: &[&str]| extras.iter().find_map(|e| keys.iter().find_map(|k| field(e, k)));
    // Exporters name every scene the same; such a name says nothing about the model.
    let scene_name = scene.and_then(|s| field(s, "name")).filter(|n| !["Scene", "Root Scene", "AuxScene"].contains(&n.as_str()));
    let licence = find(&["license", "licence"]);
    let unknown = || "unknown".to_string();
    let mut m = Meta {
        name: find(&["title"]).or(scene_name),
        version: None,
        authors: find(&["author", "artist", "creator"]).into_iter().collect(),
        copyright_information: field(asset, "copyright"),
        contact_information: None,
        references: find(&["source"]).into_iter().collect(),
        license_url: find(&["licenseUrl", "licenceUrl", "license_url"]),
        other_license_url: None,
        license_name: licence.clone(),
        other_permission_url: None,
        generator: field(asset, "generator"),
        comment: None,
        avatar_permission: unknown(),
        commercial_usage: unknown(),
        credit_notation: unknown(),
        modification: unknown(),
        allow_redistribution: Allow::Unknown,
        allow_excessively_violent_usage: Allow::Unknown,
        allow_excessively_sexual_usage: Allow::Unknown,
        allow_antisocial_or_hate_usage: Allow::Unknown,
        allow_political_or_religious_usage: Allow::Unknown,
    };
    match licence.as_deref().and_then(cc_licence) {
        Some(Cc { zero: true, .. }) => {
            (m.allow_redistribution, m.credit_notation, m.modification) = (Allow::Yes, "unnecessary".into(), "allowModificationRedistribution".into());
            m.commercial_usage = "corporation".into();
        }
        Some(Cc { nc: false, nd: false, .. }) => {
            (m.allow_redistribution, m.credit_notation, m.modification) = (Allow::Yes, "required".into(), "allowModificationRedistribution".into());
            m.commercial_usage = "corporation".into();
        }
        Some(Cc { nc, nd, .. }) => {
            // Non-commercial or no-derivatives: sharing the file in a package is treated as not allowed.
            (m.allow_redistribution, m.credit_notation) = (Allow::No, "required".into());
            if nd {
                m.modification = "prohibited".into();
            }
            m.commercial_usage = if nc { "personalNonProfit".into() } else { "corporation".into() };
        }
        None => {}
    }
    m
}

/// An MMD model's names and comments from the converter's marker (pmx.rs), also used for an FBX model's title and
/// comment (fbx.rs). Both state their terms of use at most as free text, so every permission stays unknown and
/// exporting always asks.
fn meta_pmx(p: &Value) -> Meta {
    // One line without control characters; the comment keeps its line breaks and tabs.
    let line = |k: &str| field(p, k).map(|s| s.chars().filter(|c| !c.is_control()).collect::<String>()).filter(|s| !s.trim().is_empty());
    let block = |k: &str| {
        let s = p.get(k).and_then(Value::as_str).unwrap_or_default().replace("\r\n", "\n").replace('\r', "\n");
        let s: String = s.chars().filter(|&c| !c.is_control() || c == '\n' || c == '\t').collect();
        Some(s.trim().to_string()).filter(|s| !s.is_empty())
    };
    let comment = match (block("comment"), block("commentEn")) {
        (Some(a), Some(b)) if a != b => Some(format!("{a}\n\n{b}")),
        (a, b) => a.or(b),
    };
    let unknown = || "unknown".to_string();
    Meta {
        name: line("name").or_else(|| line("nameEn")),
        version: None,
        authors: Vec::new(),
        copyright_information: None,
        contact_information: None,
        references: Vec::new(),
        license_url: None,
        other_license_url: None,
        license_name: None,
        other_permission_url: None,
        generator: None,
        comment: comment.map(|c| c.chars().take(MAX_COMMENT_CHARS).collect()),
        avatar_permission: unknown(),
        commercial_usage: unknown(),
        credit_notation: unknown(),
        modification: unknown(),
        allow_redistribution: Allow::Unknown,
        allow_excessively_violent_usage: Allow::Unknown,
        allow_excessively_sexual_usage: Allow::Unknown,
        allow_antisocial_or_hate_usage: Allow::Unknown,
        allow_political_or_religious_usage: Allow::Unknown,
    }
}

/// A Creative Commons licence recognised from an SPDX-like id at the start of the text (`CC0`, `CC0-1.0`, `CC-BY-4.0`,
/// `CC-BY-NC-SA-4.0`, optionally followed by a link): CC0, or CC BY with its NC/ND flags. Anything else is None.
struct Cc {
    zero: bool,
    nc: bool,
    nd: bool,
}

fn cc_licence(s: &str) -> Option<Cc> {
    let id = s.split(|c: char| c.is_whitespace() || c == '(').next()?.to_ascii_uppercase();
    if id == "CC0" || id == "CC0-1.0" {
        return Some(Cc { zero: true, nc: false, nd: false });
    }
    let rest = id.strip_prefix("CC-BY")?;
    if !(rest.is_empty() || rest.starts_with('-')) {
        return None;
    }
    let mut cc = Cc { zero: false, nc: false, nd: false };
    for part in rest.split('-').skip(1) {
        match part {
            "NC" => cc.nc = true,
            "ND" => cc.nd = true,
            "SA" => {}
            v if v.split('.').all(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit())) => {}
            _ => return None,
        }
    }
    Some(cc)
}

/// A binary glTF file from its JSON (padded with spaces) and its BIN chunk (padded with zeros; none if empty).
pub fn write_glb(gltf: &Value, bin: &[u8]) -> Vec<u8> {
    let mut j = serde_json::to_vec(gltf).unwrap_or_default();
    while !j.len().is_multiple_of(4) {
        j.push(b' ');
    }
    let pad = (4 - bin.len() % 4) % 4;
    let total = 12 + 8 + j.len() + if bin.is_empty() { 0 } else { 8 + bin.len() + pad };
    // A length over 4 GiB cannot be written; the file then fails its own length check when it is read.
    let u32_of = |n: usize| u32::try_from(n).unwrap_or(u32::MAX).to_le_bytes();
    let mut b = Vec::with_capacity(total);
    b.extend(b"glTF");
    b.extend(2u32.to_le_bytes());
    b.extend(u32_of(total));
    b.extend(u32_of(j.len()));
    b.extend(b"JSON");
    b.extend(j);
    if !bin.is_empty() {
        b.extend(u32_of(bin.len() + pad));
        b.extend(b"BIN\0");
        b.extend(bin);
        b.extend(std::iter::repeat_n(0, pad));
    }
    b
}

/// The manifest of a 3D character folder.
pub fn read_manifest(dir: &Path) -> Result<Manifest, String> {
    let f = dir.join(MANIFEST_FILE);
    let len = std::fs::metadata(&f).map_err(|_| "The 3D model data of this character is missing")?.len();
    if len > MAX_MANIFEST_BYTES {
        return Err(format!("{MANIFEST_FILE} is too large"));
    }
    let m: Manifest = serde_json::from_slice(&std::fs::read(&f).map_err(|e| format!("Cannot read {MANIFEST_FILE}: {e}"))?)
        .map_err(|e| format!("{MANIFEST_FILE} is invalid: {e}"))?;
    if m.version != MANIFEST_VERSION || m.file != m.format.file() {
        return Err(format!("Unsupported {MANIFEST_FILE} (version {})", m.version));
    }
    Ok(m)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    /// A minimal GLB: `gltf` as the JSON chunk (padded with spaces) and `bin` as the BIN chunk.
    pub fn glb(gltf: &Value, bin: &[u8]) -> Vec<u8> {
        write_glb(gltf, bin)
    }

    pub fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b.extend([8, 6, 0, 0, 0]);
        b
    }

    /// A VRM 1.0 model with one triangle and a 64 x 32 PNG thumbnail; `meta` is merged into the meta object.
    pub fn vrm1(meta: Value) -> Vec<u8> {
        let thumb = png(64, 32);
        let mut m = json!({ "name": "Tiny", "version": "1", "authors": ["Ann"], "licenseUrl": "https://vrm.dev/licenses/1.0/",
            "avatarPermission": "everyone", "commercialUsage": "personalNonProfit", "creditNotation": "required",
            "modification": "prohibited", "allowRedistribution": true, "allowExcessivelyViolentUsage": false, "thumbnailImage": 0 });
        m.as_object_mut().unwrap().extend(meta.as_object().unwrap().clone());
        let gltf = json!({
            "asset": { "version": "2.0" },
            "extensionsUsed": ["VRMC_vrm"],
            "extensions": { "VRMC_vrm": { "specVersion": "1.0", "meta": m } },
            "buffers": [{ "byteLength": 64 + thumb.len() }],
            "bufferViews": [{ "buffer": 0, "byteOffset": 0, "byteLength": 6 }, { "buffer": 0, "byteOffset": 64, "byteLength": thumb.len() }],
            "accessors": [{ "bufferView": 0, "componentType": 5123, "count": 3, "type": "SCALAR" }, { "count": 3, "componentType": 5126, "type": "VEC3" }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 1 }, "indices": 0 }] }],
            "nodes": [{ "mesh": 0 }, {}],
            "skins": [{ "joints": [1] }],
            "images": [{ "bufferView": 1, "mimeType": "image/png" }],
            "textures": [{ "source": 0 }],
            "materials": [{}],
        });
        let mut bin = vec![0u8; 64];
        bin.extend(&thumb);
        glb(&gltf, &bin)
    }

    /// A plain rigged glTF model with Mixamo names: a skinned mesh (one triangle, one morph target `jawOpen`) and a
    /// three-joint skeleton; `asset` is merged into the asset object.
    pub fn rigged_glb(asset: Value) -> Vec<u8> {
        let mut a = json!({ "version": "2.0", "generator": "Tiny exporter" });
        a.as_object_mut().unwrap().extend(asset.as_object().unwrap().clone());
        let gltf = json!({
            "asset": a,
            "scene": 0,
            "scenes": [{ "name": "Scene", "nodes": [0, 1] }],
            "buffers": [{ "byteLength": 8 }],
            "bufferViews": [{ "buffer": 0, "byteLength": 6 }],
            "accessors": [
                { "bufferView": 0, "componentType": 5123, "count": 3, "type": "SCALAR" },
                { "componentType": 5126, "count": 3, "type": "VEC3" },
                { "componentType": 5121, "count": 3, "type": "VEC4" },
                { "componentType": 5126, "count": 3, "type": "VEC4" },
            ],
            "meshes": [{
                "primitives": [{ "attributes": { "POSITION": 1, "JOINTS_0": 2, "WEIGHTS_0": 3 }, "indices": 0, "targets": [{ "POSITION": 1 }] }],
                "extras": { "targetNames": ["jawOpen"] },
            }],
            "nodes": [
                { "name": "Body", "mesh": 0, "skin": 0 },
                { "name": "mixamorig:Hips", "children": [2] },
                { "name": "mixamorig:Spine", "children": [3] },
                { "name": "mixamorig:Head" },
            ],
            "skins": [{ "joints": [1, 2, 3] }],
        });
        glb(&gltf, &[0; 8])
    }

    /// A minimal AVIF header (no image data): `ftyp` with `brand`, then `meta` > `iprp` > `ipco` > one `ispe` per size.
    pub fn avif(brand: &[u8; 4], sizes: &[(u32, u32)]) -> Vec<u8> {
        let bx = |kind: &[u8], body: &[u8]| {
            let mut b = u32::try_from(8 + body.len()).unwrap().to_be_bytes().to_vec();
            b.extend(kind);
            b.extend(body);
            b
        };
        let mut ipco = Vec::new();
        for &(w, h) in sizes {
            ipco.extend(bx(b"ispe", &[&[0u8; 4][..], &w.to_be_bytes(), &h.to_be_bytes()].concat()));
        }
        let meta = [&[0u8; 4][..], &bx(b"hdlr", &[0; 24]), &bx(b"iprp", &bx(b"ipco", &ipco))].concat();
        [bx(b"ftyp", &[&brand[..], &[0; 4], b"mif1", b"miaf"].concat()), bx(b"meta", &meta), bx(b"mdat", &[0; 16])].concat()
    }

    /// Edits the JSON chunk of a GLB and rebuilds it.
    fn edit(b: &[u8], f: impl FnOnce(&mut Value)) -> Vec<u8> {
        let (json, bin) = glb_chunks(b).unwrap();
        let mut g: Value = serde_json::from_slice(json).unwrap();
        f(&mut g);
        glb(&g, bin)
    }

    fn refused(b: &[u8]) -> String {
        parse(b, "x.glb").map(drop).unwrap_err()
    }

    #[test]
    fn triangles_count_as_often_as_they_are_drawn() {
        let many = |copies: usize, instances: u64| {
            edit(&rigged_glb(json!({})), |g| {
                g["accessors"][0] = json!({ "componentType": 5125, "count": 300_000, "type": "SCALAR" });
                g["accessors"].as_array_mut().unwrap().push(json!({ "componentType": 5126, "count": instances, "type": "VEC3" }));
                for _ in 1..copies {
                    g["nodes"].as_array_mut().unwrap().push(json!({ "mesh": 0, "skin": 0 }));
                }
                if instances > 1 {
                    g["nodes"][0]["extensions"] = json!({ "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 4 } } });
                }
            })
        };
        assert_eq!(parse(&many(10, 1), "x.glb").unwrap().manifest.stats.triangles, 1_000_000);
        assert!(refused(&many(11, 1)).contains("triangles"));
        assert!(refused(&many(1, 11)).contains("triangles"));
    }

    #[test]
    fn nodes_must_form_a_tree() {
        let with = |f: fn(&mut Value)| edit(&rigged_glb(json!({})), f);
        for b in [
            with(|g| g["nodes"][3]["children"] = json!([1])),
            with(|g| g["nodes"][3]["children"] = json!([3])),
            with(|g| g["nodes"][1]["children"] = json!([2, 3])),
            with(|g| g["nodes"][1]["children"] = json!([2, 99])),
        ] {
            assert!(refused(&b).contains("tree"));
        }
        assert!(refused(&with(|g| g["nodes"][0]["mesh"] = json!(7))).contains("does not exist"));
    }

    #[test]
    fn morph_memory_and_overlapping_views_are_capped() {
        // 100,000 vertices: 1 GiB is 671 position targets.
        let targets = |n: usize| {
            edit(&rigged_glb(json!({})), |g| {
                g["accessors"][0] = json!({ "componentType": 5125, "count": 300_000, "type": "SCALAR" });
                g["accessors"][1]["count"] = json!(100_000);
                g["meshes"][0]["primitives"][0]["targets"] = json!(vec![json!({ "POSITION": 1 }); n]);
            })
        };
        assert!(parse(&targets(671), "x.glb").is_ok());
        assert!(refused(&targets(672)).contains("morph targets"));
        let views = |n: usize| {
            let (len, b) = (4_000_000, rigged_glb(json!({})));
            let mut g: Value = serde_json::from_slice(glb_chunks(&b).unwrap().0).unwrap();
            g["buffers"] = json!([{ "byteLength": len }]);
            g["bufferViews"] = json!(vec![json!({ "buffer": 0, "byteLength": len }); n]);
            glb(&g, &vec![0; len])
        };
        assert!(parse(&views(104), "x.glb").is_ok());
        assert!(refused(&views(105)).contains("overlap"));
    }

    #[test]
    fn positions_must_be_finite() {
        // Interleaved positions (stride 16) at offset 8, then sparse values of a morph target.
        let model = |at: usize, v: f32| {
            let b = edit(&rigged_glb(json!({})), |g| {
                g["buffers"] = json!([{ "byteLength": 80 }]);
                g["bufferViews"] = json!([{ "buffer": 0, "byteLength": 6 }, { "buffer": 0, "byteOffset": 8, "byteLength": 48, "byteStride": 16 }, { "buffer": 0, "byteOffset": 56, "byteLength": 24 }]);
                g["accessors"][1] = json!({ "bufferView": 1, "byteOffset": 4, "componentType": 5126, "count": 3, "type": "VEC3" });
                g["accessors"].as_array_mut().unwrap().push(json!({ "componentType": 5126, "count": 3, "type": "VEC3",
                    "sparse": { "count": 1, "indices": { "bufferView": 0, "componentType": 5121 }, "values": { "bufferView": 2, "byteOffset": 12 } } }));
                g["meshes"][0]["primitives"][0]["targets"] = json!([{ "POSITION": 4 }]);
            });
            let mut bin = vec![0u8; 80];
            bin[at..at + 4].copy_from_slice(&v.to_le_bytes());
            let g: Value = serde_json::from_slice(glb_chunks(&b).unwrap().0).unwrap();
            glb(&g, &bin)
        };
        for at in [12, 20, 44, 52, 68, 76] {
            assert!(parse(&model(at, 1.0), "x.glb").is_ok());
            assert!(refused(&model(at, f32::NAN)).contains("not a number"), "{at}");
            assert!(refused(&model(at, f32::INFINITY)).contains("not a number"), "{at}");
        }
        // Between the positions, before them and before the sparse values: other data.
        for at in [8, 24, 40, 56] {
            assert!(parse(&model(at, f32::NAN), "x.glb").is_ok(), "{at}");
        }
    }

    #[test]
    fn reads_a_vrm_1_model() {
        let b = vrm1(json!({}));
        let p = parse(&b, "Tiny.vrm").unwrap();
        let m = &p.manifest;
        assert_eq!((m.format, m.spec_version.as_str(), m.original_name.as_str(), m.bytes), (Format::Vrm, "1.0", "Tiny.vrm", b.len() as u64));
        assert_eq!(m.stats, Stats { nodes: 2, meshes: 1, materials: 1, textures: 1, images: 1, image_bytes: png(64, 32).len() as u64, triangles: 1, joints: 1, spring_chains: Some(0) });
        assert_eq!(p.thumbnail, Some(&png(64, 32)[..]));
        assert!(m.thumbnail);
        assert_eq!((m.meta.name.as_deref(), m.meta.authors.as_slice()), (Some("Tiny"), &["Ann".to_string()][..]));
        assert_eq!((m.meta.allow_redistribution, m.meta.allow_excessively_violent_usage, m.meta.allow_excessively_sexual_usage), (Allow::Yes, Allow::No, Allow::Unknown));
        assert_eq!((m.meta.avatar_permission.as_str(), m.meta.modification.as_str()), ("everyone", "prohibited"));
        // Unknown enum values become `unknown`; overlong texts are cut; a bad thumbnail index means no thumbnail.
        let b = vrm1(json!({ "commercialUsage": "anything", "name": "x".repeat(5000), "thumbnailImage": 9 }));
        let p = parse(&b, "a.vrm").unwrap();
        assert_eq!(p.manifest.meta.commercial_usage, "unknown");
        assert_eq!(p.manifest.meta.name.unwrap().len(), MAX_TEXT_CHARS);
        assert!(p.thumbnail.is_none() && !p.manifest.thumbnail);
        // The manifest round-trips through JSON in camelCase.
        let s = serde_json::to_string(&parse(&vrm1(json!({})), "a.vrm").unwrap().manifest).unwrap();
        assert!(s.contains("\"allowRedistribution\":\"yes\"") && s.contains("\"specVersion\":\"1.0\"") && s.contains("\"format\":\"vrm\""));
        assert_eq!(serde_json::from_str::<Manifest>(&s).unwrap(), parse(&vrm1(json!({})), "a.vrm").unwrap().manifest);
        // A manifest written before spring chains were counted reads as unknown, not as a stiff model.
        let old = s.replace(r#","springChains":0"#, "");
        assert_ne!(old, s);
        assert_eq!(serde_json::from_str::<Manifest>(&old).unwrap().stats.spring_chains, None);
    }

    #[test]
    fn counts_spring_chains() {
        let springs = |b: &[u8]| parse(b, "a.vrm").unwrap().manifest.stats.spring_chains;
        let v1 = edit(&vrm1(json!({})), |g| g["extensions"]["VRMC_springBone"] = json!({ "springs": [{ "joints": [] }, { "joints": [] }] }));
        assert_eq!(springs(&v1), Some(2));
        let v0 = edit(&vrm1(json!({})), |g| {
            g["extensions"] = json!({ "VRM": { "meta": {}, "secondaryAnimation": { "boneGroups": [{ "bones": [1, 2, 3] }, { "bones": [] }, {}] } } });
        });
        assert_eq!(springs(&v0), Some(3));
    }

    #[test]
    fn maps_vrm_0_meta() {
        let v0 = |meta: Value| {
            edit(&vrm1(json!({})), |g| {
                g["extensions"] = json!({ "VRM": { "meta": meta } });
            })
        };
        let b = v0(json!({ "title": "Old", "author": "Bob", "reference": "orig", "allowedUserName": "ExplicitlyLicensedPerson",
            "violentUssageName": "Disallow", "sexualUssageName": "Allow", "commercialUssageName": "Allow", "licenseName": "CC_BY_ND", "texture": 0 }));
        let p = parse(&b, "old.vrm").unwrap();
        let m = &p.manifest.meta;
        assert_eq!(p.manifest.spec_version, "0.x");
        assert_eq!((m.name.as_deref(), m.authors.clone(), m.references.clone()), (Some("Old"), vec!["Bob".to_string()], vec!["orig".to_string()]));
        assert_eq!((m.avatar_permission.as_str(), m.commercial_usage.as_str()), ("onlySeparatelyLicensedPerson", "corporation"));
        assert_eq!((m.allow_excessively_violent_usage, m.allow_excessively_sexual_usage, m.allow_antisocial_or_hate_usage), (Allow::No, Allow::Yes, Allow::Unknown));
        assert_eq!((m.allow_redistribution, m.modification.as_str(), m.credit_notation.as_str()), (Allow::Yes, "prohibited", "required"));
        assert!(p.thumbnail.is_some(), "texture 0 -> image 0");
        let m = parse(&v0(json!({ "licenseName": "CC0" })), "a.vrm").unwrap().manifest.meta;
        assert_eq!((m.allow_redistribution, m.credit_notation.as_str(), m.modification.as_str()), (Allow::Yes, "unnecessary", "allowModificationRedistribution"));
        let m = parse(&v0(json!({ "licenseName": "Redistribution_Prohibited" })), "a.vrm").unwrap().manifest.meta;
        assert_eq!(m.allow_redistribution, Allow::No);
        let m = parse(&v0(json!({ "licenseName": "Other", "otherLicenseUrl": "https://example.com/l" })), "a.vrm").unwrap().manifest.meta;
        assert_eq!((m.allow_redistribution, m.avatar_permission.as_str(), m.other_license_url.as_deref()), (Allow::Unknown, "unknown", Some("https://example.com/l")));
        // No meta at all: everything unknown.
        let m = parse(&v0(Value::Null), "a.vrm").unwrap().manifest.meta;
        assert_eq!((m.allow_redistribution, m.name, m.commercial_usage.as_str()), (Allow::Unknown, None, "unknown"));
    }

    #[test]
    fn rejects_what_is_not_a_plain_vrm() {
        let base = vrm1(json!({}));
        let err = |b: Vec<u8>| parse(&b, "x.vrm").err().unwrap_or_default();
        // Without the VRM extension it is a plain glTF model, which needs a skinned mesh (this one has none).
        assert!(err(edit(&base, |g| g["extensions"] = json!({}))).contains("no skeleton"));
        for (e, what) in [("KHR_draco_mesh_compression", "Draco"), ("EXT_meshopt_compression", "Meshopt"), ("KHR_texture_basisu", "KTX2")] {
            assert!(err(edit(&base, |g| g["extensionsRequired"] = json!([e]))).contains(what), "{e}");
        }
        // WebP textures need no decoder of ours: allowed.
        assert!(parse(&edit(&base, |g| g["extensionsRequired"] = json!(["EXT_texture_webp"])), "x.vrm").is_ok());
        assert!(err(edit(&base, |g| g["buffers"][0]["uri"] = json!("model.bin"))).contains("external"));
        assert!(err(edit(&base, |g| g["buffers"][0]["uri"] = json!("data:application/octet-stream;base64,AAAA"))).contains("external"));
        assert!(err(edit(&base, |g| g["images"][0] = json!({ "uri": "face.png" }))).contains("external"));
        assert!(err(edit(&base, |g| g["asset"]["version"] = json!("1.0"))).contains("glTF 2.0"));
        assert!(err(edit(&base, |g| g["bufferViews"][1]["byteLength"] = json!(10_000))).contains("out of range"));
        assert!(err(edit(&base, |g| g["bufferViews"][1]["buffer"] = json!(1))).contains("out of range"));
        assert!(err(edit(&base, |g| g["buffers"][0]["byteLength"] = json!(1_000_000))).contains("damaged"));
        assert!(err(edit(&base, |g| g["meshes"][0]["primitives"][0]["indices"] = json!(7))).contains("vertex data"));
        assert!(err(edit(&base, |g| g["images"][0] = json!({}))).contains("no data"));
    }

    #[test]
    fn caps_are_enforced() {
        let base = vrm1(json!({}));
        let err = |f: &dyn Fn(&mut Value)| parse(&edit(&base, f), "x.vrm").err().unwrap_or_default();
        assert!(err(&|g| g["nodes"] = json!(vec![json!({}); MAX_NODES + 1])).contains("nodes"));
        assert!(err(&|g| g["materials"] = json!(vec![json!({}); MAX_MATERIALS + 1])).contains("materials"));
        assert!(err(&|g| g["textures"] = json!(vec![json!({}); MAX_TEXTURES + 1])).contains("textures"));
        assert!(err(&|g| g["meshes"] = json!(vec![json!({ "primitives": [] }); MAX_MESHES + 1])).contains("meshes"));
        assert!(err(&|g| g["skins"] = json!([{ "joints": vec![0; MAX_JOINTS + 1] }])).contains("joints"));
        assert!(err(&|g| g["images"] = json!(vec![json!({ "bufferView": 1 }); MAX_IMAGES + 1])).contains("images"));
        // Triangles from the positions of a primitive without indices (an accessor without data: zero-filled).
        let tris = |n: u64| {
            move |g: &mut Value| {
                g["meshes"][0]["primitives"][0].as_object_mut().unwrap().remove("indices");
                g["accessors"][1]["count"] = json!(n * 3);
            }
        };
        assert!(err(&tris(MAX_TRIANGLES + 1)).contains("triangles"));
        assert!(parse(&edit(&base, tris(MAX_TRIANGLES)), "x.vrm").is_ok());
        // Strips count n - 2, points none, and a primitive without indices counts its positions.
        let mode = |m: u64| move |g: &mut Value| g["meshes"][0]["primitives"][0]["mode"] = json!(m);
        assert_eq!(parse(&edit(&base, mode(5)), "x.vrm").unwrap().manifest.stats.triangles, 1);
        assert_eq!(parse(&edit(&base, mode(0)), "x.vrm").unwrap().manifest.stats.triangles, 0);
        let no_idx = edit(&base, |g| {
            g["meshes"][0]["primitives"][0].as_object_mut().unwrap().remove("indices");
        });
        assert_eq!(parse(&no_idx, "x.vrm").unwrap().manifest.stats.triangles, 1);
        // Embedded image size: one image just over the cap (a real 64 MB buffer) is refused.
        let big = MAX_EMBEDDED_IMAGE_BYTES as usize + 1;
        let (json, _) = glb_chunks(&base).unwrap();
        let mut g: Value = serde_json::from_slice(json).unwrap();
        g["buffers"][0]["byteLength"] = json!(big);
        g["bufferViews"][1] = json!({ "buffer": 0, "byteLength": big });
        assert!(parse(&glb(&g, &vec![0; big]), "x.vrm").unwrap_err().contains("image"));
    }

    /// `vrm1` with `images` (encoded files) as its images, the first one as the thumbnail.
    fn with_images(images: &[Vec<u8>]) -> Vec<u8> {
        let base = vrm1(json!({}));
        let mut g: Value = serde_json::from_slice(glb_chunks(&base).unwrap().0).unwrap();
        let mut bin = vec![0u8; 64];
        let mut views = vec![json!({ "buffer": 0, "byteLength": 6 })];
        let mut list = Vec::new();
        for img in images {
            while !bin.len().is_multiple_of(4) {
                bin.push(0);
            }
            views.push(json!({ "buffer": 0, "byteOffset": bin.len(), "byteLength": img.len() }));
            list.push(json!({ "bufferView": views.len() - 1, "mimeType": "image/png" }));
            bin.extend(img);
        }
        g["buffers"][0]["byteLength"] = json!(bin.len());
        g["bufferViews"] = json!(views);
        g["images"] = json!(list);
        glb(&g, &bin)
    }

    #[test]
    fn texture_sizes_are_capped_by_their_headers() {
        let gpu = |w: u64, h: u64| w * h * 16 / 3;
        assert!(parse(&with_images(&[png(2048, 2048), png(4096, 4096)]), "x.vrm").is_ok());
        // One side over 8192 px, or a file that is no image at all.
        assert!(parse(&with_images(&[png(8193, 16)]), "x.vrm").unwrap_err().contains("8192"));
        assert!(parse(&with_images(&[b"GIF89a....".to_vec()]), "x.vrm").unwrap_err().contains("cannot be used"));
        // All images together: just under and just over the graphics memory estimate.
        let n = MAX_TEXTURE_GPU_BYTES / gpu(4096, 4096);
        assert!(parse(&with_images(&vec![png(4096, 4096); n as usize]), "x.vrm").is_ok());
        assert!(parse(&with_images(&vec![png(4096, 4096); n as usize + 1]), "x.vrm").unwrap_err().contains("graphics memory"));
        assert!(parse(&with_images(&vec![png(8192, 8192); 4]), "x.vrm").unwrap_err().contains("graphics memory"));
    }

    #[test]
    fn accessors_stay_inside_their_data() {
        let base = vrm1(json!({}));
        let err = |f: &dyn Fn(&mut Value)| parse(&edit(&base, f), "x.vrm").err().unwrap_or_default();
        // Accessor 0: three u16 indices in buffer view 0 (6 bytes).
        assert!(err(&|g| g["accessors"][0]["count"] = json!(4)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["byteOffset"] = json!(2)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["byteOffset"] = json!(u64::MAX)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["componentType"] = json!(5125)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["componentType"] = json!(1)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["type"] = json!("VEC9")).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["bufferView"] = json!(9)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0].as_object_mut().unwrap().remove("count").map_or((), drop)).contains("accessor"));
        // A stride spreads the elements: 3 elements with stride 4 need 4 + 4 + 2 = 10 bytes.
        assert!(err(&|g| g["bufferViews"][0]["byteStride"] = json!(4)).contains("accessor"));
        assert!(parse(&edit(&base, |g| g["bufferViews"][0]["byteStride"] = json!(2)), "x.vrm").is_ok());
        // Accessors without data are zero-filled by the renderer: their total size is capped.
        let zero = MAX_ALLOCATED_ACCESSOR_BYTES / 16 + 1;
        assert!(err(&|g| g["accessors"][1] = json!({ "componentType": 5126, "type": "VEC4", "count": zero })).contains("memory"));
        assert!(err(&|g| g["accessors"][1] = json!({ "componentType": 5126, "type": "MAT4", "count": u64::MAX })).contains("accessor"));
        // Sparse: indices and values must lie inside their views, and there are never more than `count` of them.
        let sparse = |count: u64, view: u64| json!({ "count": count, "indices": { "bufferView": view, "componentType": 5121 }, "values": { "bufferView": view } });
        let ok = edit(&base, |g| g["accessors"][1]["sparse"] = sparse(1, 0));
        assert!(parse(&ok, "x.vrm").unwrap_err().contains("accessor"), "12-byte VEC3 value in a 6-byte view");
        assert!(parse(&edit(&base, |g| g["accessors"][0]["sparse"] = sparse(2, 0)), "x.vrm").is_ok());
        assert!(err(&|g| g["accessors"][0]["sparse"] = sparse(4, 0)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["sparse"] = sparse(1, 7)).contains("accessor"));
        assert!(err(&|g| g["accessors"][0]["sparse"] = json!({ "count": 1, "indices": { "bufferView": 0, "componentType": 5126 }, "values": { "bufferView": 0 } })).contains("accessor"));
    }

    #[test]
    fn compression_is_refused_even_if_only_used() {
        let base = vrm1(json!({}));
        for e in ["KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_meshopt_compression", "KHR_texture_basisu"] {
            assert!(parse(&edit(&base, |g| g["extensionsUsed"] = json!(["VRMC_vrm", e])), "x.vrm").unwrap_err().contains("not supported"), "{e}");
        }
    }

    #[test]
    fn original_name_is_a_plain_file_name() {
        let base = vrm1(json!({}));
        let name = |n: &str| parse(&base, n).unwrap().manifest.original_name;
        assert_eq!(name("C:\\Users\\x\\Downloads\\Tiny.vrm"), "Tiny.vrm");
        assert_eq!(name("../a/b.vrm"), "b.vrm");
        assert_eq!(name(" bad\u{0}\u{1b}[31m\nname.vrm "), "bad[31mname.vrm");
        assert_eq!(name("\u{7}"), "model");
        assert_eq!(name(""), "model");
        assert_eq!(name(&"ü".repeat(1000)).chars().count(), MAX_ORIGINAL_NAME_CHARS);
    }

    /// A VRM 0.x model as UniVRM writes it: meta, humanoid bones and blend shape groups, no VRMC extensions.
    #[test]
    fn reads_a_vrm_0_model() {
        let b = edit(&vrm1(json!({})), |g| {
            g["extensionsUsed"] = json!(["VRM", "KHR_materials_unlit"]);
            g["extensions"] = json!({ "VRM": {
                "exporterVersion": "UniVRM-0.99.0", "specVersion": "0.0",
                "meta": { "title": "Zero", "version": "0.1", "author": "Cat", "contactInformation": "cat@example.com", "reference": "",
                    "texture": 0, "allowedUserName": "Everyone", "violentUssageName": "Disallow", "sexualUssageName": "Disallow",
                    "commercialUssageName": "Disallow", "otherPermissionUrl": "", "licenseName": "CC_BY", "otherLicenseUrl": "" },
                "humanoid": { "humanBones": [{ "bone": "hips", "node": 1, "useDefaultValues": true }] },
                "blendShapeMaster": { "blendShapeGroups": [{ "name": "A", "presetName": "a", "binds": [], "materialValues": [] }] },
                "secondaryAnimation": { "boneGroups": [{ "bones": [1] }], "colliderGroups": [] }
            } });
        });
        let p = parse(&b, "zero.vrm").unwrap();
        let m = &p.manifest;
        assert_eq!((m.spec_version.as_str(), m.stats.spring_chains, m.thumbnail), ("0.x", Some(1), true));
        assert_eq!((m.meta.name.as_deref(), m.meta.version.as_deref(), m.meta.authors.as_slice()), (Some("Zero"), Some("0.1"), &["Cat".to_string()][..]));
        // Empty strings are absent, not empty texts.
        assert_eq!((m.meta.references.len(), m.meta.other_permission_url.as_deref(), m.meta.other_license_url.as_deref()), (0, None, None));
        assert_eq!((m.meta.avatar_permission.as_str(), m.meta.commercial_usage.as_str()), ("everyone", "personalNonProfit"));
        assert_eq!((m.meta.allow_redistribution, m.meta.modification.as_str(), m.meta.credit_notation.as_str()), (Allow::Yes, "allowModificationRedistribution", "required"));
        assert_eq!((m.meta.license_name.as_deref(), m.meta.allow_excessively_sexual_usage), (Some("CC_BY"), Allow::No));
    }

    #[test]
    fn random_damage_never_panics() {
        // Deterministic xorshift, so a failure can be replayed.
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let base = vrm1(json!({}));
        for _ in 0..20_000 {
            let mut b = base.clone();
            for _ in 0..1 + next() % 4 {
                let i = (next() % b.len() as u64) as usize;
                b[i] = next() as u8;
            }
            let _ = parse(&b, "x.vrm");
        }
        // Damage to the header and chunk table only (the first 20 bytes and the BIN chunk header) with lengths kept.
        let bin_header = 20 + u32_at(&base, 12).unwrap();
        for i in (0..20).chain(bin_header..bin_header + 8) {
            for v in [0u8, 1, 0x7F, 0x80, 0xFF] {
                let mut b = base.clone();
                b[i] = v;
                let _ = parse(&b, "x.vrm");
            }
        }
    }

    #[test]
    fn look3d_limits_match_the_ui() {
        let ts = include_str!("../../src/lib/look3d.ts").replace("\r\n", "\n"); // a checkout may have CRLF
        let block = |start: &str| ts.split(start).nth(1).unwrap().split("\n}").next().unwrap().to_string();
        let num = |s: &str| s.trim().trim_end_matches(',').parse::<f64>().unwrap();
        let limits = block("export const LIMITS = {");
        let limit = |k: &str| {
            let l = limits.lines().find(|l| l.trim().starts_with(&format!("{k}:"))).unwrap_or_else(|| panic!("{k} in LIMITS"));
            let (lo, hi) = l.split_once('[').unwrap().1.split_once(']').unwrap().0.split_once(',').unwrap();
            [num(lo), num(hi)]
        };
        let rust = [
            ("lightAzimuth", LIGHT_AZIMUTH),
            ("lightElevation", LIGHT_ELEVATION),
            ("lightIntensity", LIGHT_PCT),
            ("ambient", LIGHT_PCT),
            ("shadowStrength", SHADOW_PCT),
            ("zoom", ZOOM_PCT),
            ("pan", PAN_PCT),
            ("panX", PAN_PCT),
            ("colliderRadius", COLLIDER_PCT),
            ("smooth", SMOOTH_DEG),
        ];
        for (k, r) in rust {
            assert_eq!(limit(k), r, "{k}");
        }
        assert_eq!(limits.lines().filter(|l| l.contains(": [")).count(), rust.len(), "every limit of the UI is checked");
        // Defaults: the numbers and flags of defaultLook3d against Look3d::default().
        let defaults = block("export const defaultLook3d = (): Look3d => ({");
        let d = serde_json::to_value(Look3d::default()).unwrap();
        for l in defaults.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("map") && !l.starts_with("bones")) {
            let (k, v) = l.split_once(':').unwrap();
            let v = v.trim().trim_end_matches(',');
            let ts_value: Value = serde_json::from_str(&v.replace('\'', "\"")).unwrap();
            let rust_value = &d[k];
            assert!(ts_value == *rust_value || ts_value.as_f64().is_some_and(|t| Some(t) == rust_value.as_f64()), "{k}: {ts_value} vs {rust_value}");
        }
        assert!(ts.contains(&format!("export const MAX_EXPRESSION_CHARS = {MAX_EXPRESSION_CHARS}\n")));
        assert!(ts.contains(&format!("export const LIGHT_PRESETS: readonly LightPreset[] = {}", serde_json::to_string(&LIGHT_PRESETS).unwrap().replace('"', "'").replace(',', ", "))));
        assert!(ts.contains(&format!("export const FRAMINGS: readonly Framing[] = {}", serde_json::to_string(&FRAMINGS).unwrap().replace('"', "'").replace(',', ", "))));
        assert!(ts.contains(&format!("export const BONE_TARGETS = {} as const", serde_json::to_string(&BONE_TARGETS).unwrap().replace('"', "'").replace(',', ", "))));
        assert!(ts.contains(&format!("export const FACE_ROLES = {} as const", serde_json::to_string(&FACE_ROLES).unwrap().replace('"', "'").replace(',', ", "))));
        assert!(ts.contains(&format!("export const MAX_FACE_COORD = {MAX_FACE_COORD}\n")));
        assert!(ts.contains(&format!("export const SWING_KINDS = {} as const", serde_json::to_string(&SWING_KINDS).unwrap().replace('"', "'").replace(',', ", "))));
        assert!(ts.contains(&format!("export const MAX_ZONES = {MAX_ZONES}\n")));
        assert!(ts.contains(&format!("export const ZONE_SIZE = [{}, {}] as const\n", ZONE_SIZE[0], ZONE_SIZE[1])));
        assert!(ts.contains(&format!("export const MAX_HIDDEN_PARTS = {MAX_HIDDEN_PARTS}\n")));
        assert!(ts.contains(&format!("export const MAX_PART_CHARS = {MAX_PART_CHARS}\n")));
        assert!(ts.contains(&format!("export const MAX_CLOTH_PARTS = {MAX_CLOTH_PARTS}\n")));
        assert!(ts.contains(&format!("export const CLOTH_PCT = [{}, {}] as const\n", CLOTH_PCT[0], CLOTH_PCT[1])));
        assert!(ts.contains(&format!("export const CLOTH_GAP = {CLOTH_GAP}\n")));
        // LOOK_TARGETS is built from several lists in pose3d.ts; tests/look3d.test.ts compares it with TARGETS.
    }

    #[test]
    fn malformed_files_never_panic() {
        let base = vrm1(json!({}));
        assert!(parse(b"", "x").is_err());
        assert!(parse(b"glTF", "x").is_err());
        assert!(parse(b"PK\x03\x04 a zip", "x").unwrap_err().contains("Not a 3D model"));
        // Every truncation of a good file fails cleanly (the header length no longer matches).
        for n in 0..base.len() {
            assert!(parse(&base[..n], "x").is_err(), "truncated at {n}");
        }
        // Header length lies, chunk length past the end, wrong first chunk, version 1, garbage JSON.
        let mut b = base.clone();
        b[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(parse(&b, "x").is_err());
        let mut b = base.clone();
        b[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(parse(&b, "x").unwrap_err().contains("damaged"));
        let mut b = base.clone();
        b[16..20].copy_from_slice(b"BIN\0");
        assert!(parse(&b, "x").unwrap_err().contains("JSON"));
        let mut b = base.clone();
        b[4..8].copy_from_slice(&1u32.to_le_bytes());
        assert!(parse(&b, "x").unwrap_err().contains("2.0"));
        assert!(parse(&glb(&json!("not an object"), &[]), "x").is_err());
        let mut b = base.clone();
        b[20] = b'#';
        assert!(parse(&b, "x").unwrap_err().contains("invalid JSON"));
        // Deeply nested JSON hits serde_json's recursion limit instead of the stack.
        let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
        let mut b = b"glTF".to_vec();
        b.extend(2u32.to_le_bytes());
        b.extend(u32::try_from(20 + deep.len()).unwrap().to_le_bytes());
        b.extend(u32::try_from(deep.len()).unwrap().to_le_bytes());
        b.extend(b"JSON");
        b.extend(deep.as_bytes());
        assert!(parse(&b, "x").is_err());
        // Wrong JSON types everywhere are treated as missing or damaged, never as a crash.
        let edits: [fn(&mut Value); 7] = [
            |g: &mut Value| g["meshes"] = json!("x"),
            |g: &mut Value| g["meshes"][0]["primitives"][0]["indices"] = json!(-1),
            |g: &mut Value| g["bufferViews"][0]["byteOffset"] = json!(u64::MAX),
            |g: &mut Value| g["accessors"][0]["count"] = json!(u64::MAX),
            |g: &mut Value| g["skins"] = json!([{ "joints": "x" }]),
            |g: &mut Value| g["extensions"]["VRMC_vrm"]["meta"] = json!([1, 2]),
            |g: &mut Value| g["extensionsRequired"] = json!({ "a": 1 }),
        ];
        for f in edits {
            let _ = parse(&edit(&base, f), "x");
        }
    }

    #[test]
    fn look3d_defaults_and_clamps() {
        // Missing fields take their defaults, so an empty or partial object reads.
        assert_eq!(serde_json::from_str::<Look3d>("{}").unwrap(), Look3d::default());
        let l: Look3d = serde_json::from_str(r#"{"zoom":150,"outline":false}"#).unwrap();
        assert_eq!((l.zoom, l.outline, l.shadow, l.collider_radius), (150.0, false, true, 100.0));
        let mut l: Look3d = serde_json::from_value(json!({
            "lightAzimuth": 999, "lightElevation": -90, "lightIntensity": 500, "ambient": -1, "shadowStrength": 101,
            "zoom": 10, "pan": 80, "panX": -80, "springs": { "stiffness": 900, "damping": 0 }, "colliderRadius": 300, "smooth": 400, "light": "sunset", "framing": "wide",
            "map": { "aa": "A", "happy": "", "nose": "x", "blink": "x".repeat(MAX_EXPRESSION_CHARS + 1), "sad": "bad\nname" },
            "bones": { "head": "bone_5", "leftHand": "#12", "tail": "bone_1", "neck": "", "hips": "x".repeat(MAX_EXPRESSION_CHARS + 1), "chest": "a\tb" },
            "face": { "eyeL": [0.03, 0.07, 0.09], "mouth": [0, 1e9, -1e9], "nose": [0, 0, 0] }
        }))
        .unwrap();
        l.clamp();
        assert_eq!((l.light_azimuth, l.light_elevation, l.light_intensity, l.ambient, l.shadow_strength), (180.0, -30.0, 200.0, 0.0, 100.0));
        assert_eq!((l.zoom, l.pan, l.pan_x, l.collider_radius, l.smooth), (50.0, 50.0, -50.0, COLLIDER_PCT[1], SMOOTH_DEG[1]));
        assert_eq!(l.springs, Some(Springs { stiffness: 200.0, damping: 10.0 }));
        // Own springs: absent (follow the global sliders) is not written; a partial entry is completed.
        assert!(!serde_json::to_string(&Look3d::default()).unwrap().contains("springs"));
        let own: Look3d = serde_json::from_value(json!({ "springs": { "stiffness": 40 } })).unwrap();
        assert_eq!(own.springs, Some(Springs { stiffness: 40.0, damping: 100.0 }));
        assert_eq!((l.light.as_str(), l.framing.as_str()), ("neutral", "auto"));
        let map: Vec<(&str, &str)> = l.map.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(map, [("aa", "A"), ("happy", "")], "unknown targets, long names and control characters are dropped");
        let bones: Vec<(&str, &str)> = l.bones.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(bones, [("head", "bone_5"), ("leftHand", "#12")], "unknown bones, empty, long and control-character joints are dropped");
        let face: Vec<(&str, [f64; 3])> = l.face.iter().map(|(k, v)| (k.as_str(), *v)).collect();
        assert_eq!(face, [("eyeL", [0.03, 0.07, 0.09]), ("mouth", [0.0, MAX_FACE_COORD, -MAX_FACE_COORD])], "unknown roles dropped, coordinates clamped");
        // Swing zones: unknown kinds are dropped, numbers clamped, at most MAX_ZONES; a zone without its points is refused.
        let zone = |kind: &str, x: f64, size: f64| json!({ "kind": kind, "root": [x, 1, 0], "tip": [0, 0.5, 0], "size": size });
        let mut z: Look3d = serde_json::from_value(json!({ "zones": [zone("wing", 0.0, 4.0), zone("tail", 1e9, 99.0), zone("ear", 0.1, 0.0)], "autoChains": false })).unwrap();
        z.clamp();
        assert!(!z.auto_chains);
        assert_eq!(z.zones, [
            SwingZone { kind: "tail".into(), root: [MAX_FACE_COORD, 1.0, 0.0], tip: [0.0, 0.5, 0.0], size: ZONE_SIZE[1] },
            SwingZone { kind: "ear".into(), root: [0.1, 1.0, 0.0], tip: [0.0, 0.5, 0.0], size: ZONE_SIZE[0] },
        ]);
        z.zones = vec![z.zones[0].clone(); MAX_ZONES + 3];
        z.zones[0].size = f64::NAN;
        z.clamp();
        assert_eq!(z.zones.len(), MAX_ZONES);
        assert!(serde_json::from_value::<Look3d>(json!({ "zones": [{ "kind": "tail", "size": 4 }] })).is_err());
        // Parts: absent (the model's default) and empty (everything shown) stay different.
        assert!(!serde_json::to_string(&Look3d::default()).unwrap().contains("hidden"));
        let mut l: Look3d = serde_json::from_value(json!({ "hidden": [] })).unwrap();
        l.clamp();
        assert_eq!(l.hidden, Some(vec![]));
        l.hidden = Some(vec!["Hat".into(), "".into(), "Hat".into(), "a\nb".into(), "x".repeat(MAX_PART_CHARS + 1), "#3".into()]);
        l.clamp();
        assert_eq!(l.hidden, Some(vec!["Hat".to_string(), "#3".into()]), "empty, repeated, long and control-character names are dropped");
        l.hidden = Some((0..MAX_HIDDEN_PARTS + 5).map(|i| format!("p{i}")).collect());
        l.clamp();
        assert_eq!(l.hidden.unwrap().len(), MAX_HIDDEN_PARTS);
        // Cloth: absent by default, parts as for `hidden`, heights in range and apart; nothing usable means none.
        assert!(!serde_json::to_string(&Look3d::default()).unwrap().contains("cloth"));
        let cloth = |parts: Vec<&str>, hold: f64, free: f64| {
            let parts = parts.into_iter().map(String::from).collect();
            let mut l = Look3d { cloth: Some(ClothLook { parts, hold, free }), ..Look3d::default() };
            l.clamp();
            l.cloth.map(|c| (c.parts.join(","), c.hold, c.free))
        };
        assert_eq!(cloth(vec!["Dress", "", "Dress", "a\nb"], 30.0, 45.0), Some(("Dress".into(), 30.0, 45.0)));
        assert_eq!(cloth(vec!["Dress"], 60.0, 10.0), Some(("Dress".into(), 60.0, 65.0)));
        assert_eq!(cloth(vec!["Dress"], 400.0, 400.0), Some(("Dress".into(), 95.0, 100.0)));
        assert_eq!(cloth(vec![""], 30.0, 45.0), None);
        assert_eq!(cloth(vec!["Dress"], f64::NAN, 45.0), None);
        assert_eq!(cloth(vec!["Dress"; 20], 30.0, 45.0).unwrap().0, "Dress");
        let mut nan = Look3d::default();
        nan.face.insert("eyeR".into(), [f64::NAN, 0.0, 0.0]);
        nan.clamp();
        assert!(nan.face.is_empty(), "non-finite landmarks are dropped");
        assert!(serde_json::from_value::<Look3d>(json!({ "face": { "eyeL": [1, 2] } })).is_err(), "a landmark has three numbers");
        // Values in range stay as they are; the collider never goes below the model's own size.
        let mut ok = Look3d { collider_radius: 50.0, ..Look3d::default() };
        ok.clamp();
        assert_eq!(ok, Look3d::default());
        let s = serde_json::to_string(&Look3d::default()).unwrap();
        assert!(s.contains(r#""colliderRadius":100.0"#) && s.contains(r#""lightAzimuth":27.0"#));
    }

    #[test]
    fn placeholder_is_a_valid_png() {
        assert_eq!(crate::rig::sniff_image(&PLACEHOLDER_PNG).unwrap(), ("png", 1, 1));
    }

    #[test]
    fn reads_a_plain_rigged_glb() {
        let b = rigged_glb(json!({ "copyright": "2026 Ann", "extras": {
            "title": "Robo", "author": "Ann (https://example.com/ann)", "license": "CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)",
            "source": "https://example.com/robo" } }));
        let p = parse(&b, "robo.glb").unwrap();
        let m = &p.manifest;
        assert_eq!((m.format, m.file.as_str(), m.spec_version.as_str(), m.thumbnail), (Format::Glb, "model.glb", "2.0", false));
        assert!(p.thumbnail.is_none());
        assert_eq!((m.stats.joints, m.stats.spring_chains, m.stats.triangles), (3, Some(0), 1), "no spring bones: a stiff model");
        let meta = &m.meta;
        assert_eq!((meta.name.as_deref(), meta.authors.as_slice()), (Some("Robo"), &["Ann (https://example.com/ann)".to_string()][..]));
        assert_eq!((meta.copyright_information.as_deref(), meta.generator.as_deref()), (Some("2026 Ann"), Some("Tiny exporter")));
        assert_eq!((meta.references.as_slice(), meta.license_name.as_deref()), (&["https://example.com/robo".to_string()][..], Some("CC-BY-4.0 (http://creativecommons.org/licenses/by/4.0/)")));
        assert_eq!((meta.allow_redistribution, meta.credit_notation.as_str(), meta.commercial_usage.as_str()), (Allow::Yes, "required", "corporation"));
        assert_eq!((meta.avatar_permission.as_str(), meta.allow_excessively_violent_usage), ("unknown", Allow::Unknown));
        // A file named .vrm without the VRM extension is still a plain glTF model: the content decides.
        assert_eq!(parse(&b, "robo.vrm").unwrap().manifest.format, Format::Glb);
        // A VRM named .glb stays a VRM.
        assert_eq!(parse(&vrm1(json!({})), "x.glb").unwrap().manifest.format, Format::Vrm);
        // Without any data: no name (the file name is used), unknown licence, the generic scene name ignored.
        let m = parse(&edit(&b, |g| g["asset"] = json!({ "version": "2.0" })), "a.glb").unwrap().manifest.meta;
        assert_eq!((m.name, m.authors.len(), m.allow_redistribution, m.credit_notation.as_str()), (None, 0, Allow::Unknown, "unknown"));
        // Blender: custom properties on the scene; the top-level extras come last; a real scene name is a name.
        let m = parse(&edit(&b, |g| {
            g["asset"] = json!({ "version": "2.0" });
            g["scenes"][0] = json!({ "name": "Robo scene", "nodes": [0, 1], "extras": { "author": "Bob", "license": "CC0" } });
            g["extras"] = json!({ "author": "Not used", "licenseUrl": "https://example.com/l" });
        }), "a.glb").unwrap().manifest.meta;
        assert_eq!((m.name.as_deref(), m.authors.as_slice(), m.license_url.as_deref()), (Some("Robo scene"), &["Bob".to_string()][..], Some("https://example.com/l")));
        assert_eq!((m.allow_redistribution, m.credit_notation.as_str()), (Allow::Yes, "unnecessary"));
    }

    #[test]
    fn creative_commons_ids_decide_redistribution() {
        let meta = |l: &str| parse(&rigged_glb(json!({ "extras": { "license": l } })), "a.glb").unwrap().manifest.meta;
        for (l, allow, modification) in [
            ("CC0", Allow::Yes, "allowModificationRedistribution"),
            ("CC0-1.0", Allow::Yes, "allowModificationRedistribution"),
            ("cc-by-sa-4.0", Allow::Yes, "allowModificationRedistribution"),
            ("CC-BY", Allow::Yes, "allowModificationRedistribution"),
            ("CC-BY-NC-4.0", Allow::No, "unknown"),
            ("CC-BY-NC-SA-4.0 (http://creativecommons.org/licenses/by-nc-sa/4.0/)", Allow::No, "unknown"),
            ("CC-BY-ND-4.0", Allow::No, "prohibited"),
            ("CC-BY-NC-ND-3.0", Allow::No, "prohibited"),
            // Not an unambiguous id: unknown.
            ("CC Attribution", Allow::Unknown, "unknown"),
            ("CC-BYX-4.0", Allow::Unknown, "unknown"),
            ("CC-BY-4.0-custom", Allow::Unknown, "unknown"),
            ("CC-BY-4.", Allow::Unknown, "unknown"),
            ("Standard", Allow::Unknown, "unknown"),
            ("MIT", Allow::Unknown, "unknown"),
        ] {
            let m = meta(l);
            assert_eq!((m.allow_redistribution, m.modification.as_str()), (allow, modification), "{l}");
        }
        assert_eq!(meta("CC-BY-NC-4.0").commercial_usage, "personalNonProfit");
        assert_eq!(meta("CC-BY-ND-4.0").commercial_usage, "corporation");
    }

    #[test]
    fn a_plain_glb_needs_a_skeleton() {
        let base = rigged_glb(json!({}));
        let err = |f: &dyn Fn(&mut Value)| parse(&edit(&base, f), "x.glb").err().unwrap_or_default();
        assert!(err(&|g| g["skins"] = json!([])).contains("no skeleton (skin)"));
        assert!(err(&|g| g["skins"] = json!([{ "joints": [] }])).contains("no skeleton"));
        assert!(err(&|g| g["skins"] = json!([{ "joints": [1, 9] }])).contains("no skeleton"), "a joint that is no node");
        assert!(err(&|g| g["skins"] = json!([{ "joints": [1, -1] }])).contains("no skeleton"));
        assert!(err(&|g| g["nodes"][0].as_object_mut().unwrap().remove("skin").map_or((), drop)).contains("no skeleton"), "no mesh uses the skin");
        // Every Phase 6 check applies to plain glTF models too.
        assert!(err(&|g| g["extensionsUsed"] = json!(["KHR_draco_mesh_compression"])).contains("Draco"));
        assert!(err(&|g| g["accessors"][0]["count"] = json!(4)).contains("accessor"));
        assert!(err(&|g| g["buffers"][0]["uri"] = json!("robo.bin")).contains("self-contained .vrm and .glb"));
        assert!(err(&|g| g["nodes"] = json!(vec![json!({ "mesh": 0, "skin": 0 }); MAX_NODES + 1])).contains("nodes"));
        assert!(err(&|g| g["skins"] = json!([{ "joints": vec![1; MAX_JOINTS + 1] }])).contains("joints"));
    }

    #[test]
    fn gltf_json_files_are_refused_with_a_hint() {
        for b in [&b"{\"asset\":{\"version\":\"2.0\"}}"[..], b"  \r\n{ }", b"\xEF\xBB\xBF{\"asset\":{}}"] {
            assert!(parse(b, "robo.gltf").unwrap_err().contains("self-contained .glb"), "{b:?}");
        }
        // Not JSON and not a GLB: the generic message.
        assert!(parse(b"[1, 2]", "x.glb").unwrap_err().contains("Not a 3D model"));
    }

    /// `rigged_glb` with `image` as its only image.
    fn glb_with_image(image: &[u8], avif: bool) -> Vec<u8> {
        let base = rigged_glb(json!({}));
        let mut g: Value = serde_json::from_slice(glb_chunks(&base).unwrap().0).unwrap();
        let mut bin = vec![0u8; 8];
        bin.extend(image);
        g["buffers"][0]["byteLength"] = json!(bin.len());
        g["bufferViews"].as_array_mut().unwrap().push(json!({ "buffer": 0, "byteOffset": 8, "byteLength": image.len() }));
        g["images"] = json!([{ "bufferView": 1, "mimeType": "image/avif" }]);
        g["textures"] = json!([{ "extensions": { "EXT_texture_avif": { "source": 0 } } }]);
        if avif {
            g["extensionsUsed"] = json!(["EXT_texture_avif"]);
        }
        glb(&g, &bin)
    }

    #[test]
    fn avif_textures_need_their_extension_and_a_readable_size() {
        let ok = avif(b"avif", &[(2048, 1024)]);
        assert_eq!(avif_size(&ok), Ok((2048, 1024)));
        assert_eq!(avif_size(&avif(b"avis", &[(64, 64)])), Ok((64, 64)), "AVIF image sequence");
        // A grid or an alpha plane has its own size: the largest counts.
        assert_eq!(avif_size(&avif(b"avif", &[(512, 512), (4096, 2048), (16, 16)])), Ok((4096, 2048)));
        assert!(parse(&glb_with_image(&ok, true), "x.glb").is_ok());
        // In a VRM too.
        let vrm = edit(&with_images(std::slice::from_ref(&ok)), |g| g["extensionsUsed"] = json!(["VRMC_vrm", "EXT_texture_avif"]));
        assert!(parse(&vrm, "x.vrm").is_ok());
        assert!(parse(&with_images(std::slice::from_ref(&ok)), "x.vrm").unwrap_err().contains("PNG, JPEG and WebP"), "undeclared AVIF");
        assert!(parse(&glb_with_image(&ok, false), "x.glb").unwrap_err().contains("cannot be used"));
        // Too large, sized 0, another brand (HEIF), no size at all.
        assert!(parse(&glb_with_image(&avif(b"avif", &[(8193, 16)]), true), "x.glb").unwrap_err().contains("8192"));
        assert!(avif_size(&avif(b"avif", &[(0, 16)])).unwrap_err().contains("0 x 16"));
        assert!(avif_size(&avif(b"heic", &[(64, 64)])).unwrap_err().contains("AVIF images are supported"));
        assert!(avif_size(&avif(b"avif", &[])).unwrap_err().contains("damaged"));
        // The graphics memory estimate counts AVIF like any texture: 4 x 8192 x 8192 is over 1 GiB.
        let mut big = with_images(&vec![avif(b"avif", &[(8192, 8192)]); 4]);
        big = edit(&big, |g| g["extensionsUsed"] = json!(["VRMC_vrm", "EXT_texture_avif"]));
        assert!(parse(&big, "x.vrm").unwrap_err().contains("graphics memory"));
        // Every truncation and garbage in the boxes fails cleanly (never a panic, never a size).
        for n in 0..ok.len() {
            let _ = avif_size(&ok[..n]);
        }
        assert!(avif_size(&ok[..40]).is_err());
        let mut lie = ok.clone();
        lie[0..4].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(avif_size(&lie).is_err());
        let mut small = ok.clone();
        small[0..4].copy_from_slice(&4u32.to_be_bytes());
        assert!(avif_size(&small).is_err(), "a box smaller than its header");
        // A 64-bit size and a last box that runs to the end are valid.
        let mut wide = vec![0, 0, 0, 1];
        wide.extend(b"ftyp");
        wide.extend(u64::try_from(16 + 12).unwrap().to_be_bytes());
        wide.extend(b"avif\0\0\0\0mif1");
        let mut to_end = ok[ok.len() - 24..].to_vec(); // the mdat box
        to_end[0..4].copy_from_slice(&0u32.to_be_bytes());
        let meta_start = u32::from_be_bytes(ok[0..4].try_into().unwrap()) as usize;
        let meta_end = ok.len() - 24;
        let rebuilt = [wide, ok[meta_start..meta_end].to_vec(), to_end].concat();
        assert_eq!(avif_size(&rebuilt), Ok((2048, 1024)));
        let mut seed = 0x2545_F491_4F6C_DD1Du64;
        for _ in 0..5_000 {
            let mut b = ok.clone();
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let i = (seed % b.len() as u64) as usize;
            b[i] = (seed >> 32) as u8;
            let _ = avif_size(&b);
        }
    }

    #[test]
    fn random_damage_to_a_plain_glb_never_panics() {
        let mut seed = 0xD1B5_4A32_D192_ED03u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let base = glb_with_image(&avif(b"avif", &[(256, 256)]), true);
        assert!(parse(&base, "x.glb").is_ok());
        for _ in 0..20_000 {
            let mut b = base.clone();
            for _ in 0..1 + next() % 4 {
                let i = (next() % b.len() as u64) as usize;
                b[i] = next() as u8;
            }
            let _ = parse(&b, "x.glb");
        }
        for n in 0..base.len() {
            assert!(parse(&base[..n], "x").is_err(), "truncated at {n}");
        }
    }

    #[test]
    fn manifest_file_must_match_its_format() {
        let dir = std::env::temp_dir().join(format!("talkerbox-manifest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let m = parse(&rigged_glb(json!({})), "a.glb").unwrap().manifest;
        std::fs::write(dir.join(MANIFEST_FILE), serde_json::to_vec(&m).unwrap()).unwrap();
        assert_eq!(read_manifest(&dir).unwrap().file, "model.glb");
        std::fs::write(dir.join(MANIFEST_FILE), serde_json::to_vec(&Manifest { file: "model.vrm".into(), ..m.clone() }).unwrap()).unwrap();
        assert!(read_manifest(&dir).is_err());
        std::fs::write(dir.join(MANIFEST_FILE), serde_json::to_vec(&Manifest { file: "../x.glb".into(), ..m }).unwrap()).unwrap();
        assert!(read_manifest(&dir).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The real sample model (not in git): `TALKERBOX_VRM_SAMPLE=<path to a .vrm> cargo test -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn sample_model() {
        let path = std::env::var("TALKERBOX_VRM_SAMPLE").expect("set TALKERBOX_VRM_SAMPLE");
        let b = std::fs::read(&path).unwrap();
        let p = parse(&b, "sample.vrm").unwrap();
        println!("{}", serde_json::to_string_pretty(&p.manifest).unwrap());
        println!("thumbnail: {:?}", p.thumbnail.map(crate::rig::sniff_image));
    }
}
