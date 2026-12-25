//! Avatar characters: rig data model (`avatars/<id>/rig.json` + `image.<ext>` in the app data dir),
//! validation, image and 3D model import (`model3d.rs`) and the Tauri commands. Ids are always generated here; paths never come from the UI.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::AppHandle;

pub const VERSION: u32 = 1;
const RIG_FILE: &str = "rig.json";
pub const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_SIDE: u32 = 8192;
const MAX_RIG_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PARTS: usize = 64;
/// Soft parts are simulated and drawn as meshes every frame, so there are fewer of them than parts in all.
const MAX_SOFT_PARTS: usize = 16;
const MAX_MASK_POINTS: usize = 4096;
const MAX_POLYGON_POINTS: usize = 1024;
const MAX_MOUTH_STATES: usize = 8;
const MAX_NAME_CHARS: usize = 80;
const MAX_ID_CHARS: usize = 64;
const IMAGE_FILES: [&str; 3] = ["image.png", "image.jpg", "image.webp"];
/// Stored AI fill of the area under moved parts (optional, written by `save_fill`).
pub const FILL_FILE: &str = "fill.png";

pub type Point = [f64; 2];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Portrait,
    Fullbody,
}

/// How a character is drawn: `2d` from its image and parts, `3d` from `model.vrm`, `model.glb` or `mmd.glb` (the image is then the model's
/// thumbnail or a placeholder, and there are no mask, parts, mouth or fill). Absent in files written before 3D.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Engine {
    #[default]
    #[serde(rename = "2d")]
    Flat,
    #[serde(rename = "3d")]
    Model,
}

impl Engine {
    fn is_flat(&self) -> bool {
        *self == Engine::Flat
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    EyeL,
    EyeR,
    BrowL,
    BrowR,
    Mouth,
    ArmL,
    ArmR,
    HandL,
    HandR,
    LegL,
    LegR,
    Head,
    Body,
    Custom,
    /// Bendable part (hair, ear, lash, chest) simulated by `soft` parameters; several are allowed.
    Soft,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Image {
    /// `image.png`, `image.jpg` or `image.webp` inside the character folder.
    pub file: String,
    pub width: u32,
    pub height: u32,
}

/// Outline of the figure; coordinates are normalised to the image (0..1). `points` is the outline as drawn;
/// `smoothed` is the baked result of the editor's Smooth/Snap sliders (`smooth`, `snap`: 0..1), used for rendering.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Mask {
    pub points: Vec<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smoothed: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smooth: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snap: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub id: String,
    pub role: Role,
    pub polygon: Vec<Point>,
    pub pivot: Point,
    #[serde(default)]
    pub z: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// Display name in the part editor (1-80 characters); the role name when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Eyelid colour of an eye part (`#rrggbb`), drawn while blinking.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lid: Option<String>,
    /// Physics of a `soft` part; the renderer's preset values apply when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub soft: Option<Soft>,
    /// Elbow (arms) or knee (legs) of a limb part: the lower segment bends about it. Limb roles only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joint: Option<Point>,
}

/// How a `soft` part bends and swings: `stiffness` (0 floppy .. 1 stiff), `damping` (0 swings long .. 1 settles at
/// once), `reach` (largest deflection as a fraction of the part length), `segments` (mesh rows along the part).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Soft {
    pub preset: SoftPreset,
    pub stiffness: f64,
    pub damping: f64,
    pub reach: f64,
    pub segments: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoftPreset {
    Hair,
    Ear,
    Lash,
    Chest,
    Custom,
}

pub const MIN_SEGMENTS: u8 = 2;
pub const MAX_SEGMENTS: u8 = 12;

/// Optional mouth sprite states (e.g. closed/half/open), cut from the image like parts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MouthState {
    pub id: String,
    pub polygon: Vec<Point>,
}

/// Mouth animation data. `interior` is the open-mouth shape inside the mouth part (scaled vertically with the
/// loudness), `color` its fill (`#rrggbb`); without `interior` the renderer uses a shrunk mouth polygon.
/// `lip_upper`/`lip_lower` (both or neither) make the lips part and warp the face around them (`warp` 0..1);
/// `corners` are the left and right mouth corner, derived from the lips when absent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mouth {
    #[serde(default)]
    pub states: Vec<MouthState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interior: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lip_upper: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lip_lower: Option<Vec<Point>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corners: Option<[Point; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warp: Option<f64>,
}

/// How the area a moved part uncovers is drawn: `none` shows the original pixels (as before), `transparent` cuts it
/// out, `classic` fills it in the renderer (push-pull), `ai` uses the stored LaMa result (`image`, covering `rect`
/// = [x0, y0, x1, y1] of the image, 0..1) over the classic fill. `sig` identifies the parts the AI fill was made for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FillMode {
    #[default]
    None,
    Transparent,
    Classic,
    Ai,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fill {
    pub mode: FillMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sig: Option<String>,
}

/// Ranges of `Background` (`BG_LIMITS` in src/lib/background.ts; a test keeps them in step).
const BG_SCALE_PCT: [f64; 2] = [25.0, 400.0];
const BG_SHIFT_PCT: [f64; 2] = [-150.0, 150.0];

/// Placement of the background image: `scale` in percent of the size that just covers the view, `x` (right) and `y`
/// (down) in percent of the view's width and height, scaled along with the image.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Background {
    pub scale: f64,
    pub x: f64,
    pub y: f64,
}

impl Default for Background {
    fn default() -> Self {
        Self { scale: 100.0, x: 0.0, y: 0.0 }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rig {
    pub version: u32,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Engine::is_flat")]
    pub engine: Engine,
    /// Derived from the parts on save (full body iff arms or legs exist); stored for the UI.
    pub kind: Kind,
    pub image: Image,
    #[serde(default)]
    pub mask: Mask,
    #[serde(default)]
    pub parts: Vec<Part>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mouth: Option<Mouth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<Fill>,
    /// Settings of a 3D character from "Edit model" (expression choices, light, camera, colliders); absent = defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look3d: Option<crate::model3d::Look3d>,
    /// Where the global background image (`background.rs`) lies behind this character; absent = covers the view, centred.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<Background>,
    /// Epoch ms.
    pub created_at: u64,
    pub updated_at: u64,
}

pub fn derive_kind(parts: &[Part]) -> Kind {
    let limb = |r: Role| matches!(r, Role::ArmL | Role::ArmR | Role::LegL | Role::LegR);
    if parts.iter().any(|p| limb(p.role)) {
        Kind::Fullbody
    } else {
        Kind::Portrait
    }
}

/// Character ids: lowercase letters, digits and inner '-', as made by `packs::slug`. No dots, so no traversal.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_CHARS
        && id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        && !id.starts_with('-')
        && !id.ends_with('-')
}

fn check_id(id: &str) -> Result<(), String> {
    if valid_id(id) {
        Ok(())
    } else {
        Err("Invalid character id".into())
    }
}

/// Trimmed display name, 1-80 characters, no control characters.
pub fn clean_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > MAX_NAME_CHARS || n.chars().any(char::is_control) {
        return Err(format!("The name must be 1-{MAX_NAME_CHARS} characters without control characters"));
    }
    Ok(n.to_string())
}

fn check_points(what: &str, pts: &[Point], max: usize) -> Result<(), String> {
    if pts.len() > max {
        return Err(format!("{what}: more than {max} points"));
    }
    if pts.iter().flatten().any(|v| !v.is_finite() || !(0.0..=1.0).contains(v)) {
        return Err(format!("{what}: coordinates must be numbers from 0 to 1"));
    }
    Ok(())
}

/// `#rrggbb`.
fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn check_polygon(what: &str, pts: &[Point], max: usize) -> Result<(), String> {
    if pts.len() < 3 {
        return Err(format!("{what}: a polygon needs at least 3 points"));
    }
    check_points(what, pts, max)
}

/// Brings the 3D settings and the background placement into range (clamped, not refused: they come from the editor, a
/// hand-edited file or a package) and drops the 3D settings from a 2D character, which has no use for them.
fn tidy(r: &mut Rig) {
    if r.engine != Engine::Model {
        r.look3d = None;
    }
    if let Some(l) = &mut r.look3d {
        l.clamp();
    }
    if let Some(b) = &mut r.background {
        b.scale = b.scale.clamp(BG_SCALE_PCT[0], BG_SCALE_PCT[1]);
        b.x = b.x.clamp(BG_SHIFT_PCT[0], BG_SHIFT_PCT[1]);
        b.y = b.y.clamp(BG_SHIFT_PCT[0], BG_SHIFT_PCT[1]);
    }
}

/// Checks everything a loaded or saved rig must satisfy.
pub fn validate(r: &Rig) -> Result<(), String> {
    if r.version != VERSION {
        return Err(format!("Unsupported character format version {} (this Talkerbox reads version {VERSION})", r.version));
    }
    check_id(&r.id)?;
    clean_name(&r.name)?;
    if !IMAGE_FILES.contains(&r.image.file.as_str()) {
        return Err("Invalid image file name".into());
    }
    if r.image.width == 0 || r.image.height == 0 || r.image.width > MAX_SIDE || r.image.height > MAX_SIDE {
        return Err(format!("Image size must be 1-{MAX_SIDE} px per side"));
    }
    if !r.mask.points.is_empty() {
        check_polygon("Mask", &r.mask.points, MAX_MASK_POINTS)?;
    }
    if let Some(s) = &r.mask.smoothed {
        check_points("Smoothed mask", s, MAX_MASK_POINTS)?;
    }
    if [r.mask.smooth, r.mask.snap].into_iter().flatten().any(|v| !(0.0..=1.0).contains(&v)) {
        return Err("Mask smoothing and snapping must be from 0 to 1".into());
    }
    if r.parts.len() > MAX_PARTS {
        return Err(format!("More than {MAX_PARTS} parts"));
    }
    if r.parts.iter().filter(|p| p.role == Role::Soft).count() > MAX_SOFT_PARTS {
        return Err(format!("More than {MAX_SOFT_PARTS} soft parts"));
    }
    for (i, p) in r.parts.iter().enumerate() {
        if !valid_id(&p.id) {
            return Err(format!("Part {}: invalid id", i + 1));
        }
        if r.parts[..i].iter().any(|q| q.id == p.id) {
            return Err(format!("Part id '{}' is used twice", p.id));
        }
        check_polygon(&format!("Part '{}'", p.id), &p.polygon, MAX_POLYGON_POINTS)?;
        check_points(&format!("Part '{}' pivot", p.id), &[p.pivot], 1)?;
        if !(-1000..=1000).contains(&p.z) {
            return Err(format!("Part '{}': z must be from -1000 to 1000", p.id));
        }
        if !matches!(p.role, Role::Custom | Role::Soft) && r.parts[..i].iter().any(|q| q.role == p.role) {
            return Err(format!("Part '{}': only one part per role (except custom)", p.id));
        }
        if let Some(l) = &p.label {
            clean_name(l).map_err(|e| format!("Part '{}' label: {e}", p.id))?;
        }
        if p.lid.as_deref().is_some_and(|c| !valid_color(c)) {
            return Err(format!("Part '{}': eyelid colour must be #rrggbb", p.id));
        }
        if let Some(s) = &p.soft {
            if p.role != Role::Soft {
                return Err(format!("Part '{}': physics settings need the soft role", p.id));
            }
            if ![s.stiffness, s.damping, s.reach].iter().all(|v| (0.0..=1.0).contains(v)) || !(MIN_SEGMENTS..=MAX_SEGMENTS).contains(&s.segments) {
                return Err(format!("Part '{}': physics values out of range", p.id));
            }
        }
        if let Some(j) = p.joint {
            if !matches!(p.role, Role::ArmL | Role::ArmR | Role::LegL | Role::LegR) {
                return Err(format!("Part '{}': only arms and legs have an elbow or knee", p.id));
            }
            check_points(&format!("Part '{}' joint", p.id), &[j], 1)?;
        }
    }
    // Parents must exist and must not form a loop (a chain longer than the part count is one).
    for p in &r.parts {
        let mut cur = p.parent.as_deref();
        let mut steps = 0;
        while let Some(id) = cur {
            if steps >= r.parts.len() {
                return Err(format!("Part '{}': parent chain loops", p.id));
            }
            cur = r.parts.iter().find(|q| q.id == id).ok_or_else(|| format!("Part '{}': unknown parent '{id}'", p.id))?.parent.as_deref();
            steps += 1;
        }
    }
    if let Some(m) = &r.mouth {
        if m.states.len() > MAX_MOUTH_STATES {
            return Err(format!("More than {MAX_MOUTH_STATES} mouth states"));
        }
        for (i, s) in m.states.iter().enumerate() {
            if !valid_id(&s.id) || m.states[..i].iter().any(|q| q.id == s.id) {
                return Err(format!("Mouth state {}: invalid or duplicate id", i + 1));
            }
            check_polygon(&format!("Mouth state '{}'", s.id), &s.polygon, MAX_POLYGON_POINTS)?;
        }
        if let Some(p) = &m.interior {
            check_polygon("Open mouth shape", p, MAX_POLYGON_POINTS)?;
        }
        if m.color.as_deref().is_some_and(|c| !valid_color(c)) {
            return Err("Mouth colour must be #rrggbb".into());
        }
        match (&m.lip_upper, &m.lip_lower) {
            (Some(u), Some(l)) => {
                check_polygon("Upper lip", u, MAX_POLYGON_POINTS)?;
                check_polygon("Lower lip", l, MAX_POLYGON_POINTS)?;
            }
            (None, None) => {}
            _ => return Err("Define both lips or neither".into()),
        }
        if let Some(c) = &m.corners {
            check_points("Mouth corners", c, 2)?;
        }
        if m.warp.is_some_and(|w| !(0.0..=1.0).contains(&w)) {
            return Err("Face warp must be from 0 to 1".into());
        }
    }
    if let Some(f) = &r.fill {
        check_fill(f)?;
    }
    if r.engine == Engine::Model && (!r.mask.points.is_empty() || r.mask.smoothed.is_some() || !r.parts.is_empty() || r.mouth.is_some() || r.fill.is_some()) {
        return Err("A 3D character has no mask, parts, mouth or fill".into());
    }
    Ok(())
}

fn check_fill(f: &Fill) -> Result<(), String> {
    match (&f.image, &f.rect) {
        (None, None) => {}
        (Some(i), Some([x0, y0, x1, y1])) => {
            if i != FILL_FILE {
                return Err("Invalid fill image file name".into());
            }
            let ok = [x0, y0, x1, y1].iter().all(|v| v.is_finite() && (0.0..=1.0).contains(*v)) && x0 < x1 && y0 < y1;
            if !ok {
                return Err("Invalid fill area".into());
            }
        }
        _ => return Err("A fill image needs its area and the other way round".into()),
    }
    if f.sig.as_deref().is_some_and(|s| s.is_empty() || s.len() > 16 || !s.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err("Invalid fill signature".into());
    }
    Ok(())
}

/// Image format by magic bytes and its pixel size from the header: (file extension, width, height).
pub fn sniff_image(b: &[u8]) -> Result<(&'static str, u32, u32), String> {
    let be16 = |i: usize| b.get(i..i + 2).map(|s| u32::from(u16::from_be_bytes([s[0], s[1]])));
    let le16 = |i: usize| b.get(i..i + 2).map(|s| u32::from(u16::from_le_bytes([s[0], s[1]])));
    let le24 = |i: usize| b.get(i..i + 3).map(|s| u32::from_le_bytes([s[0], s[1], s[2], 0]));
    let dims = if b.starts_with(b"\x89PNG\r\n\x1a\n") && b.get(12..16) == Some(b"IHDR") {
        let be32 = |i: usize| b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]));
        be32(16).zip(be32(20)).map(|(w, h)| ("png", w, h))
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        // Walk the JPEG segments up to the first start-of-frame marker. EXIF orientations 5-8 (turned by 90 degrees)
        // swap the size, so it matches the upright bitmap the WebView decodes.
        let mut i = 2;
        let mut found = None;
        let mut swap = false;
        while let (Some(&0xFF), Some(&m)) = (b.get(i), b.get(i + 1)) {
            if m == 0xFF {
                i += 1;
            } else if matches!(m, 0x01 | 0xD0..=0xD9) {
                i += 2;
            } else if matches!(m, 0xC0..=0xCF) && !matches!(m, 0xC4 | 0xC8 | 0xCC) {
                found = be16(i + 5).zip(be16(i + 7)).map(|(h, w)| if swap { ("jpg", h, w) } else { ("jpg", w, h) });
                break;
            } else {
                let Some(len) = be16(i + 2) else { break };
                if m == 0xE1 {
                    let seg = b.get(i + 4..i + 2 + len as usize);
                    swap |= seg.and_then(exif_orientation).is_some_and(|o| (5..=8).contains(&o));
                }
                i += 2 + len as usize;
            }
        }
        found
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        match b.get(12..16) {
            Some(b"VP8 ") if b.get(23..26) == Some(&[0x9D, 0x01, 0x2A]) => {
                le16(26).zip(le16(28)).map(|(w, h)| ("webp", w & 0x3FFF, h & 0x3FFF))
            }
            Some(b"VP8L") if b.get(20) == Some(&0x2F) => b.get(21..25).map(|s| {
                let v = u32::from_le_bytes([s[0], s[1], s[2], s[3]]);
                ("webp", (v & 0x3FFF) + 1, ((v >> 14) & 0x3FFF) + 1)
            }),
            Some(b"VP8X") => le24(24).zip(le24(27)).map(|(w, h)| ("webp", w + 1, h + 1)),
            _ => None,
        }
    } else {
        return Err("Only PNG, JPEG and WebP images are supported".into());
    };
    let (ext, w, h) = dims.ok_or("The image file is damaged (no readable size)")?;
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return Err(format!("The image is {w} x {h} px; at most {MAX_SIDE} px per side is supported"));
    }
    Ok((ext, w, h))
}

/// Orientation tag (0x0112) in IFD0 of an APP1 payload (`Exif\0\0` + TIFF), if present.
fn exif_orientation(seg: &[u8]) -> Option<u16> {
    let t = seg.strip_prefix(b"Exif\0\0")?;
    let le = match t.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let rd = |i: usize, n: usize| {
        let s = t.get(i..i + n)?;
        Some(if le { s.iter().rev().fold(0u32, |a, &b| a << 8 | u32::from(b)) } else { s.iter().fold(0u32, |a, &b| a << 8 | u32::from(b)) })
    };
    let ifd = rd(4, 4)? as usize;
    let count = rd(ifd, 2)? as usize;
    let entry = (0..count).map(|k| ifd + 2 + k * 12).find(|&e| rd(e, 2) == Some(0x0112))?;
    rd(entry + 8, 2).map(|v| v as u16)
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn read_rig(dir: &Path) -> Result<Rig, String> {
    let f = dir.join(RIG_FILE);
    let len = std::fs::metadata(&f).map_err(|_| "No such character")?.len();
    if len > MAX_RIG_BYTES {
        return Err("rig.json is too large".into());
    }
    let bytes = std::fs::read(&f).map_err(|e| format!("{}: {e}", f.display()))?;
    let mut rig: Rig = serde_json::from_slice(&bytes).map_err(|e| format!("rig.json is invalid: {e}"))?;
    tidy(&mut rig);
    validate(&rig)?;
    Ok(rig)
}

fn write_rig(dir: &Path, rig: &Rig) -> Result<(), String> {
    validate(rig)?;
    crate::config::write_atomic(&dir.join(RIG_FILE), &serde_json::to_vec_pretty(rig).map_err(|e| e.to_string())?)
}

pub fn load(root: &Path, id: &str) -> Result<Rig, String> {
    check_id(id)?;
    let rig = read_rig(&root.join(id))?;
    if rig.id != id {
        return Err("rig.json does not belong to its folder".into());
    }
    Ok(rig)
}

/// Valid characters, sorted by name (case-insensitive), then id. Unreadable folders are skipped.
pub fn list(root: &Path) -> Vec<Rig> {
    let mut v: Vec<Rig> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| load(root, e.file_name().to_str()?).ok())
        .collect();
    v.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    v
}

/// The bytes of a PNG, JPEG or WebP file within `MAX_IMAGE_BYTES` and `MAX_SIDE`, with its extension and pixel size.
pub fn read_image(src: &Path) -> Result<(Vec<u8>, &'static str, u32, u32), String> {
    let len = std::fs::metadata(src).map_err(|e| format!("{}: {e}", src.display()))?.len();
    if len > MAX_IMAGE_BYTES {
        return Err(format!("The image is larger than {} MB", MAX_IMAGE_BYTES / 1024 / 1024));
    }
    let bytes = std::fs::read(src).map_err(|e| format!("{}: {e}", src.display()))?;
    let (ext, width, height) = sniff_image(&bytes)?;
    Ok((bytes, ext, width, height))
}

/// Copies an image into a new character folder. The folder is filled under a temporary name (not a valid id,
/// so `list` ignores it) and renamed at the end, so a failed import leaves nothing behind.
pub fn import(root: &Path, src: &Path) -> Result<Rig, String> {
    let (bytes, ext, width, height) = read_image(src)?;
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let name = clean_name(&stem.chars().take(MAX_NAME_CHARS).collect::<String>()).unwrap_or_else(|_| "Character".into());
    std::fs::create_dir_all(root).map_err(|e| format!("{}: {e}", root.display()))?;
    let id = crate::packs::unique_id(&name, |c| root.join(c).exists());
    let now = now_ms();
    let rig = Rig {
        version: VERSION,
        id,
        name,
        engine: Engine::Flat,
        kind: Kind::Portrait,
        image: Image { file: format!("image.{ext}"), width, height },
        mask: Mask::default(),
        parts: Vec::new(),
        mouth: None,
        fill: None,
        look3d: None,
        background: None,
        created_at: now,
        updated_at: now,
    };
    store_new(root, &rig, &[(&rig.image.file, &bytes)])?;
    Ok(rig)
}

/// Writes a new character folder: filled under a temporary name (not a valid id, so `list` ignores it) and renamed
/// at the end, so a failed import leaves nothing behind.
fn store_new(root: &Path, rig: &Rig, files: &[(&str, &[u8])]) -> Result<(), String> {
    let tmp = root.join(format!(".import-{}", rig.id));
    let _ = std::fs::remove_dir_all(&tmp);
    let result = (|| {
        std::fs::create_dir_all(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
        for (name, bytes) in files {
            std::fs::write(tmp.join(name), bytes).map_err(|e| format!("Cannot copy {name}: {e}"))?;
        }
        write_rig(&tmp, rig)?;
        std::fs::rename(&tmp, root.join(&rig.id)).map_err(|e| format!("Cannot store the character: {e}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    result
}

/// A 3D character's rig: no parts, the model's thumbnail (or a placeholder) as its image.
fn model_rig(name: String, thumbnail: Option<&[u8]>, now: u64) -> Result<(Rig, Vec<u8>), String> {
    let image = thumbnail.map_or_else(|| crate::model3d::PLACEHOLDER_PNG.to_vec(), <[u8]>::to_vec);
    let (ext, width, height) = sniff_image(&image)?;
    let rig = Rig {
        version: VERSION,
        id: String::new(),
        name,
        engine: Engine::Model,
        kind: Kind::Portrait,
        image: Image { file: format!("image.{ext}"), width, height },
        mask: Mask::default(),
        parts: Vec::new(),
        mouth: None,
        fill: None,
        look3d: None,
        background: None,
        created_at: now,
        updated_at: now,
    };
    Ok((rig, image))
}

/// What a model import gave: a new 3D character, or an FBX model that the main window converts first (fbx.rs).
#[derive(Debug)]
pub enum Imported {
    Rig(Box<Rig>),
    Fbx(Box<crate::fbx::Prepared>),
    /// A Blender file (its path and file name), converted by Blender in `avatar_import_model` (blend.rs).
    Blend(PathBuf, String),
}

#[cfg(test)]
impl Imported {
    fn rig(self) -> Rig {
        match self {
            Imported::Rig(r) => *r,
            Imported::Fbx(_) | Imported::Blend(..) => panic!("an FBX or Blender model is not stored before its conversion"),
        }
    }
}

/// Copies a VRM or plain glTF model into a new 3D character (`store_model`); an MMD model (a `.pmx` file with its
/// textures, or a `.zip` holding one) is converted into a glTF model first (pmx.rs) and stored as `mmd.glb`. An FBX
/// model (an `.fbx` file or a `.zip` holding one) is checked and its textures read (`fbx::prepare`); the main window
/// converts it and `avatar_fbx_finish` stores it as `fbx.glb`. A Blender file is converted by Blender (`store_blend`).
pub fn import_model(root: &Path, src: &Path) -> Result<Imported, String> {
    Ok(match model_source(src)? {
        Source::Glb(bytes, file_name) => Imported::Rig(Box::new(store_model(root, &bytes, &file_name)?)),
        Source::Fbx(p) => Imported::Fbx(Box::new(p)),
        Source::Blend(name) => Imported::Blend(src.to_path_buf(), name),
    })
}

/// Stores a glTF model as a new 3D character (`model.vrm`, `model.glb`, `mmd.glb` or `fbx.glb`, `model3d.json`, the
/// thumbnail or a placeholder as the image). The model is checked by `model3d::parse`; its name is the model's own
/// name, else the file name.
fn store_model(root: &Path, bytes: &[u8], file_name: &str) -> Result<Rig, String> {
    use crate::model3d;
    let parsed = model3d::parse(bytes, file_name)?;
    let stem = Path::new(file_name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let name = [parsed.manifest.meta.name.clone().unwrap_or_default(), stem]
        .iter()
        .find_map(|n| clean_name(&n.chars().take(MAX_NAME_CHARS).collect::<String>()).ok())
        .unwrap_or_else(|| "Character".into());
    let (mut rig, image) = model_rig(name, parsed.thumbnail, now_ms())?;
    std::fs::create_dir_all(root).map_err(|e| format!("{}: {e}", root.display()))?;
    rig.id = crate::packs::unique_id(&rig.name, |c| root.join(c).exists());
    let manifest = serde_json::to_vec_pretty(&parsed.manifest).map_err(|e| e.to_string())?;
    store_new(root, &rig, &[(&rig.image.file, &image), (model3d::MANIFEST_FILE, &manifest), (&parsed.manifest.file, bytes)])?;
    Ok(rig)
}

/// A model file as it is read: glTF bytes with the file name to show, or a prepared FBX model.
enum Source {
    Glb(Vec<u8>, String),
    Fbx(crate::fbx::Prepared),
    Blend(String),
}

/// The model at `src`, told by the content: a zip holds an MMD or FBX model, a PMX file is converted with its textures
/// from its folder, an FBX file is prepared with them, the older MMD formats get a clear refusal, and anything else is
/// read as it is (a VRM or glTF model, or refused by `model3d::parse`).
fn model_source(src: &Path) -> Result<Source, String> {
    use std::io::Read;
    let file_name = src.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut head = Vec::new();
    std::fs::File::open(src).and_then(|f| f.take(32).read_to_end(&mut head)).map_err(|e| format!("Cannot read the model: {e}"))?;
    if head.starts_with(b"PK\x03\x04") {
        let mut z = crate::pmx::Zipped::open(src)?;
        let (bytes, name, fbx) = (std::mem::take(&mut z.bytes), z.name.clone(), z.fbx);
        let fetch = &mut |c: &[String], left: u64| z.fetch(c, left);
        return Ok(if fbx { Source::Fbx(crate::fbx::prepare(bytes, name, fetch)?) } else { Source::Glb(crate::pmx::convert(&bytes, fetch)?, name) });
    }
    if let Some(why) = crate::pmx::not_pmx(&head) {
        return Err(why.into());
    }
    if crate::blend::sniff(&head, &file_name)? {
        return Ok(Source::Blend(file_name));
    }
    let bytes = read_model(src)?;
    if head.starts_with(b"PMX ") {
        return Ok(Source::Glb(crate::pmx::from_folder(&bytes, src)?, file_name));
    }
    if crate::fbx::sniff(&head) {
        return Ok(Source::Fbx(crate::fbx::prepare(bytes, file_name, &mut *crate::pmx::folder_fetch(src)?)?));
    }
    Ok(Source::Glb(bytes, file_name))
}

/// Converts a Blender file with Blender at `exe` (blend.rs) and stores it as `blend.glb`; a model without a skin gets
/// the Blender-specific message. `bake`: see `blend::convert`.
pub fn store_blend(root: &Path, exe: &Path, src: &Path, file_name: &str, bake: bool, track: &dyn Fn(&std::process::Child)) -> Result<Rig, String> {
    let glb = crate::blend::convert(exe, src, bake, crate::blend::TIMEOUT, track)?;
    store_model(root, &glb, file_name).map_err(crate::blend::explain)
}

/// Licence data and statistics of a 3D character.
pub fn model_info(root: &Path, id: &str) -> Result<crate::model3d::Manifest, String> {
    if load(root, id)?.engine != Engine::Model {
        return Err("This character has no 3D model".into());
    }
    crate::model3d::read_manifest(&root.join(id))
}

/// Held while a stored rig is read, changed and written again, so that two commands at once cannot undo each other.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn writing() -> std::sync::MutexGuard<'static, ()> {
    WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Saves edits to an existing character. Id, image and creation time always come from the stored rig;
/// the kind is re-derived from the parts.
pub fn save(root: &Path, rig: Rig) -> Result<Rig, String> {
    let _one = writing();
    save_locked(root, rig)
}

fn save_locked(root: &Path, mut rig: Rig) -> Result<Rig, String> {
    let old = load(root, &rig.id)?;
    rig.name = clean_name(&rig.name)?;
    rig.image = old.image;
    rig.engine = old.engine;
    rig.created_at = old.created_at;
    rig.updated_at = now_ms().max(old.updated_at);
    rig.kind = derive_kind(&rig.parts);
    tidy(&mut rig);
    let dir = root.join(&rig.id);
    let uses_fill = rig.fill.as_ref().is_some_and(|f| f.image.is_some());
    if uses_fill && !dir.join(FILL_FILE).is_file() {
        return Err("The AI fill image is missing; generate it again".into());
    }
    write_rig(&dir, &rig)?;
    if !uses_fill {
        let _ = std::fs::remove_file(dir.join(FILL_FILE)); // no longer referenced
    }
    Ok(rig)
}

/// A rendered preview of a 3D character (`save_thumbnail`): PNG, at most this many bytes and pixels per side.
pub const MAX_THUMBNAIL_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_THUMBNAIL_SIDE: u32 = 1024;

/// Stores a preview the main window rendered of a 3D character as its image (`image.png`, replacing the placeholder
/// or the model's own thumbnail) and marks it in `model3d.json`, so the list and a `.tbavatar` export carry it.
pub fn save_thumbnail(root: &Path, id: &str, png: &[u8]) -> Result<Rig, String> {
    let _one = writing();
    let mut rig = load(root, id)?;
    if rig.engine != Engine::Model {
        return Err("This character has no 3D model".into());
    }
    if png.len() > MAX_THUMBNAIL_BYTES {
        return Err("The preview image is too large".into());
    }
    let (ext, width, height) = sniff_image(png)?;
    if ext != "png" {
        return Err("The preview image must be a PNG".into());
    }
    if width > MAX_THUMBNAIL_SIDE || height > MAX_THUMBNAIL_SIDE {
        return Err(format!("The preview image may be at most {MAX_THUMBNAIL_SIDE} px per side"));
    }
    let dir = root.join(id);
    let mut manifest = crate::model3d::read_manifest(&dir)?;
    let file = "image.png";
    crate::config::write_atomic(&dir.join(file), png)?;
    let old = std::mem::replace(&mut rig.image, Image { file: file.into(), width, height });
    rig.updated_at = now_ms().max(rig.updated_at + 1);
    write_rig(&dir, &rig)?;
    if old.file != file {
        let _ = std::fs::remove_file(dir.join(&old.file)); // the model's own JPEG or WebP thumbnail
    }
    manifest.thumbnail = true;
    let json = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    crate::config::write_atomic(&dir.join(crate::model3d::MANIFEST_FILE), &json)?;
    Ok(rig)
}

/// Stores the AI fill image of a character (`fill.png`, written atomically). PNG only, same limits as the image.
pub fn save_fill(root: &Path, id: &str, png: &[u8]) -> Result<(), String> {
    load(root, id)?;
    if png.len() as u64 > MAX_IMAGE_BYTES {
        return Err("The fill image is too large".into());
    }
    if sniff_image(png)?.0 != "png" {
        return Err("The fill image must be a PNG".into());
    }
    crate::config::write_atomic(&root.join(id).join(FILL_FILE), png)
}

/// The stored AI fill image of a character.
pub fn fill(root: &Path, id: &str) -> Result<Vec<u8>, String> {
    let rig = load(root, id)?;
    if !rig.fill.is_some_and(|f| f.image.is_some()) {
        return Err("This character has no AI fill".into());
    }
    std::fs::read(root.join(id).join(FILL_FILE)).map_err(|e| format!("Cannot read the fill image: {e}"))
}

pub fn rename(root: &Path, id: &str, name: &str) -> Result<Rig, String> {
    let _one = writing();
    let rig = load(root, id)?;
    save_locked(root, Rig { name: name.to_string(), ..rig })
}

pub fn delete(root: &Path, id: &str) -> Result<(), String> {
    check_id(id)?;
    let _one = writing();
    let dir = root.join(id);
    if !dir.join(RIG_FILE).is_file() {
        return Err("No such character".into());
    }
    std::fs::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))
}

/// The model file of a 3D character, for the 3D view: the file its manifest names (`model.vrm`, `model.glb` or
/// `mmd.glb`, nothing else), only for a character with the 3D engine, at most `MAX_MODEL_BYTES` (checked at import; checked again, as the
/// folder can be edited by hand).
pub fn model(root: &Path, id: &str) -> Result<Vec<u8>, String> {
    let dir = root.join(id);
    read_model(&dir.join(model_info(root, id)?.file))
}

/// A model file, at most `MAX_MODEL_BYTES`: the size is checked before anything is allocated, and the read stops
/// after the limit, so a file that grows in between cannot make it allocate more.
fn read_model(f: &Path) -> Result<Vec<u8>, String> {
    use crate::model3d::MAX_MODEL_BYTES;
    use std::io::Read;
    let err = |e: std::io::Error| format!("Cannot read the model: {e}");
    let too_large = || format!("The model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024);
    let file = std::fs::File::open(f).map_err(err)?;
    let len = file.metadata().map_err(err)?.len();
    if len > MAX_MODEL_BYTES {
        return Err(too_large());
    }
    let mut buf = Vec::with_capacity(len as usize);
    file.take(MAX_MODEL_BYTES + 1).read_to_end(&mut buf).map_err(err)?;
    if buf.len() as u64 > MAX_MODEL_BYTES {
        return Err(too_large());
    }
    Ok(buf)
}

pub fn image(root: &Path, id: &str) -> Result<Vec<u8>, String> {
    let rig = load(root, id)?;
    std::fs::read(root.join(id).join(&rig.image.file)).map_err(|e| format!("Cannot read the character image: {e}"))
}

// ---------- export and import of a whole character ----------

/// An exported character (`.tbavatar`) is a zip with `rig.json`, the image and, with an AI fill, `fill.png`; a 3D
/// character has `model3d.json` and `model.vrm`, `model.glb` or `mmd.glb` instead of the fill. Larger packages are refused before they are
/// opened: two images, the rig and a little zip overhead, or for 3D the model, its manifest, the image and the rig.
const MAX_PACKAGE_BYTES: u64 = 2 * MAX_IMAGE_BYTES + MAX_RIG_BYTES + 64 * 1024;
const MAX_PACKAGE_3D_BYTES: u64 = crate::model3d::MAX_MODEL_BYTES + crate::model3d::MAX_MANIFEST_BYTES + MAX_IMAGE_BYTES + MAX_RIG_BYTES + 64 * 1024;

/// Returned by `export_bytes` when a 3D model's licence does not clearly allow redistribution and the user has not
/// confirmed the export; the UI shows the licence and asks before it exports with `acknowledged_rights`.
pub const RIGHTS_NOT_CONFIRMED: &str = "The model's licence does not allow redistribution, or does not say; confirm the licence to export it";

/// The character `id` as a package written to `w`: rig, image and AI fill (2D) or model and manifest (3D) in one zip.
/// Each file is streamed from the character folder, so a 200 MB model is never held in memory.
fn export_to<W: std::io::Write + std::io::Seek>(root: &Path, id: &str, acknowledged_rights: bool, w: W) -> Result<W, String> {
    let rig = load(root, id)?;
    let dir = root.join(id);
    let manifest = if rig.engine == Engine::Model { Some(crate::model3d::read_manifest(&dir)?) } else { None };
    if manifest.as_ref().is_some_and(|m| m.meta.allow_redistribution != crate::model3d::Allow::Yes) && !acknowledged_rights {
        return Err(RIGHTS_NOT_CONFIRMED.into());
    }
    let mut z = zip::ZipWriter::new(w);
    let packed = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    // The images and the model are compressed already (or not worth it).
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut add = |name: &str, o| {
        let mut f = std::fs::File::open(dir.join(name)).map_err(|e| format!("Cannot read {name}: {e}"))?;
        z.start_file(name, o).map_err(|e| format!("Cannot pack {name}: {e}"))?;
        std::io::copy(&mut f, &mut z).map(drop).map_err(|e| format!("Cannot pack {name}: {e}"))
    };
    add(RIG_FILE, packed)?;
    add(&rig.image.file, stored)?;
    if rig.fill.as_ref().is_some_and(|f| f.image.is_some()) {
        add(FILL_FILE, stored)?;
    }
    if let Some(m) = &manifest {
        add(crate::model3d::MANIFEST_FILE, packed)?;
        add(&m.file, stored)?;
    }
    z.finish().map_err(|e| format!("Cannot pack the character: {e}"))
}

#[cfg(test)]
pub fn export_bytes(root: &Path, id: &str, acknowledged_rights: bool) -> Result<Vec<u8>, String> {
    export_to(root, id, acknowledged_rights, std::io::Cursor::new(Vec::new())).map(std::io::Cursor::into_inner)
}

/// Writes the package to a temporary file next to `path` and renames it over `path` at the end (like
/// `config::write_atomic`), so a failed export never leaves a half package under the chosen name.
pub fn export_file(root: &Path, id: &str, acknowledged_rights: bool, path: &Path) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let err = |e: std::io::Error| format!("Cannot write {}: {e}", path.display());
    let result = (|| {
        let f = export_to(root, id, acknowledged_rights, std::io::BufWriter::new(std::fs::File::create(&tmp).map_err(err)?))?;
        f.into_inner().map_err(|e| err(e.into_error()))?.sync_all().map_err(err)?;
        std::fs::rename(&tmp, path).map_err(err)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// One file of a package, at most `max` bytes however large the archive claims it is.
fn package_entry<R: std::io::Read + std::io::Seek>(z: &mut zip::ZipArchive<R>, name: &str, max: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let f = z.by_name(name).map_err(|_| format!("The file is not a Talkerbox character: {name} is missing"))?;
    if f.size() > max {
        return Err(format!("{name} is too large"));
    }
    let mut buf = Vec::new();
    f.take(max + 1).read_to_end(&mut buf).map_err(|e| format!("Cannot read {name}: {e}"))?;
    if buf.len() as u64 > max {
        return Err(format!("{name} is too large"));
    }
    Ok(buf)
}

/// Adds a character from a package as a new one (new id, so nothing existing is overwritten). Only the known files
/// are read, by name; the rig and the images are checked like any other character. Like `import`, it is filled
/// under a temporary name and renamed at the end.
pub fn import_package(root: &Path, src: &Path) -> Result<Rig, String> {
    let len = std::fs::metadata(src).map_err(|e| format!("{}: {e}", src.display()))?.len();
    let too_large = || "The file is too large for a character".to_string();
    if len > MAX_PACKAGE_3D_BYTES {
        return Err(too_large());
    }
    let f = std::fs::File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
    let mut z = zip::ZipArchive::new(f).map_err(|_| "The file is not a Talkerbox character".to_string())?;
    let mut rig: Rig = serde_json::from_slice(&package_entry(&mut z, RIG_FILE, MAX_RIG_BYTES)?).map_err(|e| format!("rig.json is invalid: {e}"))?;
    tidy(&mut rig);
    validate(&rig)?;
    if rig.engine == Engine::Flat && len > MAX_PACKAGE_BYTES {
        return Err(too_large());
    }
    let image = package_entry(&mut z, &rig.image.file, MAX_IMAGE_BYTES)?;
    let (ext, width, height) = sniff_image(&image)?;
    if rig.image.file != format!("image.{ext}") || (rig.image.width, rig.image.height) != (width, height) {
        return Err("The image does not match the character data".into());
    }
    let fill = if rig.fill.as_ref().is_some_and(|f| f.image.is_some()) {
        let bytes = package_entry(&mut z, FILL_FILE, MAX_IMAGE_BYTES)?;
        if sniff_image(&bytes)?.0 != "png" {
            return Err("The fill image must be a PNG".into());
        }
        Some(bytes)
    } else {
        None
    };
    // A 3D model is checked like a fresh import; its manifest is made again from the model, only the original file
    // name is taken from the packaged one.
    let model = if rig.engine == Engine::Model {
        use crate::model3d;
        let packaged = package_entry(&mut z, model3d::MANIFEST_FILE, model3d::MAX_MANIFEST_BYTES)?;
        let original = serde_json::from_slice::<model3d::Manifest>(&packaged).map(|m| m.original_name).unwrap_or_else(|_| "model".into());
        // The entry name only finds the file; the model is stored under the name its content calls for.
        let entry = model3d::MODEL_FILES.into_iter().find(|n| z.index_for_name(n).is_some()).unwrap_or(model3d::MODEL_FILES[0]);
        let bytes = package_entry(&mut z, entry, model3d::MAX_MODEL_BYTES)?;
        let parsed = model3d::parse(&bytes, &original)?.manifest;
        let manifest = serde_json::to_vec_pretty(&parsed).map_err(|e| e.to_string())?;
        Some((manifest, parsed.file, bytes))
    } else {
        None
    };
    std::fs::create_dir_all(root).map_err(|e| format!("{}: {e}", root.display()))?;
    rig.id = crate::packs::unique_id(&rig.name, |c| root.join(c).exists());
    rig.updated_at = now_ms();
    let mut files: Vec<(&str, &[u8])> = vec![(&rig.image.file, &image)];
    if let Some(b) = &fill {
        files.push((FILL_FILE, b));
    }
    if let Some((manifest, file, bytes)) = &model {
        files.push((crate::model3d::MANIFEST_FILE, manifest));
        files.push((file, bytes));
    }
    store_new(root, &rig, &files)?;
    Ok(rig)
}

// ---------- commands ----------

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("avatars"))
}

#[tauri::command(async)]
pub fn avatar_list(app: AppHandle) -> Result<Vec<Rig>, String> {
    Ok(list(&root(&app)?))
}

/// `path` is the file the user picked in the open dialog; only its bytes are used (type checked by magic bytes).
#[tauri::command]
pub async fn avatar_import_image(app: AppHandle, path: String) -> Result<Rig, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || import(&root, Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// What `avatar_import_model` gives the UI: the new character, or `{ fbx: <file name> }` when an FBX model waits for its
/// conversion in the main window (`avatar_fbx_source`, then `avatar_fbx_finish`).
#[derive(Serialize)]
#[serde(untagged)]
pub enum Started {
    Rig(Box<Rig>),
    Fbx { fbx: String },
}

/// The FBX model between `avatar_import_model` and `avatar_fbx_finish`. The UI imports one file at a time; a new import
/// replaces one that was not finished.
static FBX_PENDING: std::sync::Mutex<Option<crate::fbx::Prepared>> = std::sync::Mutex::new(None);
const NO_FBX: &str = "No FBX import is in progress";

fn fbx_pending() -> std::sync::MutexGuard<'static, Option<crate::fbx::Prepared>> {
    FBX_PENDING.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `path` is the model the user picked or dropped; only its bytes are used (checked by `model3d::parse`).
#[tauri::command]
pub async fn avatar_import_model(app: AppHandle, path: String) -> Result<Started, String> {
    let root = root(&app)?;
    let settings = crate::config::load(&app);
    let imported = tauri::async_runtime::spawn_blocking(move || {
        let imported = import_model(&root, Path::new(&path))?;
        let Imported::Blend(src, name) = imported else { return Ok(imported) };
        let exe = crate::blend::find_on_system(settings.blender_path.as_deref().map(Path::new)).ok_or(crate::blend::NO_BLENDER)?;
        // Assigned to the app's job object: Blender is killed with Talkerbox.
        let track = |c: &std::process::Child| tauri::Manager::state::<crate::AppState>(&app).track(c);
        store_blend(&root, &exe, &src, &name, settings.blender_bake, &track).map(|r| Imported::Rig(Box::new(r)))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(match imported {
        Imported::Rig(rig) => Started::Rig(rig),
        Imported::Blend(..) => unreachable!("converted above"),
        Imported::Fbx(p) => {
            let fbx = p.name.clone();
            *fbx_pending() = Some(*p);
            Started::Fbx { fbx }
        }
    })
}

/// The checked FBX file of the pending import, once, for the conversion in the main window (src/lib/fbxConvert.ts).
#[tauri::command]
pub fn avatar_fbx_source() -> Result<Response, String> {
    let bytes = fbx_pending().as_mut().map(|p| std::mem::take(&mut p.fbx)).filter(|b| !b.is_empty()).ok_or(NO_FBX)?;
    Ok(Response::new(bytes))
}

/// Stores the pending FBX import (raw body: the converted model as binary glTF) with its textures and metadata as a new
/// character; an empty body cancels it.
#[tauri::command]
pub async fn avatar_fbx_finish(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Rig, String> {
    let tauri::ipc::InvokeBody::Raw(glb) = request.body() else {
        return Err("Expected raw glTF bytes".into());
    };
    let p = fbx_pending().take().ok_or(NO_FBX)?;
    if glb.is_empty() {
        return Err("The FBX import was cancelled".into());
    }
    let (root, glb) = (root(&app)?, glb.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let name = p.name.clone();
        store_model(&root, &crate::fbx::finish(p, &glb)?, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Licence data and statistics of a 3D character (`model3d.json`).
#[tauri::command(async)]
pub fn avatar_model_info(app: AppHandle, id: String) -> Result<crate::model3d::Manifest, String> {
    model_info(&root(&app)?, &id)
}

#[tauri::command(async)]
pub fn avatar_load(app: AppHandle, id: String) -> Result<Rig, String> {
    load(&root(&app)?, &id)
}

#[tauri::command(async)]
pub fn avatar_save(app: AppHandle, rig: Rig) -> Result<Rig, String> {
    save(&root(&app)?, rig)
}

#[tauri::command(async)]
pub fn avatar_rename(app: AppHandle, id: String, name: String) -> Result<Rig, String> {
    rename(&root(&app)?, &id, &name)
}

#[tauri::command(async)]
pub fn avatar_delete(app: AppHandle, id: String) -> Result<(), String> {
    delete(&root(&app)?, &id)
}

/// Writes the character as a package to `path` (picked in the save dialog). `acknowledged_rights`: the user confirmed
/// the licence of a 3D model that does not clearly allow redistribution (see `RIGHTS_NOT_CONFIRMED`).
#[tauri::command]
pub async fn avatar_export(app: AppHandle, id: String, path: String, acknowledged_rights: bool) -> Result<(), String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || export_file(&root, &id, acknowledged_rights, Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// Adds the character in the package at `path` (picked in the open dialog) as a new one.
#[tauri::command]
pub async fn avatar_import_package(app: AppHandle, path: String) -> Result<Rig, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || import_package(&root, Path::new(&path))).await.map_err(|e| e.to_string())?
}

/// Raw image bytes of a character (shown as a blob URL in the UI and the avatar window).
#[tauri::command]
pub async fn avatar_image(app: AppHandle, id: String) -> Result<Response, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || image(&root, &id)).await.map_err(|e| e.to_string())?.map(Response::new)
}

/// Raw PNG bytes of the character's AI fill (the avatar window draws it under moved parts).
#[tauri::command]
pub async fn avatar_fill(app: AppHandle, id: String) -> Result<Response, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || fill(&root, &id)).await.map_err(|e| e.to_string())?.map(Response::new)
}

/// Raw bytes of a 3D character's model (`model.vrm`, `model.glb` or `mmd.glb`, up to 200 MB) for the 3D view; no JSON encoding.
#[tauri::command]
pub async fn avatar_model(app: AppHandle, id: String) -> Result<Response, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || model(&root, &id)).await.map_err(|e| e.to_string())?.map(Response::new)
}

/// Stores the AI fill (raw body: PNG bytes; header `x-id`). The editor calls it right before saving the rig.
#[tauri::command]
pub async fn avatar_save_fill(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("Expected raw PNG bytes".into());
    };
    let id = request.headers().get("x-id").and_then(|v| v.to_str().ok()).ok_or("Missing header x-id")?.to_string();
    let (root, png) = (root(&app)?, png.clone());
    tauri::async_runtime::spawn_blocking(move || save_fill(&root, &id, &png)).await.map_err(|e| e.to_string())?
}

/// Stores a rendered preview of a 3D character as its image (raw body: PNG bytes; header `x-id`); returns the rig.
#[tauri::command]
pub async fn avatar_set_thumbnail(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Rig, String> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("Expected raw PNG bytes".into());
    };
    let id = request.headers().get("x-id").and_then(|v| v.to_str().ok()).ok_or("Missing header x-id")?.to_string();
    let (root, png) = (root(&app)?, png.clone());
    tauri::async_runtime::spawn_blocking(move || save_thumbnail(&root, &id, &png)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Where a VRM model is stored.
    const MODEL_FILE: &str = crate::model3d::MODEL_FILES[0];

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b.extend([8, 6, 0, 0, 0]);
        b
    }

    fn tmp_root(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("talkerbox-rig-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn import_png(root: &Path, file: &str, w: u32, h: u32) -> Rig {
        let src = root.join(file);
        std::fs::write(&src, png(w, h)).unwrap();
        import(&root.join("avatars"), &src).unwrap()
    }

    fn part(id: &str, role: Role) -> Part {
        Part { id: id.into(), role, polygon: vec![[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], pivot: [0.15, 0.15], z: 0, parent: None, label: None, lid: None, soft: None, joint: None }
    }

    #[test]
    fn sniffs_png_jpeg_webp() {
        assert_eq!(sniff_image(&png(640, 480)).unwrap(), ("png", 640, 480));
        // SOI, APP0 (len 4), SOF0 with height 300, width 200.
        let jpg = [0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xC0, 0, 17, 8, 0x01, 0x2C, 0, 0xC8, 3];
        assert_eq!(sniff_image(&jpg).unwrap(), ("jpg", 200, 300));
        let mut vp8x = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
        vp8x.extend([0x7F, 0x02, 0, 0xDF, 0x01, 0]); // 640 x 480 stored minus one
        assert_eq!(sniff_image(&vp8x).unwrap(), ("webp", 640, 480));
        let mut vp8 = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a".to_vec();
        vp8.extend(100u16.to_le_bytes());
        vp8.extend(50u16.to_le_bytes());
        assert_eq!(sniff_image(&vp8).unwrap(), ("webp", 100, 50));
        let mut vp8l = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        vp8l.extend((99u32 | (49 << 14)).to_le_bytes());
        assert_eq!(sniff_image(&vp8l).unwrap(), ("webp", 100, 50));
    }

    #[test]
    fn rejects_bad_images() {
        assert!(sniff_image(b"GIF89a....").is_err());
        assert!(sniff_image(b"<svg xmlns=...").is_err());
        assert!(sniff_image(&png(640, 480)[..20]).is_err());
        assert!(sniff_image(&png(0, 10)).is_err());
        assert!(sniff_image(&png(MAX_SIDE + 1, 10)).is_err());
        assert!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 4]).is_err());
    }

    /// SOI, APP1 Exif with one orientation entry in IFD0, SOF0 with height 300 and width 200.
    fn exif_jpeg(orientation: u16, big_endian: bool) -> Vec<u8> {
        let b16 = |v: u16| if big_endian { v.to_be_bytes() } else { v.to_le_bytes() };
        let b32 = |v: u32| if big_endian { v.to_be_bytes() } else { v.to_le_bytes() };
        let mut p = b"Exif\0\0".to_vec();
        p.extend(if big_endian { b"MM\0*" } else { b"II*\0" });
        p.extend(b32(8));
        p.extend(b16(1));
        p.extend(b16(0x0112));
        p.extend(b16(3));
        p.extend(b32(1));
        p.extend(b16(orientation));
        p.extend([0; 6]);
        let mut b = vec![0xFF, 0xD8, 0xFF, 0xE1];
        b.extend(u16::try_from(p.len() + 2).unwrap().to_be_bytes());
        b.extend(p);
        b.extend([0xFF, 0xC0, 0, 17, 8, 0x01, 0x2C, 0, 0xC8, 3]);
        b
    }

    #[test]
    fn jpeg_exif_rotation_swaps_size() {
        for be in [false, true] {
            for o in 1..=4 {
                assert_eq!(sniff_image(&exif_jpeg(o, be)).unwrap(), ("jpg", 200, 300), "orientation {o}");
            }
            for o in 5..=8 {
                assert_eq!(sniff_image(&exif_jpeg(o, be)).unwrap(), ("jpg", 300, 200), "orientation {o}");
            }
        }
        // Truncated or foreign APP1 payloads are ignored.
        assert_eq!(exif_orientation(b"Exif\0\0II*\0\xff\0\0\0"), None);
        assert_eq!(exif_orientation(b"http://ns.adobe.com/xap/1.0/\0"), None);
        assert_eq!(exif_orientation(&exif_jpeg(6, false)[6..]), Some(6));
    }

    #[test]
    fn ids_are_sanitised() {
        assert!(valid_id("anna") && valid_id("anna-2") && valid_id("x1"));
        for bad in ["", "..", "../x", "a/b", "a\\b", "Anna", "a.b", "-a", "a-", ".import-a", &"a".repeat(65)] {
            assert!(!valid_id(bad), "{bad}");
        }
    }

    #[test]
    fn validation() {
        let root = tmp_root("validate");
        let good = import_png(&root, "Anna.png", 64, 32);
        assert!(validate(&good).is_ok());
        let bad = |f: &dyn Fn(&mut Rig)| {
            let mut r = good.clone();
            f(&mut r);
            validate(&r).is_err()
        };
        assert!(bad(&|r| r.version = 2));
        assert!(bad(&|r| r.id = "../evil".into()));
        assert!(bad(&|r| r.name = "  ".into()));
        assert!(bad(&|r| r.name = "a\nb".into()));
        assert!(bad(&|r| r.image.file = "../../secret.png".into()));
        assert!(bad(&|r| r.image.file = "C:\\x\\image.png".into()));
        assert!(bad(&|r| r.image.width = 0));
        assert!(bad(&|r| r.mask.points = vec![[0.1, 0.1], [0.2, 0.2]]));
        assert!(bad(&|r| r.mask.points = vec![[0.1, 0.1], [0.2, 0.2], [1.5, 0.2]]));
        assert!(bad(&|r| r.mask.points = vec![[0.1, 0.1], [0.2, 0.2], [f64::NAN, 0.2]]));
        assert!(bad(&|r| r.mask.points = vec![[0.5, 0.5]; MAX_MASK_POINTS + 1]));
        assert!(bad(&|r| r.mask.smooth = Some(1.5)));
        assert!(bad(&|r| r.mask.snap = Some(f64::NAN)));
        assert!(!bad(&|r| r.mask = Mask { smooth: Some(1.0), snap: Some(0.0), ..Mask::default() }));
        assert!(bad(&|r| r.parts = vec![part("a", Role::EyeL), part("a", Role::EyeR)]));
        assert!(bad(&|r| r.parts = vec![part("A b", Role::EyeL)]));
        assert!(bad(&|r| r.parts = (0..=MAX_PARTS).map(|i| part(&format!("p{i}"), Role::Custom)).collect()));
        assert!(bad(&|r| r.parts = vec![Part { pivot: [f64::INFINITY, 0.0], ..part("a", Role::Head) }]));
        assert!(bad(&|r| r.parts = vec![Part { parent: Some("x".into()), ..part("a", Role::Head) }]));
        assert!(bad(&|r| r.parts = vec![Part { parent: Some("b".into()), ..part("a", Role::Head) }, Part { parent: Some("a".into()), ..part("b", Role::Body) }]));
        assert!(!bad(&|r| r.parts = vec![part("body", Role::Body), Part { parent: Some("body".into()), ..part("head", Role::Head) }]));
        assert!(bad(&|r| r.mouth = Some(Mouth { states: vec![MouthState { id: "open".into(), polygon: vec![[0.1, 0.1]] }], ..Mouth::default() })));
        // Phase 4 fields: one part per role (custom may repeat), labels, colours, open-mouth shape.
        assert!(bad(&|r| r.parts = vec![part("a", Role::ArmL), part("b", Role::ArmL)]));
        assert!(!bad(&|r| r.parts = vec![part("a", Role::Custom), part("b", Role::Custom)]));
        assert!(!bad(&|r| r.parts = vec![Part { label: Some("Left eye".into()), lid: Some("#a1B2c3".into()), ..part("e", Role::EyeL) }]));
        assert!(bad(&|r| r.parts = vec![Part { label: Some(" ".into()), ..part("e", Role::EyeL) }]));
        assert!(bad(&|r| r.parts = vec![Part { label: Some("x".repeat(81)), ..part("e", Role::EyeL) }]));
        assert!(bad(&|r| r.parts = vec![Part { lid: Some("red".into()), ..part("e", Role::EyeL) }]));
        assert!(bad(&|r| r.parts = vec![Part { lid: Some("#12345g".into()), ..part("e", Role::EyeL) }]));
        let tri = vec![[0.4, 0.6], [0.6, 0.6], [0.5, 0.7]];
        assert!(!bad(&|r| r.mouth = Some(Mouth { interior: Some(tri.clone()), color: Some("#301010".into()), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(Mouth { interior: Some(vec![[0.4, 0.6], [0.6, 0.6]]), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(Mouth { interior: Some(vec![[0.4, 0.6], [0.6, 0.6], [0.5, 1.2]]), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(Mouth { interior: Some(vec![[0.5, 0.5]; MAX_POLYGON_POINTS + 1]), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(Mouth { color: Some("#fff".into()), ..Mouth::default() })));
        // Phase 6 lips: both or neither, in the image, corners and warp in range; JSON uses camelCase.
        let up = vec![[0.4, 0.6], [0.6, 0.6], [0.5, 0.58]];
        let lips = |l: Vec<Point>| Mouth { lip_upper: Some(up.clone()), lip_lower: Some(l), ..Mouth::default() };
        assert!(!bad(&|r| r.mouth = Some(Mouth { corners: Some([[0.4, 0.6], [0.6, 0.6]]), warp: Some(0.0), ..lips(tri.clone()) })));
        assert!(bad(&|r| r.mouth = Some(Mouth { lip_upper: Some(up.clone()), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(Mouth { lip_lower: Some(up.clone()), ..Mouth::default() })));
        assert!(bad(&|r| r.mouth = Some(lips(vec![[0.4, 0.6], [0.6, 0.6]]))));
        assert!(bad(&|r| r.mouth = Some(lips(vec![[0.4, 0.6], [0.6, 0.6], [0.5, f64::NAN]]))));
        assert!(bad(&|r| r.mouth = Some(lips(vec![[0.5, 0.5]; MAX_POLYGON_POINTS + 1]))));
        assert!(bad(&|r| r.mouth = Some(Mouth { corners: Some([[0.4, 0.6], [1.2, 0.6]]), ..lips(tri.clone()) })));
        for w in [-0.1, 1.5, f64::NAN, f64::INFINITY] {
            assert!(bad(&|r| r.mouth = Some(Mouth { warp: Some(w), ..Mouth::default() })), "{w}");
        }
        let json = r#"{"states":[],"lipUpper":[[0.4,0.6],[0.6,0.6],[0.5,0.58]],"lipLower":[[0.4,0.6],[0.6,0.6],[0.5,0.63]],"corners":[[0.4,0.6],[0.6,0.6]],"warp":0.5}"#;
        let m: Mouth = serde_json::from_str(json).unwrap();
        assert_eq!((m.lip_lower.as_ref().map(Vec::len), m.warp), (Some(3), Some(0.5)));
        assert_eq!(serde_json::to_string(&m).unwrap(), json);
        assert!(serde_json::from_str::<Mouth>(r#"{"corners":[[0.1,0.1]]}"#).is_err());
        // Files written before these fields existed still load.
        let old = r#"{"version":1,"id":"a","name":"A","kind":"portrait","image":{"file":"image.png","width":2,"height":2},
            "parts":[{"id":"m","role":"mouth","polygon":[[0.1,0.1],[0.2,0.1],[0.2,0.2]],"pivot":[0.1,0.1]}],
            "mouth":{"states":[]},"createdAt":1,"updatedAt":1}"#;
        assert!(validate(&serde_json::from_str::<Rig>(old).unwrap()).is_ok());
        // Unknown roles and kinds are rejected by the parser.
        let json = serde_json::to_string(&good).unwrap().replace("\"portrait\"", "\"robot\"");
        assert!(serde_json::from_str::<Rig>(&json).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    /// A package with the given entries, for the import tests.
    fn package(entries: &[(&str, Vec<u8>)]) -> Vec<u8> {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            z.start_file(*name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
            z.write_all(bytes).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn export_and_import_roundtrip() {
        let root = tmp_root("package");
        let avatars = root.join("avatars");
        let rig = import_png(&root, "Anna.png", 64, 32);
        let soft = Soft { preset: SoftPreset::Ear, stiffness: 0.6, damping: 0.5, reach: 0.25, segments: 4 };
        let edited = save(&avatars, Rig { parts: vec![Part { soft: Some(soft), ..part("ear", Role::Soft) }], ..rig.clone() }).unwrap();
        let file = root.join("anna.tbavatar");
        std::fs::write(&file, export_bytes(&avatars, &edited.id, false).unwrap()).unwrap();
        // Importing the same package twice makes two new characters; the original is untouched.
        let a = import_package(&avatars, &file).unwrap();
        let b = import_package(&avatars, &file).unwrap();
        assert_eq!((a.id.as_str(), b.id.as_str()), ("anna-2", "anna-3"));
        assert_eq!((a.parts.clone(), a.name.as_str(), a.image.clone()), (edited.parts.clone(), "Anna", edited.image.clone()));
        assert_eq!(image(&avatars, &a.id).unwrap(), png(64, 32));
        assert_eq!(load(&avatars, &rig.id).unwrap(), edited);
        assert_eq!(load(&avatars, &a.id).unwrap(), a);
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), 3, "no temporary folder is left");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn import_package_checks_everything() {
        let root = tmp_root("package-bad");
        let avatars = root.join("avatars");
        let rig = import_png(&root, "Anna.png", 64, 32);
        let rig_json = std::fs::read(avatars.join(&rig.id).join(RIG_FILE)).unwrap();
        let try_import = |entries: &[(&str, Vec<u8>)]| {
            let f = root.join("p.tbavatar");
            std::fs::write(&f, package(entries)).unwrap();
            import_package(&avatars, &f)
        };
        assert!(try_import(&[("rig.json", rig_json.clone()), ("image.png", png(64, 32))]).is_ok());
        assert!(try_import(&[("image.png", png(64, 32))]).unwrap_err().contains("rig.json is missing"));
        assert!(try_import(&[("rig.json", rig_json.clone())]).unwrap_err().contains("image.png is missing"));
        assert!(try_import(&[("rig.json", rig_json.clone()), ("image.png", png(65, 32))]).unwrap_err().contains("does not match"));
        assert!(try_import(&[("rig.json", rig_json.clone()), ("image.png", b"not an image".to_vec())]).is_err());
        assert!(try_import(&[("rig.json", b"{}".to_vec()), ("image.png", png(64, 32))]).unwrap_err().contains("rig.json is invalid"));
        // A rig that points at a fill needs a PNG fill image.
        let with_fill = String::from_utf8(rig_json.clone()).unwrap().replace("\"createdAt\"", "\"fill\":{\"mode\":\"ai\",\"image\":\"fill.png\",\"rect\":[0.1,0.1,0.5,0.5]},\"createdAt\"");
        assert!(try_import(&[("rig.json", with_fill.clone().into_bytes()), ("image.png", png(64, 32))]).is_err());
        assert!(try_import(&[("rig.json", with_fill.clone().into_bytes()), ("image.png", png(64, 32)), ("fill.png", b"x".to_vec())]).is_err());
        assert!(try_import(&[("rig.json", with_fill.into_bytes()), ("image.png", png(64, 32)), ("fill.png", png(64, 32))]).is_ok());
        // Not a zip, a missing file, and a file that is far too large are all refused; extra entries are ignored.
        let f = root.join("q.tbavatar");
        std::fs::write(&f, b"PK nope").unwrap();
        assert!(import_package(&avatars, &f).is_err());
        assert!(import_package(&avatars, &root.join("missing.tbavatar")).is_err());
        let big = std::fs::File::create(&f).unwrap();
        big.set_len(MAX_PACKAGE_3D_BYTES + 1).unwrap();
        drop(big);
        assert!(import_package(&avatars, &f).unwrap_err().contains("too large"));
        // A 2D character keeps its smaller limit (the padding entry is ignored otherwise).
        let pad = vec![0u8; usize::try_from(MAX_PACKAGE_BYTES).unwrap()];
        assert!(try_import(&[("rig.json", rig_json.clone()), ("image.png", png(64, 32)), ("pad", pad)]).unwrap_err().contains("too large"));
        assert!(try_import(&[("rig.json", rig_json), ("image.png", png(64, 32)), ("../evil.txt", b"x".to_vec())]).is_ok());
        assert!(!root.join("evil.txt").exists() && !avatars.join("evil.txt").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn soft_parts_are_validated() {
        let soft = Soft { preset: SoftPreset::Hair, stiffness: 0.4, damping: 0.3, reach: 0.5, segments: 6 };
        let with = |s: Soft| Part { soft: Some(s), ..part("h", Role::Soft) };
        let root = tmp_root("soft");
        let base = import_png(&root, "Anna.png", 64, 32);
        let check = |parts: Vec<Part>| validate(&Rig { parts, ..base.clone() });
        assert!(check(vec![with(soft)]).is_ok());
        // Several soft parts are fine, the physics may be absent, and a file written without them still loads.
        assert!(check(vec![part("a", Role::Soft), Part { id: "b".into(), ..with(soft) }]).is_ok());
        let many = |n: usize| (0..n).map(|i| part(&format!("s{i}"), Role::Soft)).collect::<Vec<_>>();
        assert!(check(many(MAX_SOFT_PARTS)).is_ok() && check(many(MAX_SOFT_PARTS + 1)).is_err());
        for bad in [
            Soft { stiffness: -0.1, ..soft },
            Soft { damping: 1.5, ..soft },
            Soft { reach: f64::NAN, ..soft },
            Soft { segments: 1, ..soft },
            Soft { segments: MAX_SEGMENTS + 1, ..soft },
        ] {
            assert!(check(vec![with(bad)]).is_err(), "{bad:?}");
        }
        assert!(check(vec![Part { soft: Some(soft), ..part("h", Role::Head) }]).is_err());
        let json = r#"{"preset":"chest","stiffness":0.5,"damping":0.5,"reach":0.2,"segments":3}"#;
        assert_eq!(serde_json::to_string(&serde_json::from_str::<Soft>(json).unwrap()).unwrap(), json);
        assert!(serde_json::from_str::<Soft>(&json.replace("chest", "tail")).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn limb_joints_are_validated() {
        let root = tmp_root("joint");
        let base = import_png(&root, "Anna.png", 64, 32);
        let check = |parts: Vec<Part>| validate(&Rig { parts, ..base.clone() });
        let with = |role: Role, j: Point| Part { joint: Some(j), ..part("l", role) };
        for role in [Role::ArmL, Role::ArmR, Role::LegL, Role::LegR] {
            assert!(check(vec![with(role, [0.15, 0.2])]).is_ok());
        }
        assert!(check(vec![with(Role::HandL, [0.15, 0.2])]).is_err());
        assert!(check(vec![with(Role::Soft, [0.15, 0.2])]).is_err());
        for bad in [[1.5, 0.2], [-0.1, 0.2], [f64::NAN, 0.2], [0.2, f64::INFINITY]] {
            assert!(check(vec![with(Role::ArmL, bad)]).is_err(), "{bad:?}");
        }
        // A part written without the field loads unchanged and is written back without it.
        let json = r#"{"id":"a","role":"armL","polygon":[[0.1,0.1],[0.2,0.1],[0.2,0.2]],"pivot":[0.15,0.15],"z":0}"#;
        let p: Part = serde_json::from_str(json).unwrap();
        assert_eq!(p.joint, None);
        assert_eq!(serde_json::to_string(&p).unwrap(), json);
        let jp = Part { joint: Some([0.15, 0.18]), ..p };
        assert_eq!(serde_json::from_str::<Part>(&serde_json::to_string(&jp).unwrap()).unwrap(), jp);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn kind_follows_limbs() {
        assert_eq!(derive_kind(&[part("e", Role::EyeL), part("m", Role::Mouth)]), Kind::Portrait);
        assert_eq!(derive_kind(&[part("a", Role::ArmL)]), Kind::Fullbody);
        assert_eq!(derive_kind(&[part("l", Role::LegR)]), Kind::Fullbody);
    }

    #[test]
    fn import_save_load_roundtrip() {
        let root = tmp_root("roundtrip");
        let avatars = root.join("avatars");
        let rig = import_png(&root, "My Hero!.png", 300, 400);
        assert_eq!((rig.id.as_str(), rig.name.as_str(), rig.kind), ("my-hero", "My Hero!", Kind::Portrait));
        assert_eq!(rig.image, Image { file: "image.png".into(), width: 300, height: 400 });
        assert_eq!(image(&avatars, &rig.id).unwrap(), png(300, 400));
        assert_eq!(load(&avatars, &rig.id).unwrap(), rig);
        // No temporary folder is left behind.
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), 1);

        // The UI cannot change id-bound fields: image and createdAt come from disk, kind is derived.
        let edited = Rig {
            image: Image { file: "image.webp".into(), width: 1, height: 1 },
            created_at: 1,
            kind: Kind::Portrait,
            parts: vec![part("arm", Role::ArmL)],
            mask: Mask {
                points: vec![[0.0, 0.0], [1.0, 0.0], [0.5, 1.0]],
                smoothed: Some(vec![[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]]),
                smooth: Some(0.5),
                snap: Some(0.0),
            },
            ..rig.clone()
        };
        let saved = save(&avatars, edited).unwrap();
        assert_eq!(saved.image, rig.image);
        assert_eq!(saved.created_at, rig.created_at);
        assert_eq!(saved.kind, Kind::Fullbody);
        assert!(saved.updated_at >= rig.updated_at);
        assert_eq!(load(&avatars, &rig.id).unwrap(), saved);

        assert_eq!(rename(&avatars, &rig.id, "  Zed ").unwrap().name, "Zed");
        assert!(rename(&avatars, &rig.id, "").is_err());
        assert!(save(&avatars, Rig { id: "missing".into(), ..saved.clone() }).is_err());

        delete(&avatars, &rig.id).unwrap();
        assert!(load(&avatars, &rig.id).is_err());
        assert!(delete(&avatars, &rig.id).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn fill_is_validated_stored_and_cleaned_up() {
        let root = tmp_root("fill");
        let avatars = root.join("avatars");
        let rig = import_png(&root, "f.png", 40, 30);
        let ok = |f: Fill| validate(&Rig { fill: Some(f), ..rig.clone() });
        let ai = Fill { mode: FillMode::Ai, image: Some(FILL_FILE.into()), rect: Some([0.1, 0.2, 0.5, 0.9]), sig: Some("0a1b2c3d".into()) };
        assert!(ok(Fill { mode: FillMode::Transparent, ..Fill::default() }).is_ok());
        assert!(ok(ai.clone()).is_ok());
        assert!(ok(Fill { image: Some("../x.png".into()), ..ai.clone() }).is_err());
        assert!(ok(Fill { rect: None, ..ai.clone() }).is_err(), "image without area");
        assert!(ok(Fill { image: None, ..ai.clone() }).is_err(), "area without image");
        assert!(ok(Fill { rect: Some([0.5, 0.2, 0.1, 0.9]), ..ai.clone() }).is_err());
        assert!(ok(Fill { rect: Some([0.0, 0.0, 1.0, f64::NAN]), ..ai.clone() }).is_err());
        assert!(ok(Fill { sig: Some("not hex!".into()), ..ai.clone() }).is_err());
        // JSON: lowercase modes, old rigs without `fill` still load (covered by the old-format test).
        assert_eq!(serde_json::from_str::<Fill>(r#"{"mode":"classic"}"#).unwrap().mode, FillMode::Classic);
        assert!(serde_json::from_str::<Fill>(r#"{"mode":"blur"}"#).is_err());

        // The image must be stored before a rig may reference it; dropping the reference deletes it.
        assert!(save(&avatars, Rig { fill: Some(ai.clone()), ..rig.clone() }).unwrap_err().contains("missing"));
        assert!(save_fill(&avatars, &rig.id, b"GIF89a....").is_err(), "PNG only");
        save_fill(&avatars, &rig.id, &png(10, 10)).unwrap();
        let saved = save(&avatars, Rig { fill: Some(ai.clone()), ..rig.clone() }).unwrap();
        assert_eq!(fill(&avatars, &rig.id).unwrap(), png(10, 10));
        assert_eq!(load(&avatars, &rig.id).unwrap().fill, Some(ai));
        save(&avatars, Rig { fill: Some(Fill { mode: FillMode::Classic, ..Fill::default() }), ..saved }).unwrap();
        assert!(!avatars.join(&rig.id).join(FILL_FILE).exists());
        assert!(fill(&avatars, &rig.id).is_err());
        assert!(save_fill(&avatars, "missing", &png(1, 1)).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn path_traversal_is_rejected() {
        let root = tmp_root("traversal");
        let avatars = root.join("avatars");
        let rig = import_png(&root, "a.png", 10, 10);
        for id in ["..", "../avatars/a", "a/../a", "C:\\Windows"] {
            assert!(load(&avatars, id).is_err() && delete(&avatars, id).is_err() && image(&avatars, id).is_err(), "{id}");
        }
        // A tampered rig.json pointing outside its folder is refused on load.
        let f = avatars.join(&rig.id).join(RIG_FILE);
        let json = std::fs::read_to_string(&f).unwrap().replace("image.png", "../../a.png");
        std::fs::write(&f, json).unwrap();
        assert!(load(&avatars, &rig.id).is_err() && image(&avatars, &rig.id).is_err());
        // A rig.json whose id differs from its folder is refused too.
        let json = std::fs::read_to_string(&f).unwrap().replace("../../a.png", "image.png").replace("\"id\": \"a\"", "\"id\": \"b\"");
        std::fs::write(&f, json).unwrap();
        assert!(load(&avatars, &rig.id).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn import_rejects_non_images_and_oversize() {
        let root = tmp_root("reject");
        let src = root.join("x.png");
        std::fs::write(&src, b"not an image").unwrap();
        assert!(import(&root.join("avatars"), &src).is_err());
        let big = std::fs::File::create(&src).unwrap();
        big.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        drop(big);
        assert!(import(&root.join("avatars"), &src).unwrap_err().contains("larger"));
        assert_eq!(list(&root.join("avatars")).len(), 0);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn list_is_sorted_and_skips_junk() {
        let root = tmp_root("list");
        let avatars = root.join("avatars");
        import_png(&root, "bob.png", 10, 10);
        import_png(&root, "Alice.png", 10, 10);
        import_png(&root, "alice.png", 10, 10);
        std::fs::create_dir_all(avatars.join("junk")).unwrap();
        std::fs::write(avatars.join("junk").join(RIG_FILE), "{}").unwrap();
        std::fs::create_dir_all(avatars.join(".import-x")).unwrap();
        let ids: Vec<String> = list(&avatars).into_iter().map(|r| r.id).collect();
        assert_eq!(ids, ["alice", "alice-2", "bob"]);
        let _ = std::fs::remove_dir_all(root);
    }

    fn import_vrm(root: &Path, file: &str, meta: serde_json::Value) -> Rig {
        let src = root.join(file);
        std::fs::write(&src, crate::model3d::tests::vrm1(meta)).unwrap();
        import_model(&root.join("avatars"), &src).unwrap().rig()
    }

    /// Commands run on several threads: a preview being stored must not write back the rig from before a rename.
    #[test]
    fn a_preview_and_an_edit_at_once_keep_both() {
        let root = tmp_root("race");
        let avatars = root.join("avatars");
        let rig = import_vrm(&root, "Plain.vrm", serde_json::json!({}));
        for i in 0..40u32 {
            let name = format!("Name {i}");
            std::thread::scope(|s| {
                s.spawn(|| save_thumbnail(&avatars, &rig.id, &crate::model3d::tests::png(8 + i, 8)).unwrap());
                s.spawn(|| rename(&avatars, &rig.id, &name).unwrap());
            });
            let now = load(&avatars, &rig.id).unwrap();
            assert_eq!((now.name, now.image.width), (name, 8 + i));
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn model_import_save_and_info() {
        use crate::model3d::{tests::png as tpng, Allow, MANIFEST_FILE};
        let root = tmp_root("model");
        let avatars = root.join("avatars");
        let rig = import_vrm(&root, "file name.vrm", serde_json::json!({}));
        // Named after the model's own name; the thumbnail is the image; the files sit in the character folder.
        assert_eq!((rig.id.as_str(), rig.name.as_str(), rig.engine), ("tiny", "Tiny", Engine::Model));
        assert_eq!(rig.image, Image { file: "image.png".into(), width: 64, height: 32 });
        assert_eq!(image(&avatars, &rig.id).unwrap(), tpng(64, 32));
        let dir = avatars.join(&rig.id);
        assert_eq!(std::fs::read(dir.join(MODEL_FILE)).unwrap(), crate::model3d::tests::vrm1(serde_json::json!({})));
        assert!(dir.join(MANIFEST_FILE).is_file());
        let info = model_info(&avatars, &rig.id).unwrap();
        assert_eq!((info.original_name.as_str(), info.meta.allow_redistribution, info.thumbnail), ("file name.vrm", Allow::Yes, true));
        assert!(std::fs::read_to_string(dir.join(RIG_FILE)).unwrap().contains("\"engine\": \"3d\""));
        // Without a name or thumbnail: the file name and the placeholder image.
        let plain = import_vrm(&root, "Plain.vrm", serde_json::json!({ "name": "", "thumbnailImage": null }));
        assert_eq!((plain.name.as_str(), plain.image.width), ("Plain", 1));
        assert!(!model_info(&avatars, &plain.id).unwrap().thumbnail);
        // A rendered preview replaces the placeholder and is marked in the manifest; it travels in an export.
        let saved = save_thumbnail(&avatars, &plain.id, &tpng(256, 256)).unwrap();
        assert_eq!(saved.image, Image { file: "image.png".into(), width: 256, height: 256 });
        assert!(saved.updated_at > plain.updated_at);
        assert_eq!(load(&avatars, &plain.id).unwrap().image, saved.image);
        assert_eq!(image(&avatars, &plain.id).unwrap(), tpng(256, 256));
        assert!(model_info(&avatars, &plain.id).unwrap().thumbnail);
        // Refused: not a PNG, too large (bytes or pixels), no such character, a 2D character; nothing changes.
        let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe0];
        jpeg.resize(64, 0);
        assert!(save_thumbnail(&avatars, &plain.id, &jpeg).is_err());
        assert!(save_thumbnail(&avatars, &plain.id, b"not an image").is_err());
        let mut big = tpng(8, 8);
        big.resize(MAX_THUMBNAIL_BYTES + 1, 0);
        assert!(save_thumbnail(&avatars, &plain.id, &big).unwrap_err().contains("too large"));
        assert!(save_thumbnail(&avatars, &plain.id, &tpng(MAX_THUMBNAIL_SIDE + 1, 8)).unwrap_err().contains("px per side"));
        assert!(save_thumbnail(&avatars, "missing", &tpng(8, 8)).is_err());
        assert!(save_thumbnail(&avatars, "../x", &tpng(8, 8)).is_err());
        assert_eq!(load(&avatars, &plain.id).unwrap().image, saved.image);
        // Rename keeps the engine even if the UI sends a 2D rig; parts cannot be added; 2D characters have no info.
        assert_eq!(save(&avatars, Rig { name: "Zed".into(), engine: Engine::Flat, ..rig.clone() }).unwrap().engine, Engine::Model);
        assert!(save(&avatars, Rig { parts: vec![part("a", Role::Head)], ..rig.clone() }).unwrap_err().contains("3D"));
        let flat = import_png(&root, "Anna.png", 10, 10);
        assert!(model_info(&avatars, &flat.id).is_err());
        assert!(save_thumbnail(&avatars, &flat.id, &tpng(8, 8)).unwrap_err().contains("3D"), "a 2D character keeps its image");
        assert_eq!(load(&avatars, &flat.id).unwrap().image, flat.image);
        // Not a model, too large: nothing is left behind.
        let bad = root.join("bad.vrm");
        std::fs::write(&bad, b"glTF nonsense").unwrap();
        assert!(import_model(&avatars, &bad).is_err());
        std::fs::File::create(&bad).unwrap().set_len(crate::model3d::MAX_MODEL_BYTES + 1).unwrap();
        assert!(import_model(&avatars, &bad).unwrap_err().contains("larger"));
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), 3, "no temporary folder is left");
        // The 3D view gets the model file of a 3D character only: no 2D character, no bad id, no oversized file.
        assert_eq!(model(&avatars, &rig.id).unwrap(), std::fs::read(dir.join(MODEL_FILE)).unwrap());
        assert!(model(&avatars, &flat.id).unwrap_err().contains("no 3D model"));
        for bad_id in ["", "../tiny", "Tiny", "tiny/..", "-tiny", "missing"] {
            assert!(model(&avatars, bad_id).is_err(), "{bad_id}");
        }
        std::fs::File::options().write(true).open(dir.join(MODEL_FILE)).unwrap().set_len(crate::model3d::MAX_MODEL_BYTES + 1).unwrap();
        assert!(model(&avatars, &rig.id).unwrap_err().contains("larger"));
        delete(&avatars, &rig.id).unwrap();
        assert!(!dir.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn glb_import_export_roundtrip() {
        use crate::model3d::{tests::rigged_glb, Allow, Format, MANIFEST_FILE, PLACEHOLDER_PNG};
        let root = tmp_root("glb");
        let avatars = root.join("avatars");
        let src = root.join("Robo Model.glb");
        std::fs::write(&src, rigged_glb(serde_json::json!({ "extras": { "license": "CC-BY-4.0" } }))).unwrap();
        let rig = import_model(&avatars, &src).unwrap().rig();
        // Named after the file (no title), the placeholder as its image, stored as model.glb.
        assert_eq!((rig.name.as_str(), rig.engine, rig.image.width), ("Robo Model", Engine::Model, 1));
        assert_eq!(image(&avatars, &rig.id).unwrap(), PLACEHOLDER_PNG);
        let dir = avatars.join(&rig.id);
        assert!(dir.join("model.glb").is_file() && !dir.join(MODEL_FILE).exists());
        let info = model_info(&avatars, &rig.id).unwrap();
        assert_eq!((info.format, info.file.as_str(), info.meta.allow_redistribution), (Format::Glb, "model.glb", Allow::Yes));
        assert_eq!(model(&avatars, &rig.id).unwrap(), std::fs::read(&src).unwrap());
        // CC BY allows sharing: exported without asking; the package carries model.glb and comes back the same.
        let file = root.join("robo.tbavatar");
        export_file(&avatars, &rig.id, false, &file).unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&file).unwrap()).unwrap();
        assert!(z.by_name("model.glb").is_ok() && z.by_name(MODEL_FILE).is_err());
        drop(z);
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!(model_info(&avatars, &back.id).unwrap(), info);
        assert_eq!(model(&avatars, &back.id).unwrap(), std::fs::read(&src).unwrap());
        // Without a licence: export only after confirmation.
        std::fs::write(&src, rigged_glb(serde_json::json!({}))).unwrap();
        let plain = import_model(&avatars, &src).unwrap().rig();
        assert_eq!(export_bytes(&avatars, &plain.id, false).unwrap_err(), RIGHTS_NOT_CONFIRMED);
        assert!(export_bytes(&avatars, &plain.id, true).is_ok());
        // A package whose model.glb is really a VRM stores it as model.vrm; a hand-edited manifest naming another
        // file is refused.
        let rig_json = std::fs::read(dir.join(RIG_FILE)).unwrap();
        let vrm = crate::model3d::tests::vrm1(serde_json::json!({}));
        std::fs::write(&file, package(&[(RIG_FILE, rig_json), ("image.png", PLACEHOLDER_PNG.to_vec()), (MANIFEST_FILE, b"{}".to_vec()), ("model.glb", vrm.clone())])).unwrap();
        let v = import_package(&avatars, &file).unwrap();
        assert_eq!(std::fs::read(avatars.join(&v.id).join(MODEL_FILE)).unwrap(), vrm);
        assert_eq!(model_info(&avatars, &v.id).unwrap().format, Format::Vrm);
        let m = dir.join(MANIFEST_FILE);
        std::fs::write(&m, std::fs::read_to_string(&m).unwrap().replace("\"model.glb\"", "\"rig.json\"")).unwrap();
        assert!(model(&avatars, &rig.id).is_err());
        // An unrigged model is refused and leaves nothing behind.
        let before = std::fs::read_dir(&avatars).unwrap().count();
        let json = std::fs::read(&src).unwrap();
        let mut g: serde_json::Value = serde_json::from_slice(&json[20..20 + u32::from_le_bytes(json[12..16].try_into().unwrap()) as usize]).unwrap();
        g["skins"] = serde_json::json!([]);
        std::fs::write(&src, crate::model3d::tests::glb(&g, &[0; 8])).unwrap();
        assert!(import_model(&avatars, &src).unwrap_err().contains("no skeleton"));
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), before);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn pmx_import_export_roundtrip() {
        use crate::model3d::{Allow, Format};
        let root = tmp_root("pmx");
        let avatars = root.join("avatars");
        let src = crate::pmx::tests::folder(&root);
        let rig = import_model(&avatars, &src).unwrap().rig();
        assert_eq!((rig.name.as_str(), rig.engine, rig.image.width), ("テスト人形", Engine::Model, 1));
        let info = model_info(&avatars, &rig.id).unwrap();
        assert_eq!((info.format, info.file.as_str(), info.original_name.as_str()), (Format::Pmx, "mmd.glb", "model.pmx"));
        assert_eq!((info.meta.allow_redistribution, info.missing_textures.len(), info.stats.images), (Allow::Unknown, 2, 2));
        assert!(info.meta.comment.as_deref().is_some_and(|c| c.starts_with("利用規約")));
        // The 3D view gets the converted model, the only model file in the folder.
        assert!(model(&avatars, &rig.id).unwrap().starts_with(b"glTF"));
        assert!(avatars.join(&rig.id).join("mmd.glb").is_file() && !avatars.join(&rig.id).join("model.pmx").exists());
        // Its terms are free text: export asks first; the package brings back the format, comment and missing textures.
        assert_eq!(export_bytes(&avatars, &rig.id, false).unwrap_err(), RIGHTS_NOT_CONFIRMED);
        let file = root.join("figure.tbavatar");
        export_file(&avatars, &rig.id, true, &file).unwrap();
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!(model_info(&avatars, &back.id).unwrap(), info);
        // From a zip: the .pmx file's name is shown.
        let zip = root.join("figure.zip");
        std::fs::write(&zip, crate::pmx::tests::zipped("Figure/", &[])).unwrap();
        let z = import_model(&avatars, &zip).unwrap().rig();
        let zi = model_info(&avatars, &z.id).unwrap();
        assert_eq!((zi.format, zi.original_name.as_str(), zi.stats.images), (Format::Pmx, "Figure.pmx", 2));
        // Older MMD formats and motion files are refused by their content, whatever the name; nothing is left behind.
        let before = std::fs::read_dir(&avatars).unwrap().count();
        for (bytes, why) in [(&b"Pmd\0\0\x80\x3f"[..], "PMD"), (b"Vocaloid Motion Data 0002\0\0\0\0\0", "motion"), (b"Vocaloid Pose Data file\r\n", "pose")] {
            let f = root.join("thing.pmx");
            std::fs::write(&f, bytes).unwrap();
            assert!(import_model(&avatars, &f).unwrap_err().contains(why), "{why}");
        }
        std::fs::write(&zip, package(&[("readme.txt", b"hi".to_vec())])).unwrap();
        assert!(import_model(&avatars, &zip).unwrap_err().contains("no .pmx or .fbx model"));
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), before);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn fbx_import_export_roundtrip() {
        use crate::model3d::{Allow, Format};
        let root = tmp_root("fbx");
        let avatars = root.join("avatars");
        let src = crate::fbx::tests::folder(&root);
        // Checked and its textures read; nothing is stored until the converted model comes back.
        let Imported::Fbx(p) = import_model(&avatars, &src).unwrap() else { panic!("an FBX model is converted first") };
        assert_eq!((p.name.as_str(), p.fbx.len()), ("figure.fbx", std::fs::read(&src).unwrap().len()));
        assert!(!avatars.exists());
        let rig = store_model(&avatars, &crate::fbx::finish(*p, &crate::fbx::tests::converted()).unwrap(), "figure.fbx").unwrap();
        assert_eq!((rig.name.as_str(), rig.engine), ("Box Figure", Engine::Model));
        let info = model_info(&avatars, &rig.id).unwrap();
        assert_eq!((info.format, info.file.as_str(), info.original_name.as_str(), info.spec_version.as_str()), (Format::Fbx, "fbx.glb", "figure.fbx", "7.4"));
        assert_eq!((info.meta.allow_redistribution, info.missing_textures.len(), info.stats.images), (Allow::Unknown, 1, 4));
        assert!(avatars.join(&rig.id).join("fbx.glb").is_file() && model(&avatars, &rig.id).unwrap().starts_with(b"glTF"));
        // No licence fields: export asks first; the package brings the format and the missing textures back.
        assert_eq!(export_bytes(&avatars, &rig.id, false).unwrap_err(), RIGHTS_NOT_CONFIRMED);
        let file = root.join("figure.tbavatar");
        export_file(&avatars, &rig.id, true, &file).unwrap();
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!(model_info(&avatars, &back.id).unwrap(), info);
        // From a zip: the .fbx file's name; an ASCII FBX is refused by its content, whatever its name.
        let zip = root.join("figure.zip");
        std::fs::write(&zip, crate::fbx::tests::zipped(&[])).unwrap();
        assert!(matches!(import_model(&avatars, &zip).unwrap(), Imported::Fbx(p) if p.name == "figure.fbx"));
        let ascii = root.join("thing.glb");
        std::fs::write(&ascii, "; FBX 7.4.0 project file\nFBXHeaderExtension:  {\n").unwrap();
        assert!(import_model(&avatars, &ascii).unwrap_err().contains("ASCII"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn blend_import_export_roundtrip() {
        use crate::blend::tests::{fake_ok, rigged, serial, unrigged};
        use crate::model3d::Format;
        let _turn = serial();
        let root = tmp_root("blend");
        let avatars = root.join("avatars");
        std::fs::create_dir_all(&root).unwrap();
        // Told by its content and passed on for Blender; nothing is stored yet.
        let src = root.join("Figure.blend");
        std::fs::write(&src, b"BLENDER-v402RENDH fake").unwrap();
        assert!(matches!(import_model(&avatars, &src).unwrap(), Imported::Blend(p, n) if p == src && n == "Figure.blend"));
        assert!(!avatars.exists());
        let rig = store_blend(&avatars, &fake_ok(&root, &rigged()), &src, "Figure.blend", true, &|_| {}).unwrap();
        let info = model_info(&avatars, &rig.id).unwrap();
        assert_eq!((info.format, info.file.as_str(), info.original_name.as_str(), info.spec_version.as_str()), (Format::Blend, "blend.glb", "Figure.blend", "4.2"));
        assert_eq!(info.missing_textures, ["skin.png"]);
        assert_eq!(info.untranslated_materials, ["Lace trim"]);
        assert_eq!(info.conversion_notices, ["Hair: 10 of 20 strands are kept."]);
        assert!(avatars.join(&rig.id).join("blend.glb").is_file() && !avatars.join(&rig.id).join("Figure.blend").exists());
        let file = root.join("figure.tbavatar");
        export_file(&avatars, &rig.id, true, &file).unwrap();
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!(model_info(&avatars, &back.id).unwrap(), info);
        // Without an armature: refused with the Blender message, nothing stored.
        let before = std::fs::read_dir(&avatars).unwrap().count();
        assert_eq!(store_blend(&avatars, &fake_ok(&root, &unrigged()), &src, "Figure.blend", true, &|_| {}).unwrap_err(), crate::blend::NOT_RIGGED);
        assert_eq!(std::fs::read_dir(&avatars).unwrap().count(), before);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn engine_is_backward_compatible() {
        let old = r#"{"version":1,"id":"a","name":"A","kind":"portrait","image":{"file":"image.png","width":2,"height":2},"createdAt":1,"updatedAt":1}"#;
        let r: Rig = serde_json::from_str(old).unwrap();
        assert_eq!(r.engine, Engine::Flat);
        assert!(!serde_json::to_string(&r).unwrap().contains("engine"), "2D rigs are written as before");
        let r3: Rig = serde_json::from_str(&old.replace("\"kind\"", "\"engine\":\"3d\",\"kind\"")).unwrap();
        assert_eq!(r3.engine, Engine::Model);
        assert!(validate(&r3).is_ok());
        assert!(validate(&Rig { mask: Mask { points: vec![[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], ..Mask::default() }, ..r3.clone() }).is_err());
        assert!(validate(&Rig { fill: Some(Fill::default()), ..r3 }).is_err());
        assert!(serde_json::from_str::<Rig>(&old.replace("\"kind\"", "\"engine\":\"4d\",\"kind\"")).is_err());
    }

    #[test]
    fn model_package_roundtrip_and_rights() {
        use crate::model3d::MANIFEST_FILE;
        let root = tmp_root("model-package");
        let avatars = root.join("avatars");
        let free = import_vrm(&root, "Free.vrm", serde_json::json!({ "name": "Free" }));
        let closed = import_vrm(&root, "Closed.vrm", serde_json::json!({ "name": "Closed", "allowRedistribution": false }));
        let unsaid = import_vrm(&root, "Unsaid.vrm", serde_json::json!({ "name": "Unsaid", "allowRedistribution": null }));
        // Redistribution allowed: exported without asking. Not allowed or unknown: only after confirmation.
        let pkg = export_bytes(&avatars, &free.id, false).unwrap();
        for r in [&closed, &unsaid] {
            assert_eq!(export_bytes(&avatars, &r.id, false).unwrap_err(), RIGHTS_NOT_CONFIRMED);
            assert!(export_bytes(&avatars, &r.id, true).is_ok());
        }
        // Streamed to a file: the same package; a refused export leaves neither the file nor its temporary copy.
        let out = root.join("out.tbavatar");
        export_file(&avatars, &free.id, false, &out).unwrap();
        assert_eq!(std::fs::read(&out).unwrap().len(), pkg.len());
        let refused = root.join("closed.tbavatar");
        assert_eq!(export_file(&avatars, &closed.id, false, &refused).unwrap_err(), RIGHTS_NOT_CONFIRMED);
        assert!(!refused.exists() && !root.join("closed.tbavatar.tmp").exists() && !root.join("out.tbavatar.tmp").exists());
        let file = root.join("free.tbavatar");
        std::fs::write(&file, &pkg).unwrap();
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!((back.id.as_str(), back.engine, back.image.clone()), ("free-2", Engine::Model, free.image.clone()));
        assert_eq!(model_info(&avatars, &back.id).unwrap(), model_info(&avatars, &free.id).unwrap());
        assert_eq!(std::fs::read(avatars.join(&back.id).join(MODEL_FILE)).unwrap(), std::fs::read(avatars.join(&free.id).join(MODEL_FILE)).unwrap());
        // The packaged manifest is not trusted: a lying one is replaced by what the model says.
        let entries = |manifest: Vec<u8>, model: Vec<u8>| {
            let rig_json = std::fs::read(avatars.join(&free.id).join(RIG_FILE)).unwrap();
            package(&[(RIG_FILE, rig_json), ("image.png", crate::model3d::tests::png(64, 32)), (MANIFEST_FILE, manifest), (MODEL_FILE, model)])
        };
        let model = std::fs::read(avatars.join(&free.id).join(MODEL_FILE)).unwrap();
        let lie = std::fs::read_to_string(avatars.join(&free.id).join(MANIFEST_FILE)).unwrap().replace("\"triangles\": 1", "\"triangles\": 0");
        std::fs::write(&file, entries(lie.into_bytes(), model.clone())).unwrap();
        let r = import_package(&avatars, &file).unwrap();
        assert_eq!(model_info(&avatars, &r.id).unwrap().stats.triangles, 1);
        // A broken model or a missing model file is refused.
        std::fs::write(&file, entries(b"{}".to_vec(), b"glTF broken".to_vec())).unwrap();
        assert!(import_package(&avatars, &file).is_err());
        let rig_json = std::fs::read(avatars.join(&free.id).join(RIG_FILE)).unwrap();
        std::fs::write(&file, package(&[(RIG_FILE, rig_json), ("image.png", crate::model3d::tests::png(64, 32))])).unwrap();
        assert!(import_package(&avatars, &file).unwrap_err().contains("model3d.json is missing"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn background_placement_is_saved_clamped_and_packaged() {
        let root = tmp_root("bgplace");
        let avatars = root.join("avatars");
        for rig in [import_png(&root, "Anna.png", 10, 10), import_vrm(&root, "Free.vrm", serde_json::json!({ "name": "Free" }))] {
            let f = avatars.join(&rig.id).join(RIG_FILE);
            assert!(!std::fs::read_to_string(&f).unwrap().contains("background"), "a new character writes nothing");
            let saved = save(&avatars, Rig { background: Some(Background { scale: 900.0, x: -12.5, y: 200.0 }), ..rig.clone() }).unwrap();
            assert_eq!(saved.background, Some(Background { scale: 400.0, x: -12.5, y: 150.0 }));
            // A hand-edited file loads clamped, missing values are the defaults.
            std::fs::write(&f, std::fs::read_to_string(&f).unwrap().replace("\"scale\": 400.0,", "").replace("-12.5", "-999")).unwrap();
            let want = Some(Background { scale: 100.0, x: -150.0, y: 150.0 });
            assert_eq!(load(&avatars, &rig.id).unwrap().background, want);
            let file = root.join("c.tbavatar");
            std::fs::write(&file, export_bytes(&avatars, &rig.id, true).unwrap()).unwrap();
            assert_eq!(import_package(&avatars, &file).unwrap().background, want);
            assert_eq!(rename(&avatars, &rig.id, "Other").unwrap().background, want);
        }
        // The UI clamps to the same ranges.
        let ts = include_str!("../../src/lib/background.ts");
        for (k, [lo, hi]) in [("scale", BG_SCALE_PCT), ("x", BG_SHIFT_PCT), ("y", BG_SHIFT_PCT)] {
            assert!(ts.contains(&format!("{k}: [{lo}, {hi}]")), "BG_LIMITS.{k}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn look3d_is_saved_clamped_and_packaged() {
        use crate::model3d::{Look3d, MANIFEST_FILE};
        let root = tmp_root("look3d");
        let avatars = root.join("avatars");
        let rig = import_vrm(&root, "Free.vrm", serde_json::json!({ "name": "Free" }));
        assert_eq!(rig.look3d, None, "a new character uses the defaults and writes nothing");
        assert!(!std::fs::read_to_string(avatars.join(&rig.id).join(RIG_FILE)).unwrap().contains("look3d"));
        // Saved values are clamped, not refused.
        let mut look = Look3d { zoom: 999.0, collider_radius: 120.0, outline: false, ..Look3d::default() };
        look.map.insert("aa".into(), "A".into());
        look.bones.insert("head".into(), "bone_5".into());
        look.springs = Some(crate::model3d::Springs { stiffness: 40.0, damping: 150.0 });
        look.zones = vec![crate::model3d::SwingZone { kind: "tail".into(), root: [0.0, 0.9, -0.1], tip: [0.0, 0.3, -0.3], size: 4.5 }];
        look.auto_chains = false;
        look.cloth = Some(crate::model3d::ClothLook { parts: vec!["Dress".into()], hold: 30.0, free: 45.0 });
        let saved = save(&avatars, Rig { look3d: Some(look.clone()), ..rig.clone() }).unwrap();
        let want = Look3d { zoom: crate::model3d::ZOOM_PCT[1], ..look.clone() };
        assert_eq!(saved.look3d.as_ref(), Some(&want));
        assert_eq!(load(&avatars, &rig.id).unwrap().look3d, Some(want.clone()));
        // A hand-edited rig.json with values out of range still loads, clamped.
        let f = avatars.join(&rig.id).join(RIG_FILE);
        std::fs::write(&f, std::fs::read_to_string(&f).unwrap().replace("\"colliderRadius\": 120.0", "\"colliderRadius\": 400.0")).unwrap();
        assert_eq!(load(&avatars, &rig.id).unwrap().look3d.unwrap().collider_radius, crate::model3d::COLLIDER_PCT[1]);
        // A 2D character has no 3D settings: they are dropped on save.
        let flat = import_png(&root, "Anna.png", 10, 10);
        assert_eq!(save(&avatars, Rig { look3d: Some(Look3d::default()), ..flat }).unwrap().look3d, None);
        // Export and import keep them; a package with values out of range is clamped on import.
        let file = root.join("free.tbavatar");
        std::fs::write(&file, export_bytes(&avatars, &rig.id, false).unwrap()).unwrap();
        let back = import_package(&avatars, &file).unwrap();
        assert_eq!(back.look3d, load(&avatars, &rig.id).unwrap().look3d);
        let rig_json = std::fs::read_to_string(&f).unwrap().replace("\"pan\": 0.0", "\"pan\": -99.0");
        let dir = avatars.join(&rig.id);
        let read = |n: &str| std::fs::read(dir.join(n)).unwrap();
        std::fs::write(&file, package(&[(RIG_FILE, rig_json.into_bytes()), ("image.png", read("image.png")), (MANIFEST_FILE, read(MANIFEST_FILE)), (MODEL_FILE, read(MODEL_FILE))])).unwrap();
        assert_eq!(import_package(&avatars, &file).unwrap().look3d.unwrap().pan, crate::model3d::PAN_PCT[0]);
        let _ = std::fs::remove_dir_all(root);
    }
}
