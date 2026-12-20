//! MMD models (PMX 2.0 and 2.1), imported from a `.pmx` file (its textures are read from its folder) or from a `.zip`
//! that holds one. The PMX is read here, never run, and converted at import into a binary glTF that is stored as
//! `mmd.glb` (`model3d::Format::Pmx`) and shown like a plain rigged glTF model: one skinned mesh per material, the bones
//! as its skeleton (MMD units of about 8 cm become metres, its left-handed axes glTF's right-handed ones, so the model
//! faces +z like a VRM 1.0), vertex morphs and group morphs of vertex morphs as morph targets, and the materials' main
//! textures embedded: PNG, JPEG, WebP and AVIF as they are, BMP, TGA, TIFF and GIF decoded under size limits and stored
//! as PNG. Missing or unusable textures are listed, not fatal (the part shows its flat colour). `model3d::parse` then
//! checks the result like any imported glTF model. Not used: toon and sphere textures, edges, bone, material and UV
//! morphs, IK, inherited rotations, rigid bodies and joints (no physics).

use crate::model3d::{self, MAX_EMBEDDED_IMAGE_BYTES, MAX_JOINTS, MAX_MATERIALS, MAX_MODEL_BYTES, MAX_TEXTURES, MAX_TEXTURE_GPU_BYTES, MAX_TRIANGLES};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

/// Vertices of one model (real models have well under 300 000).
pub const MAX_VERTICES: usize = 1_000_000;
/// Morphs of every kind in one model.
pub const MAX_MORPHS: usize = 5_000;
/// Morph offsets of all morphs together, group morphs counted with their members.
pub const MAX_MORPH_OFFSETS: usize = 4_000_000;
/// One name, comment or path in the file, in bytes.
pub const MAX_TEXT_BYTES: usize = 256 * 1024;
/// Entries of a `.zip` the model is imported from.
pub const MAX_ZIP_ENTRIES: usize = 2_000;
/// Memory one BMP, TGA, TIFF or GIF texture may take while it is decoded (an 8192 x 8192 RGBA image).
pub const MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
/// Key in `asset.extras` of a converted model: marks it as an MMD model and carries its names, comments and the textures
/// that are missing (read by `model3d::parse`, so a packaged model keeps them).
pub const MARKER: &str = "talkerboxPmx";
/// MMD's unit is about 8 cm.
const METRES_PER_UNIT: f32 = 0.08;
const DAMAGED: &str = "The MMD model file is damaged";

struct Rd<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Rd<'a> {
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.i.checked_add(n).filter(|&e| e <= self.b.len()).ok_or(DAMAGED)?;
        let s = &self.b[self.i..end];
        self.i = end;
        Ok(s)
    }
    fn skip(&mut self, n: usize) -> Result<(), String> {
        self.bytes(n).map(drop)
    }
    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.bytes(1)?[0])
    }
    fn i32(&mut self) -> Result<i32, String> {
        let s = self.bytes(4)?;
        Ok(i32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
    /// A float; NaN and infinity read as 0.
    fn f32(&mut self) -> Result<f32, String> {
        let s = self.bytes(4)?;
        let v = f32::from_le_bytes([s[0], s[1], s[2], s[3]]);
        Ok(if v.is_finite() { v } else { 0.0 })
    }
    fn vec<const N: usize>(&mut self) -> Result<[f32; N], String> {
        let mut v = [0.0; N];
        for x in &mut v {
            *x = self.f32()?;
        }
        Ok(v)
    }
    /// A signed index of 1, 2 or 4 bytes (bone, texture, material, morph, rigid body); -1 = none.
    fn index(&mut self, size: usize) -> Result<i32, String> {
        Ok(match size {
            1 => i32::from(self.u8()? as i8),
            2 => {
                let s = self.bytes(2)?;
                i32::from(i16::from_le_bytes([s[0], s[1]]))
            }
            _ => self.i32()?,
        })
    }
    /// A vertex index: unsigned with 1 or 2 bytes, signed (never negative) with 4.
    fn vertex(&mut self, size: usize) -> Result<u32, String> {
        match size {
            1 => Ok(u32::from(self.u8()?)),
            2 => {
                let s = self.bytes(2)?;
                Ok(u32::from(u16::from_le_bytes([s[0], s[1]])))
            }
            _ => u32::try_from(self.i32()?).map_err(|_| DAMAGED.to_string()),
        }
    }
    fn text(&mut self, utf8: bool) -> Result<String, String> {
        let n = usize::try_from(self.i32()?).map_err(|_| DAMAGED)?;
        if n > MAX_TEXT_BYTES {
            return Err(format!("{DAMAGED} (a name or comment is longer than {} KB)", MAX_TEXT_BYTES / 1024));
        }
        let b = self.bytes(n)?;
        Ok(if utf8 {
            String::from_utf8_lossy(b).into_owned()
        } else {
            String::from_utf16_lossy(&b.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect::<Vec<_>>())
        })
    }
    /// A count with its cap. Each element takes at least `min` bytes, so a count the rest of the file cannot hold is
    /// refused before anything is allocated for it.
    fn count(&mut self, what: &str, max: usize, min: usize) -> Result<usize, String> {
        let n = usize::try_from(self.i32()?).map_err(|_| DAMAGED)?;
        if n > max {
            return Err(format!("The model has {n} {what}; at most {max} are supported"));
        }
        if n.checked_mul(min).is_none_or(|need| need > self.b.len() - self.i) {
            return Err(format!("{DAMAGED} (it ends inside its {what})"));
        }
        Ok(n)
    }
}

/// A vertex in MMD coordinates; `joints` -1 = no bone (its weight is 0).
#[derive(Debug)]
pub struct Vertex {
    pub pos: [f32; 3],
    pub normal: [f32; 3],
    pub uv: [f32; 2],
    pub joints: [i32; 4],
    pub weights: [f32; 4],
}

#[derive(Debug)]
pub struct Material {
    pub name: String,
    pub diffuse: [f32; 4],
    /// Index into `Pmx::textures` of the main texture.
    pub texture: Option<usize>,
    pub double_sided: bool,
    /// Face indices (3 per triangle) of this material; materials take consecutive ranges of `Pmx::indices`.
    pub indices: usize,
}

#[derive(Debug)]
pub struct Bone {
    pub name: String,
    pub pos: [f32; 3],
    pub parent: Option<usize>,
}

/// A vertex morph, or a group morph turned into one (its vertex morphs, each times its ratio).
#[derive(Debug)]
pub struct Morph {
    pub name: String,
    pub offsets: Vec<(u32, [f32; 3])>,
}

/// What the converter uses of a PMX file.
#[derive(Debug)]
pub struct Pmx {
    pub version: &'static str,
    pub name: String,
    pub name_en: String,
    pub comment: String,
    pub comment_en: String,
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub textures: Vec<String>,
    pub materials: Vec<Material>,
    pub bones: Vec<Bone>,
    pub morphs: Vec<Morph>,
}

/// Why a file that is no PMX model is refused: the older MMD formats and motion or pose files get their own message.
pub fn not_pmx(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(b"Pmd") {
        Some("PMD models (the older MMD format) are not supported; convert it to PMX first, for example with PMX Editor")
    } else if head.starts_with(b"Vocaloid Motion Data") {
        Some("This is an MMD motion file (.vmd), not a model; motions are not supported (the avatar is animated by the app)")
    } else if head.starts_with(b"Vocaloid Pose Data") {
        Some("This is an MMD pose file (.vpd), not a model; poses are not supported")
    } else {
        None
    }
}

/// Reads a PMX 2.0 or 2.1 model up to its morphs (display frames, rigid bodies, joints and soft bodies are not read).
/// Every length is checked against the file and every count against its cap; damage is an error, never a panic.
pub fn parse(b: &[u8]) -> Result<Pmx, String> {
    if b.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    if !b.starts_with(b"PMX ") {
        return Err(not_pmx(b).unwrap_or("Not an MMD model (the file is not a PMX file)").into());
    }
    let mut r = Rd { b, i: 4 };
    let v = r.f32()?;
    let version = if (v - 2.0).abs() < 1e-4 {
        "2.0"
    } else if (v - 2.1).abs() < 1e-4 {
        "2.1"
    } else {
        return Err(format!("PMX version {v} is not supported (only 2.0 and 2.1)"));
    };
    let n = usize::from(r.u8()?);
    let g = r.bytes(n)?;
    if n < 8 || g[0] > 1 || g[1] > 4 || g[2..8].iter().any(|s| ![1, 2, 4].contains(s)) {
        return Err(format!("{DAMAGED} (invalid header)"));
    }
    let utf8 = g[0] == 1;
    let extra_uv = usize::from(g[1]);
    let [vsize, tsize, msize, bsize, morph_size, rsize] = [g[2], g[3], g[4], g[5], g[6], g[7]].map(usize::from);
    let name = r.text(utf8)?;
    let name_en = r.text(utf8)?;
    let comment = r.text(utf8)?;
    let comment_en = r.text(utf8)?;

    // Position, normal, UV (32 bytes), the extra UVs, the deform type, at least one bone and the edge size.
    let nv = r.count("vertices", MAX_VERTICES, 32 + 16 * extra_uv + 1 + bsize + 4)?;
    let mut vertices = Vec::with_capacity(nv);
    for _ in 0..nv {
        let pos = r.vec()?;
        let normal = r.vec()?;
        let uv = r.vec()?;
        r.skip(16 * extra_uv)?;
        let mut joints = [-1; 4];
        let mut weights = [0.0; 4];
        match r.u8()? {
            // BDEF1
            0 => (joints[0], weights[0]) = (r.index(bsize)?, 1.0),
            // BDEF2, and SDEF as BDEF2 (its spherical blend parameters are not used)
            kind @ (1 | 3) => {
                (joints[0], joints[1]) = (r.index(bsize)?, r.index(bsize)?);
                weights[0] = r.f32()?.clamp(0.0, 1.0);
                weights[1] = 1.0 - weights[0];
                if kind == 3 {
                    r.skip(36)?;
                }
            }
            // BDEF4, and QDEF (2.1) as BDEF4
            2 | 4 => {
                for j in &mut joints {
                    *j = r.index(bsize)?;
                }
                for w in &mut weights {
                    *w = r.f32()?.max(0.0);
                }
            }
            _ => return Err(format!("{DAMAGED} (unknown vertex weight type)")),
        }
        r.skip(4)?; // edge size
        vertices.push(Vertex { pos, normal, uv, joints, weights });
    }

    let ni = r.count("face indices", MAX_TRIANGLES as usize * 3, vsize)?;
    if !ni.is_multiple_of(3) {
        return Err(format!("{DAMAGED} (incomplete triangle)"));
    }
    let mut indices = Vec::with_capacity(ni);
    for _ in 0..ni {
        let v = r.vertex(vsize)?;
        if v as usize >= nv {
            return Err(format!("{DAMAGED} (a face uses a vertex that does not exist)"));
        }
        indices.push(v);
    }

    let nt = r.count("textures", MAX_TEXTURES, 4)?;
    let textures = (0..nt).map(|_| r.text(utf8)).collect::<Result<Vec<_>, _>>()?;

    // Names (8), colours (44), flags (1), edge (20), two textures, sphere mode, toon kind and value, memo, face count.
    let nm = r.count("materials", MAX_MATERIALS, 8 + 44 + 1 + 20 + 2 * tsize + 3 + 4 + 4)?;
    let mut materials = Vec::with_capacity(nm);
    let mut used = 0usize;
    for _ in 0..nm {
        let name = r.text(utf8)?;
        let name_en = r.text(utf8)?;
        let diffuse = r.vec::<4>()?.map(|c| c.clamp(0.0, 1.0));
        r.skip(12 + 4 + 12)?; // specular, specular power, ambient
        let flags = r.u8()?;
        r.skip(16 + 4)?; // edge colour and size
        let texture = r.index(tsize)?;
        r.index(tsize)?; // sphere texture: not used
        r.skip(1)?;
        if r.u8()? == 0 {
            r.index(tsize)?; // toon texture: not used
        } else {
            r.skip(1)?; // built-in toon (toon01.bmp .. toon10.bmp)
        }
        r.text(utf8)?; // memo
        let n = usize::try_from(r.i32()?).map_err(|_| DAMAGED)?;
        used = used.checked_add(n).filter(|&u| u <= ni && n.is_multiple_of(3)).ok_or_else(|| format!("{DAMAGED} (a material's faces do not exist)"))?;
        materials.push(Material {
            name: if name.trim().is_empty() { name_en } else { name },
            diffuse,
            texture: usize::try_from(texture).ok().filter(|&t| t < nt),
            double_sided: flags & 1 != 0,
            indices: n,
        });
    }

    // Names, position, parent, layer, flags and at least the tail's bone index.
    let nb = r.count("bones", MAX_JOINTS, 8 + 12 + bsize + 4 + 2 + bsize)?;
    if nb == 0 {
        return Err("The model has no bones; only rigged models can be used".into());
    }
    let mut bones = Vec::with_capacity(nb);
    for _ in 0..nb {
        let name = r.text(utf8)?;
        let name_en = r.text(utf8)?;
        let pos = r.vec()?;
        let parent = r.index(bsize)?;
        r.skip(4)?; // layer
        let f = r.bytes(2)?;
        let flags = u16::from_le_bytes([f[0], f[1]]);
        if flags & 0x0001 != 0 {
            r.index(bsize)?; // tail bone
        } else {
            r.skip(12)?; // tail offset
        }
        if flags & 0x0300 != 0 {
            r.index(bsize)?; // inherited rotation or translation: not used
            r.skip(4)?;
        }
        if flags & 0x0400 != 0 {
            r.skip(12)?; // fixed axis
        }
        if flags & 0x0800 != 0 {
            r.skip(24)?; // local axes
        }
        if flags & 0x2000 != 0 {
            r.skip(4)?; // external parent
        }
        if flags & 0x0020 != 0 {
            // IK: target, loop count, angle limit and the links with their optional limits; not used.
            r.index(bsize)?;
            r.skip(8)?;
            for _ in 0..r.count("IK links", MAX_JOINTS, bsize + 1)? {
                r.index(bsize)?;
                if r.u8()? != 0 {
                    r.skip(24)?;
                }
            }
        }
        bones.push(Bone { name: if name.trim().is_empty() { name_en } else { name }, pos, parent: usize::try_from(parent).ok().filter(|&p| p < nb) });
    }
    for v in &mut vertices {
        for (j, w) in v.joints.iter_mut().zip(&mut v.weights) {
            match usize::try_from(*j) {
                Ok(i) if i < nb => {}
                _ if *j == -1 => *w = 0.0,
                _ => return Err(format!("{DAMAGED} (a vertex uses a bone that does not exist)")),
            }
        }
    }

    enum Kind {
        Vertex(Vec<(u32, [f32; 3])>),
        Group(Vec<(i32, f32)>),
        Other,
    }
    let nmo = r.count("morphs", MAX_MORPHS, 8 + 2 + 4)?;
    let mut raw = Vec::with_capacity(nmo);
    let mut total = 0usize;
    for _ in 0..nmo {
        let name = r.text(utf8)?;
        let name_en = r.text(utf8)?;
        r.skip(1)?; // panel
        let kind = r.u8()?;
        let size = match kind {
            0 | 9 => morph_size + 4,
            1 => vsize + 12,
            2 => bsize + 28,
            3..=7 => vsize + 16,
            8 => msize + 113,
            10 => rsize + 25,
            _ => return Err(format!("{DAMAGED} (unknown morph type)")),
        };
        let n = r.count("morph offsets", MAX_MORPH_OFFSETS, size)?;
        total = total.checked_add(n).filter(|&t| t <= MAX_MORPH_OFFSETS).ok_or_else(|| format!("The model has more than {MAX_MORPH_OFFSETS} morph offsets"))?;
        let k = match kind {
            1 => {
                let mut offs = Vec::with_capacity(n);
                for _ in 0..n {
                    let v = r.vertex(vsize)?;
                    if v as usize >= nv {
                        return Err(format!("{DAMAGED} (a morph moves a vertex that does not exist)"));
                    }
                    offs.push((v, r.vec()?));
                }
                Kind::Vertex(offs)
            }
            0 => Kind::Group((0..n).map(|_| Ok((r.index(morph_size)?, r.f32()?))).collect::<Result<_, String>>()?),
            _ => {
                r.skip(n * size)?; // bone, UV, material, flip and impulse morphs: not used
                Kind::Other
            }
        };
        raw.push((if name.trim().is_empty() { name_en } else { name }, k));
    }
    // Group morphs of vertex morphs become vertex morphs (members of other kinds are left out); one morph per name.
    let mut morphs = Vec::new();
    let mut names = HashSet::new();
    for (name, k) in &raw {
        let offsets = match k {
            Kind::Vertex(o) => o.clone(),
            Kind::Group(members) => {
                let mut sum: BTreeMap<u32, [f32; 3]> = BTreeMap::new();
                for &(m, ratio) in members {
                    if let Some((_, Kind::Vertex(o))) = usize::try_from(m).ok().and_then(|m| raw.get(m)) {
                        total = total.checked_add(o.len()).filter(|&t| t <= MAX_MORPH_OFFSETS).ok_or_else(|| format!("The model has more than {MAX_MORPH_OFFSETS} morph offsets"))?;
                        for &(v, d) in o {
                            sum.entry(v).or_default().iter_mut().zip(d).for_each(|(a, b)| *a += ratio * b);
                        }
                    }
                }
                sum.into_iter().collect()
            }
            Kind::Other => continue,
        };
        if !name.trim().is_empty() && !offsets.is_empty() && names.insert(name.clone()) {
            morphs.push(Morph { name: name.clone(), offsets });
        }
    }
    Ok(Pmx { version, name, name_en, comment, comment_en, vertices, indices, textures, materials, bones, morphs })
}

/// A texture path from the PMX as folder and file names below the model's folder: relative, `\` or `/` between the
/// names, no `..`, drive letter, UNC or device path, Windows device name (CON, NUL, COM1 ...) or name ending in a dot
/// or space (which Windows would quietly change). The error says why a path is refused.
pub fn rel_path(p: &str) -> Result<Vec<String>, &'static str> {
    let refused = "the path is not inside the model's folder";
    if p.starts_with(['/', '\\']) || p.contains([':', '\0']) {
        return Err(refused);
    }
    let mut out = Vec::new();
    for c in p.split(['/', '\\']) {
        match c {
            "" | "." => continue,
            ".." => return Err(refused),
            _ => {}
        }
        let stem = c.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
        let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
        if device || c.ends_with(['.', ' ']) || c.chars().any(char::is_control) {
            return Err("the file name is not allowed");
        }
        out.push(c.to_string());
    }
    if out.is_empty() {
        return Err("no file name");
    }
    Ok(out)
}

/// A usable texture: its bytes as they go into the model, their MIME type and whether its alpha may matter.
#[derive(Debug, Clone)]
pub struct Tex {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub alpha: bool,
}

/// Width and height from a PNG, JPEG, WebP or AVIF header, within the side limit.
fn texture_size(b: &[u8]) -> Result<(u32, u32), String> {
    if b.get(4..8) == Some(b"ftyp") {
        return model3d::avif_size(b);
    }
    crate::rig::sniff_image(b).map(|(_, w, h)| (w, h))
}

/// A PNG has alpha if its colour type has it or it has a transparency chunk before its image data.
fn png_alpha(b: &[u8]) -> bool {
    if matches!(b.get(25), Some(4 | 6)) {
        return true;
    }
    let mut i = 8usize;
    while let Some(len) = b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]) as usize) {
        match b.get(i + 4..i + 8) {
            Some(b"tRNS") => return true,
            Some(b"IDAT") | None => return false,
            _ => i = i.saturating_add(12).saturating_add(len),
        }
    }
    false
}

/// A texture file, told by its content (a sphere map `.sph`/`.spa` is an ordinary image): PNG, JPEG, WebP and AVIF are
/// kept as they are; BMP, TGA (which has no signature, so it is tried last), TIFF and GIF are decoded with the `image`
/// crate under `MAX_DECODE_BYTES` and `rig::MAX_SIDE` and stored as PNG, with alpha only if it is used. The error is the
/// reason shown for a missing texture.
pub fn texture(raw: Vec<u8>) -> Result<Tex, String> {
    use image::ImageFormat;
    let mime = if raw.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if raw.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if raw.starts_with(b"RIFF") && raw.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if raw.get(4..8) == Some(b"ftyp") {
        Some("image/avif")
    } else {
        None
    };
    if let Some(mime) = mime {
        texture_size(&raw)?;
        let alpha = match mime {
            "image/png" => png_alpha(&raw),
            "image/jpeg" => false,
            _ => true,
        };
        return Ok(Tex { bytes: raw, mime, alpha });
    }
    if raw.starts_with(b"DDS ") {
        return Err("DDS textures are not supported".into());
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(&raw)).with_guessed_format().map_err(|e| e.to_string())?;
    if reader.format().is_none() {
        reader.set_format(ImageFormat::Tga);
    }
    if !matches!(reader.format(), Some(ImageFormat::Bmp | ImageFormat::Tga | ImageFormat::Tiff | ImageFormat::Gif)) {
        return Err("the image format is not supported (use PNG, JPEG, BMP, TGA or TIFF)".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(crate::rig::MAX_SIDE);
    limits.max_image_height = Some(crate::rig::MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    let img = reader.decode().map_err(|e| format!("the image cannot be read ({e})"))?;
    // Many 32-bit BMP and TGA files carry an alpha channel that is all 0 or all 255: such alpha is dropped.
    let rgba = img.has_alpha().then(|| img.to_rgba8()).filter(|p| {
        let mut a = p.pixels().map(|p| p.0[3]);
        let first = a.next().unwrap_or(255);
        (first != 255 && first != 0) || a.any(|x| x != first)
    });
    let mut out = std::io::Cursor::new(Vec::new());
    let encoded = match &rgba {
        Some(p) => p.write_to(&mut out, ImageFormat::Png),
        None => img.to_rgb8().write_to(&mut out, ImageFormat::Png),
    };
    encoded.map_err(|e| format!("the image cannot be converted ({e})"))?;
    let bytes = out.into_inner();
    if bytes.len() as u64 > MAX_EMBEDDED_IMAGE_BYTES {
        return Err(format!("the converted image is larger than {} MB", MAX_EMBEDDED_IMAGE_BYTES / 1024 / 1024));
    }
    Ok(Tex { bytes, mime: "image/png", alpha: rgba.is_some() })
}

/// `texture`, then counted against `MAX_TEXTURE_GPU_BYTES` with the textures before it (`gpu`, added to).
pub(crate) fn use_texture(raw: Vec<u8>, gpu: &mut u64) -> Result<Tex, String> {
    let tex = texture(raw)?;
    let (w, h) = texture_size(&tex.bytes)?;
    let need = u64::from(w) * u64::from(h) * 16 / 3;
    if *gpu + need > MAX_TEXTURE_GPU_BYTES {
        return Err(format!("all textures together would need more than {} MB of graphics memory", MAX_TEXTURE_GPU_BYTES / 1024 / 1024));
    }
    *gpu += need;
    Ok(tex)
}

/// Reads the texture `comps` (from `rel_path`) of the model; at most `left` bytes. The error is the reason it is missing.
pub(crate) type Fetch<'a> = dyn FnMut(&[String], u64) -> Result<Vec<u8>, String> + 'a;

/// Reads at most `max` bytes, however large the reader claims to be; more is an error.
fn read_capped(r: impl Read, max: u64, too_large: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    r.take(max.saturating_add(1)).read_to_end(&mut buf).map_err(|e| format!("cannot be read ({e})"))?;
    if buf.len() as u64 > max {
        return Err(too_large.into());
    }
    Ok(buf)
}

const OVER_TOTAL: &str = "the model with its textures is larger than 200 MB";

/// Converts a PMX model with the textures `fetch` finds into the binary glTF that is stored (see the module docs).
pub fn convert(pmx: &[u8], fetch: &mut Fetch) -> Result<Vec<u8>, String> {
    let p = parse(pmx)?;
    let mut left = MAX_MODEL_BYTES.saturating_sub(pmx.len() as u64);
    let used: BTreeSet<usize> = p.materials.iter().filter(|m| m.indices > 0).filter_map(|m| m.texture).collect();
    let mut textures: Vec<Option<Tex>> = (0..p.textures.len()).map(|_| None).collect();
    let mut missing = Vec::new();
    let mut gpu = 0u64;
    for t in used {
        let path = &p.textures[t];
        let got = rel_path(path).map_err(String::from).and_then(|c| fetch(&c, left)).and_then(|raw| {
            left -= (raw.len() as u64).min(left);
            use_texture(raw, &mut gpu)
        });
        match got {
            Ok(tex) => textures[t] = Some(tex),
            Err(why) => missing.push(format!("{}: {why}", path.chars().filter(|c| !c.is_control()).take(200).collect::<String>())),
        }
    }
    to_glb(&p, &textures, &missing)
}

/// MMD coordinates (left-handed, about 8 cm units) to glTF's (right-handed, metres): z turns round.
fn point(v: [f32; 3]) -> [f32; 3] {
    [v[0] * METRES_PER_UNIT, v[1] * METRES_PER_UNIT, -v[2] * METRES_PER_UNIT]
}

/// The binary chunk and its views and accessors while a model is written.
#[derive(Default)]
struct Bin {
    bin: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Bin {
    fn view(&mut self, data: &[u8]) -> usize {
        while !self.bin.len().is_multiple_of(4) {
            self.bin.push(0);
        }
        self.views.push(json!({ "buffer": 0, "byteOffset": self.bin.len(), "byteLength": data.len() }));
        self.bin.extend_from_slice(data);
        self.views.len() - 1
    }
    fn accessor(&mut self, a: Value) -> usize {
        self.accessors.push(a);
        self.accessors.len() - 1
    }
    /// Float vectors as one accessor; with `bounds`, its min and max (glTF needs them on positions).
    fn floats<const N: usize>(&mut self, items: impl Iterator<Item = [f32; N]>, kind: &str, bounds: bool) -> usize {
        let (mut data, mut lo, mut hi, mut n) = (Vec::new(), [f32::MAX; N], [f32::MIN; N], 0usize);
        for v in items {
            for (i, x) in v.into_iter().enumerate() {
                data.extend(x.to_le_bytes());
                (lo[i], hi[i]) = (lo[i].min(x), hi[i].max(x));
            }
            n += 1;
        }
        let view = self.view(&data);
        let mut a = json!({ "bufferView": view, "componentType": 5126, "count": n, "type": kind });
        if bounds && n > 0 {
            (a["min"], a["max"]) = (json!(lo.to_vec()), json!(hi.to_vec()));
        }
        self.accessor(a)
    }
}

/// The glTF model for `p`: one mesh per material over the vertices it uses, all sharing one skin of every bone.
pub fn to_glb(p: &Pmx, textures: &[Option<Tex>], missing: &[String]) -> Result<Vec<u8>, String> {
    let nv = p.vertices.len();
    let mut b = Bin::default();
    // Each material's own vertices (in first use), its triangles turned round (the axes are mirrored), and for every
    // vertex the meshes it is in with its index there, so morphs are split up by mesh in one pass.
    let mut slot = vec![u32::MAX; nv];
    let mut uses: Vec<Vec<(u32, u32)>> = (0..nv).map(|_| Vec::new()).collect();
    let mut meshes = Vec::new();
    let mut start = 0;
    for (mi, m) in p.materials.iter().enumerate() {
        let tri = &p.indices[start..start + m.indices];
        start += m.indices;
        if tri.is_empty() {
            continue;
        }
        let mesh = meshes.len() as u32;
        let (mut verts, mut idx) = (Vec::new(), Vec::with_capacity(tri.len()));
        for t in tri.as_chunks::<3>().0 {
            for v in [t[0], t[2], t[1]] {
                let s = &mut slot[v as usize];
                if *s == u32::MAX {
                    *s = verts.len() as u32;
                    uses[v as usize].push((mesh, *s));
                    verts.push(v);
                }
                idx.push(*s);
            }
        }
        for &v in &verts {
            slot[v as usize] = u32::MAX;
        }
        meshes.push((mi, verts, idx));
    }
    // Per mesh: (morph, its offsets as (index in the mesh, offset)).
    type Offsets = Vec<(u32, [f32; 3])>;
    let mut targets: Vec<Vec<(usize, Offsets)>> = (0..meshes.len()).map(|_| Vec::new()).collect();
    for (k, morph) in p.morphs.iter().enumerate() {
        let mut per: BTreeMap<u32, BTreeMap<u32, [f32; 3]>> = BTreeMap::new();
        for &(v, d) in &morph.offsets {
            for &(mesh, local) in &uses[v as usize] {
                per.entry(mesh).or_default().entry(local).or_default().iter_mut().zip(d).for_each(|(a, x)| *a += x);
            }
        }
        for (mesh, offs) in per {
            targets[mesh as usize].push((k, offs.into_iter().collect()));
        }
    }
    drop(uses);

    let mut images = Vec::new();
    let mut gl_textures = Vec::new();
    let mut texture_index = vec![None; textures.len()];
    let mut avif = false;
    for (i, t) in textures.iter().enumerate() {
        let Some(t) = t else { continue };
        let view = b.view(&t.bytes);
        images.push(json!({ "bufferView": view, "mimeType": t.mime }));
        let source = images.len() - 1;
        gl_textures.push(if t.mime == "image/avif" {
            avif = true;
            json!({ "extensions": { "EXT_texture_avif": { "source": source } } })
        } else {
            json!({ "source": source })
        });
        texture_index[i] = Some(gl_textures.len() - 1);
    }

    let mut gl_meshes = Vec::new();
    let mut materials = Vec::new();
    let mut nodes: Vec<Value> = Vec::new();
    let nb = p.bones.len();
    // Bones first (node i = bone i), then one node per mesh.
    let mut parent: Vec<Option<usize>> = p.bones.iter().map(|b| b.parent).collect();
    for i in 0..nb {
        // A parent chain that loops (damaged file) is cut: the bone becomes a root.
        let (mut cur, mut steps) = (parent[i], 0);
        while let Some(c) = cur {
            if c == i || steps > nb {
                parent[i] = None;
                break;
            }
            (cur, steps) = (parent[c], steps + 1);
        }
    }
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); nb];
    for (i, par) in parent.iter().enumerate() {
        if let Some(pa) = par {
            children[*pa].push(i);
        }
    }
    for (i, bone) in p.bones.iter().enumerate() {
        let at = point(bone.pos);
        let base = parent[i].map_or([0.0; 3], |pa| point(p.bones[pa].pos));
        let mut n = json!({ "name": if bone.name.is_empty() { format!("bone{i}") } else { bone.name.clone() }, "translation": [at[0] - base[0], at[1] - base[1], at[2] - base[2]] });
        if !children[i].is_empty() {
            n["children"] = json!(children[i]);
        }
        nodes.push(n);
    }
    // Bones have no rotation in the rest pose: each inverse bind matrix is a translation back to the origin.
    let ibm = b.floats(p.bones.iter().map(|bone| {
        let at = point(bone.pos);
        let mut m = [0.0f32; 16];
        (m[0], m[5], m[10], m[15]) = (1.0, 1.0, 1.0, 1.0);
        (m[12], m[13], m[14]) = (-at[0], -at[1], -at[2]);
        m
    }), "MAT4", false);

    for ((mi, verts, idx), morphs) in meshes.iter().zip(&targets) {
        let m = &p.materials[*mi];
        let vx = |v: &u32| &p.vertices[*v as usize];
        let pos = b.floats(verts.iter().map(|v| point(vx(v).pos)), "VEC3", true);
        let normal = b.floats(verts.iter().map(|v| {
            let n = vx(v).normal;
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if len > 1e-6 { [n[0] / len, n[1] / len, -n[2] / len] } else { [0.0, 1.0, 0.0] }
        }), "VEC3", false);
        let uv = b.floats(verts.iter().map(|v| vx(v).uv), "VEC2", false);
        let weights = b.floats(verts.iter().map(|v| {
            let w = vx(v).weights;
            let sum: f32 = w.iter().sum();
            if sum > 1e-6 { w.map(|x| x / sum) } else { [1.0, 0.0, 0.0, 0.0] }
        }), "VEC4", false);
        let joints: Vec<u8> = verts.iter().flat_map(|v| vx(v).joints.map(|j| u16::try_from(j).unwrap_or(0))).flat_map(u16::to_le_bytes).collect();
        let jv = b.view(&joints);
        let joints = b.accessor(json!({ "bufferView": jv, "componentType": 5123, "count": verts.len(), "type": "VEC4" }));
        let iv = b.view(&idx.iter().flat_map(|i| i.to_le_bytes()).collect::<Vec<_>>());
        let indices = b.accessor(json!({ "bufferView": iv, "componentType": 5125, "count": idx.len(), "type": "SCALAR" }));
        // Morph targets as sparse accessors: only the vertices a morph moves are stored.
        let mut gl_targets = Vec::new();
        let mut names = Vec::new();
        for (k, offs) in morphs {
            let (mut lo, mut hi) = ([0.0f32; 3], [0.0f32; 3]);
            let mut values = Vec::with_capacity(offs.len() * 12);
            for (_, d) in offs {
                let d = point(*d);
                for i in 0..3 {
                    (lo[i], hi[i]) = (lo[i].min(d[i]), hi[i].max(d[i]));
                }
                values.extend(d.iter().flat_map(|x| x.to_le_bytes()));
            }
            let ix = b.view(&offs.iter().flat_map(|(i, _)| i.to_le_bytes()).collect::<Vec<_>>());
            let vals = b.view(&values);
            let a = b.accessor(json!({ "componentType": 5126, "count": verts.len(), "type": "VEC3", "min": lo, "max": hi,
                "sparse": { "count": offs.len(), "indices": { "bufferView": ix, "componentType": 5125 }, "values": { "bufferView": vals } } }));
            gl_targets.push(json!({ "POSITION": a }));
            names.push(p.morphs[*k].name.clone());
        }
        let mut prim = json!({ "attributes": { "POSITION": pos, "NORMAL": normal, "TEXCOORD_0": uv, "JOINTS_0": joints, "WEIGHTS_0": weights }, "indices": indices, "material": materials.len() });
        let mut mesh = json!({ "name": m.name, "primitives": [] });
        if !gl_targets.is_empty() {
            prim["targets"] = json!(gl_targets);
            mesh["extras"] = json!({ "targetNames": names });
        }
        mesh["primitives"] = json!([prim]);
        gl_meshes.push(mesh);
        // MMD draws every material blended in its order; three keeps that order for blended meshes at the same place.
        let texture = m.texture.and_then(|t| textures[t].as_ref());
        let mut pbr = json!({ "baseColorFactor": m.diffuse, "metallicFactor": 0.0, "roughnessFactor": 1.0 });
        if let Some(t) = m.texture.and_then(|t| texture_index[t]) {
            pbr["baseColorTexture"] = json!({ "index": t });
        }
        let blend = m.diffuse[3] < 0.999 || texture.is_some_and(|t| t.alpha);
        materials.push(json!({ "name": m.name, "pbrMetallicRoughness": pbr, "doubleSided": m.double_sided, "alphaMode": if blend { "BLEND" } else { "OPAQUE" } }));
        nodes.push(json!({ "name": m.name, "mesh": gl_meshes.len() - 1, "skin": 0 }));
    }
    if gl_meshes.is_empty() {
        return Err("The model has no faces".into());
    }
    let roots: Vec<usize> = (0..nb).filter(|&i| parent[i].is_none()).chain(nb..nodes.len()).collect();
    let mut gltf = json!({
        "asset": { "version": "2.0", "generator": "Talkerbox PMX import", "extras": { MARKER: {
            "version": p.version, "name": p.name, "nameEn": p.name_en, "comment": p.comment, "commentEn": p.comment_en, "missingTextures": missing,
        } } },
        "scene": 0,
        "scenes": [{ "nodes": roots }],
        "nodes": nodes,
        "skins": [{ "joints": (0..nb).collect::<Vec<_>>(), "inverseBindMatrices": ibm }],
        "meshes": gl_meshes,
        "materials": materials,
    });
    if !images.is_empty() {
        (gltf["images"], gltf["textures"]) = (json!(images), json!(gl_textures));
    }
    if avif {
        gltf["extensionsUsed"] = json!(["EXT_texture_avif"]);
    }
    (gltf["accessors"], gltf["bufferViews"]) = (json!(b.accessors), json!(b.views));
    gltf["buffers"] = json!([{ "byteLength": b.bin.len() }]);
    if b.bin.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The converted model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    Ok(model3d::write_glb(&gltf, &b.bin))
}

/// A `.pmx` file the user picked: its textures are read from its folder tree (`folder_fetch`).
pub fn from_folder(pmx: &[u8], src: &Path) -> Result<Vec<u8>, String> {
    convert(pmx, &mut *folder_fetch(src)?)
}

/// Reads the textures of the model file `src` (MMD or FBX) from its folder tree, never from outside it (the canonical
/// path of each must lie under the canonical folder, so links that lead out are refused too).
pub(crate) fn folder_fetch(src: &Path) -> Result<Box<Fetch<'static>>, String> {
    let dir = src.parent().ok_or("The model has no folder")?;
    let root = std::fs::canonicalize(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(Box::new(move |comps: &[String], left: u64| {
        let path: PathBuf = comps.iter().fold(root.clone(), |p, c| p.join(c));
        // Windows file names ignore case, so a path written in another case is found as it is.
        let real = std::fs::canonicalize(&path).map_err(|_| "file not found".to_string())?;
        if !real.starts_with(&root) {
            return Err("the file is outside the model's folder".into());
        }
        let f = std::fs::File::open(&real).map_err(|_| "file not found".to_string())?;
        let meta = f.metadata().map_err(|e| format!("cannot be read ({e})"))?;
        if !meta.is_file() {
            return Err("not a file".into());
        }
        if meta.len() > left {
            return Err(OVER_TOTAL.into());
        }
        read_capped(f, left, OVER_TOTAL)
    }))
}

/// Lookup key of a zip entry name: `/` between names, lower case (Unicode names; others byte by byte as ASCII).
fn zip_key(raw: &[u8]) -> Vec<u8> {
    let s: Vec<u8> = raw.iter().map(|&c| if c == b'\\' { b'/' } else { c }).collect();
    match String::from_utf8(s) {
        Ok(t) => t.to_lowercase().into_bytes(),
        Err(e) => e.into_bytes().to_ascii_lowercase(),
    }
}

/// A `.zip` with an MMD model (the largest `.pmx` in it) or an FBX model (the largest `.fbx`; a zip with both is
/// refused) and its textures. Nothing is unpacked to disk: entries are only found by name below the model's folder in
/// the zip (so names with `..` or absolute paths are never used) and read with their declared size as the limit; at
/// most `MAX_ZIP_ENTRIES` entries and 200 MB for the model and its textures. Entry names that are not Unicode (often
/// Shift-JIS from Japanese Windows) are compared byte by byte, so a texture with a Japanese name in such a zip is
/// reported missing.
pub(crate) struct Zipped {
    z: zip::ZipArchive<std::fs::File>,
    index: HashMap<Vec<u8>, usize>,
    /// Lookup key of the model's folder in the zip.
    dir: Vec<u8>,
    odd_names: bool,
    /// The model file's bytes and name; `fbx`: it is an `.fbx` file, else a `.pmx` file.
    pub bytes: Vec<u8>,
    pub name: String,
    pub fbx: bool,
}

impl Zipped {
    pub fn open(src: &Path) -> Result<Zipped, String> {
        let f = std::fs::File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
        if f.metadata().map_err(|e| e.to_string())?.len() > MAX_MODEL_BYTES {
            return Err(format!("The zip file is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
        }
        let mut z = zip::ZipArchive::new(f).map_err(|_| "The file is not a readable zip file".to_string())?;
        if z.len() > MAX_ZIP_ENTRIES {
            return Err(format!("The zip file has {} entries; at most {MAX_ZIP_ENTRIES} are supported", z.len()));
        }
        let mut index = HashMap::new();
        // The largest .pmx and the largest .fbx: (entry, size, raw name).
        let mut found: [Option<(usize, u64, Vec<u8>)>; 2] = [None, None];
        let mut odd_names = false;
        let mut other = None;
        for i in 0..z.len() {
            let e = z.by_index_raw(i).map_err(|e| format!("The zip file is damaged ({e})"))?;
            if e.is_dir() {
                continue;
            }
            odd_names |= std::str::from_utf8(e.name_raw()).is_err();
            let key = zip_key(e.name_raw());
            let file = key.rsplit(|&c| c == b'/').next().unwrap_or_default();
            if let Some(k) = [&b".pmx"[..], b".fbx"].iter().position(|x| file.ends_with(x)) {
                if found[k].as_ref().is_none_or(|(_, size, _)| e.size() > *size) {
                    found[k] = Some((i, e.size(), e.name_raw().to_vec()));
                }
            } else if file.ends_with(b".pmd") {
                other = Some(not_pmx(b"Pmd").unwrap_or_default());
            } else if file == b"rig.json" {
                other = other.or(Some("The zip file contains no .pmx or .fbx model (a Talkerbox character file must keep its .tbavatar extension)"));
            }
            index.insert(key, i);
        }
        let (fbx, (mi, _, raw_name)) = match found {
            [Some(_), Some(_)] => return Err("The zip file contains both a .pmx and an .fbx model; import one of them on its own".into()),
            [Some(p), None] => (false, p),
            [None, Some(f)] => (true, f),
            [None, None] => return Err(other.unwrap_or("The zip file contains no .pmx or .fbx model").into()),
        };
        let bytes = read_entry(&mut z, mi, MAX_MODEL_BYTES).map_err(|e| format!("The {} model {e}", if fbx { ".fbx" } else { ".pmx" }))?;
        let key = zip_key(&raw_name);
        let dir = key[..key.iter().rposition(|&c| c == b'/').map_or(0, |p| p + 1)].to_vec();
        let name = String::from_utf8_lossy(&raw_name).rsplit(['/', '\\']).next().unwrap_or_default().to_string();
        Ok(Zipped { z, index, dir, odd_names, bytes, name, fbx })
    }

    /// A texture below the model's folder in the zip (`Fetch`).
    pub fn fetch(&mut self, comps: &[String], left: u64) -> Result<Vec<u8>, String> {
        let mut k = self.dir.clone();
        k.extend(zip_key(comps.join("/").as_bytes()));
        match self.index.get(&k) {
            Some(&i) => read_entry(&mut self.z, i, left),
            None if self.odd_names => Err("file not found (the zip's file names are not Unicode; unpack it and import the model file instead)".into()),
            None => Err("file not found".into()),
        }
    }
}

/// A zip entry, at most `left` bytes and exactly its declared size.
fn read_entry(z: &mut zip::ZipArchive<std::fs::File>, i: usize, left: u64) -> Result<Vec<u8>, String> {
    let e = z.by_index(i).map_err(|e| format!("cannot be read from the zip ({e})"))?;
    let declared = e.size();
    if declared > left {
        return Err(OVER_TOTAL.into());
    }
    let buf = read_capped(e, declared, "its size in the zip is wrong")?;
    if buf.len() as u64 != declared {
        return Err("its size in the zip is wrong".into());
    }
    Ok(buf)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Writes PMX fields.
    struct W {
        b: Vec<u8>,
        utf8: bool,
    }
    impl W {
        fn u8(&mut self, v: u8) {
            self.b.push(v);
        }
        fn i32(&mut self, v: i32) {
            self.b.extend(v.to_le_bytes());
        }
        fn f32s(&mut self, v: &[f32]) {
            for x in v {
                self.b.extend(x.to_le_bytes());
            }
        }
        fn text(&mut self, s: &str) {
            let bytes: Vec<u8> = if self.utf8 { s.as_bytes().to_vec() } else { s.encode_utf16().flat_map(u16::to_le_bytes).collect() };
            self.i32(bytes.len() as i32);
            self.b.extend(bytes);
        }
        /// Indices are written with 2 bytes (vertex: unsigned; others signed).
        fn idx(&mut self, v: i32) {
            self.b.extend((v as i16).to_le_bytes());
        }
    }

    /// Bones of the test figure (glTF axes before conversion: front +z, the figure's left +x; MMD units).
    pub const BONES: [(&str, [f32; 3], i32); 22] = [
        ("センター", [0.0, 8.0, 0.0], -1),
        ("上半身", [0.0, 10.0, 0.0], 0),
        ("上半身2", [0.0, 12.0, 0.0], 1),
        ("首", [0.0, 15.0, 0.0], 2),
        ("頭", [0.0, 16.0, 0.0], 3),
        ("左肩", [1.0, 14.5, 0.0], 2),
        ("左腕", [1.5, 14.5, 0.0], 5),
        ("左ひじ", [4.0, 12.0, 0.0], 6),
        ("左手首", [6.5, 9.5, 0.0], 7),
        ("右肩", [-1.0, 14.5, 0.0], 2),
        ("右腕", [-1.5, 14.5, 0.0], 9),
        ("右ひじ", [-4.0, 12.0, 0.0], 10),
        ("右手首", [-6.5, 9.5, 0.0], 11),
        ("下半身", [0.0, 10.0, 0.0], 0),
        ("左足", [0.9, 9.0, 0.0], 13),
        ("左ひざ", [0.9, 5.0, 0.0], 14),
        ("左足首", [0.9, 1.0, 0.0], 15),
        ("左つま先", [0.9, 0.0, 1.5], 16),
        ("右足", [-0.9, 9.0, 0.0], 13),
        ("右ひざ", [-0.9, 5.0, 0.0], 18),
        ("右足首", [-0.9, 1.0, 0.0], 19),
        ("左足ＩＫ", [0.9, 1.0, 0.0], -1),
    ];
    /// Texture table: BMP and TGA in `tex/` (written with both separators), a missing file, one outside the folder
    /// and a built-in toon name that is only used as a toon texture.
    pub const TEXTURES: [&str; 5] = ["tex\\body.bmp", "./tex/arms.tga", "tex\\gone.png", "..\\secret.png", "toon01.bmp"];
    pub const COMMENT: &str = "利用規約: 改変可\r\n再配布禁止\u{7}";

    /// Boxes (min, max, bone, material) of the figure, in glTF axes.
    fn boxes() -> Vec<([f32; 3], [f32; 3], i32, i32)> {
        vec![
            ([-1.5, 9.0, -0.8], [1.5, 15.0, 0.8], 2, 0),   // torso
            ([-1.2, 15.0, -1.2], [1.2, 18.0, 1.2], 4, 0),  // head
            ([1.5, 12.0, -0.4], [4.0, 14.5, 0.4], 6, 1),   // left upper arm
            ([4.0, 9.5, -0.4], [6.5, 12.0, 0.4], 7, 1),    // left forearm
            ([-4.0, 12.0, -0.4], [-1.5, 14.5, 0.4], 10, 1),
            ([-6.5, 9.5, -0.4], [-4.0, 12.0, 0.4], 11, 1),
            ([0.3, 1.0, -0.5], [1.5, 9.0, 0.5], 14, 2),    // left leg
            ([-1.5, 1.0, -0.5], [-0.3, 9.0, 0.5], 18, 2),
            ([0.3, 0.0, -0.5], [1.5, 1.0, 1.5], 16, 2),    // feet, longer to the front
            ([-1.5, 0.0, -0.5], [-0.3, 1.0, 1.5], 20, 2),
            ([-0.6, 16.5, 1.2], [0.6, 17.0, 1.3], 4, 3),   // eyes, in front of the head
        ]
    }

    /// A box's 8 corners (bit 0: x, bit 1: y, bit 2: z) and 12 triangles, counter-clockwise seen from outside (glTF).
    fn cuboid(lo: [f32; 3], hi: [f32; 3]) -> (Vec<[f32; 3]>, Vec<[u32; 3]>) {
        let corners: Vec<[f32; 3]> = (0..8).map(|i| [if i & 1 == 0 { lo[0] } else { hi[0] }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }]).collect();
        let mut tris = Vec::new();
        for a in 0..3 {
            let (u, v) = ((a + 1) % 3, (a + 2) % 3);
            for s in 0..2u32 {
                let c = |bu: u32, bv: u32| (s << a) | (bu << u) | (bv << v);
                let q = [c(0, 0), c(1, 0), c(1, 1), c(0, 1)];
                // u x v points along +a; on the low side the turn is reversed so the face looks outwards.
                let t = if s == 1 { [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] } else { [[q[0], q[2], q[1]], [q[0], q[3], q[2]]] };
                tris.extend(t);
            }
        }
        (corners, tris)
    }

    /// The test figure as a PMX 2.0 file (UTF-16 or UTF-8 texts): every coordinate written in MMD's left-handed axes
    /// (z turned round, triangles clockwise), IK, inherit and tail-bone flags, vertex, group, bone and material morphs.
    pub fn fixture(utf8: bool) -> Vec<u8> {
        let mut w = W { b: b"PMX ".to_vec(), utf8 };
        w.f32s(&[2.0]);
        w.u8(8);
        for g in [u8::from(utf8), 1, 2, 2, 2, 2, 2, 2] {
            w.u8(g);
        }
        w.text("テスト人形");
        w.text("Test figure");
        w.text(COMMENT);
        w.text("Terms: free to edit.");
        let mmd = |p: [f32; 3]| [p[0], p[1], -p[2]];
        let (mut verts, mut faces, mut counts) = (Vec::new(), vec![Vec::new(); 4], [0i32; 4]);
        for (lo, hi, bone, mat) in boxes() {
            let (c, t) = cuboid(lo, hi);
            let base = verts.len() as u32;
            let centre = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0];
            for p in c {
                verts.push((p, [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]], bone));
            }
            for [a, b, c] in t {
                faces[mat as usize].push([base + a, base + c, base + b]); // clockwise in MMD's axes
            }
            counts[mat as usize] += 36;
        }
        w.i32(verts.len() as i32);
        for (i, (p, n, bone)) in verts.iter().enumerate() {
            w.f32s(&mmd(*p));
            w.f32s(&mmd(*n));
            w.f32s(&[p[0] / 8.0, 1.0 - p[1] / 18.0]);
            w.f32s(&[0.0; 4]); // the one extra UV
            if i % 2 == 0 {
                w.u8(0); // BDEF1
                w.idx(*bone);
            } else {
                w.u8(1); // BDEF2 with a null second bone
                w.idx(*bone);
                w.idx(-1);
                w.f32s(&[1.0]);
            }
            w.f32s(&[1.0]); // edge size
        }
        w.i32(counts.iter().sum());
        for f in faces.iter().flatten().flatten() {
            w.b.extend((*f as u16).to_le_bytes());
        }
        w.i32(TEXTURES.len() as i32);
        for t in TEXTURES {
            w.text(t);
        }
        // body (BMP, toon texture 4), arms (TGA, built-in toon), legs (missing texture), eyes (outside the folder).
        w.i32(4);
        for (i, (name, tex)) in [("body", 0), ("arms", 1), ("legs", 2), ("eyes", 3)].into_iter().enumerate() {
            w.text(name);
            w.text("");
            w.f32s(&[1.0, 1.0, 1.0, 1.0, 0.1, 0.1, 0.1, 5.0, 0.5, 0.5, 0.5]);
            w.u8(if i == 3 { 1 } else { 0 });
            w.f32s(&[0.0, 0.0, 0.0, 1.0, 1.0]);
            w.idx(tex);
            w.idx(if i == 0 { 4 } else { -1 });
            w.u8(0);
            if i == 0 {
                w.u8(0);
                w.idx(4);
            } else {
                w.u8(1);
                w.u8(0);
            }
            w.text("");
            w.i32(counts[i]);
        }
        w.i32(BONES.len() as i32);
        for (i, (name, pos, parent)) in BONES.iter().enumerate() {
            w.text(name);
            w.text("");
            w.f32s(&mmd(*pos));
            w.idx(*parent);
            w.i32(0);
            let flags: u16 = match i {
                3 => 0x0001,          // tail is a bone
                7 => 0x0100 | 0x0400, // inherited rotation, fixed axis
                21 => 0x0020 | 0x0800 | 0x2000,
                _ => 0,
            };
            w.b.extend(flags.to_le_bytes());
            if flags & 1 != 0 {
                w.idx(4);
            } else {
                w.f32s(&[0.0, 1.0, 0.0]);
            }
            if flags & 0x0300 != 0 {
                w.idx(6);
                w.f32s(&[0.5]);
            }
            if flags & 0x0400 != 0 {
                w.f32s(&[1.0, 0.0, 0.0]);
            }
            if flags & 0x0800 != 0 {
                w.f32s(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0]);
            }
            if flags & 0x2000 != 0 {
                w.i32(0);
            }
            if flags & 0x0020 != 0 {
                w.idx(16);
                w.i32(40);
                w.f32s(&[2.0]);
                w.i32(2);
                w.idx(15);
                w.u8(1);
                w.f32s(&[-3.1, 0.0, 0.0, -0.01, 0.0, 0.0]);
                w.idx(14);
                w.u8(0);
            }
        }
        // Head box: vertices 8..16; eyes: the last 8.
        let eyes = verts.len() as i32 - 8;
        let vertex = |w: &mut W, name: &str, list: &[(i32, [f32; 3])]| {
            w.text(name);
            w.text("");
            w.u8(1);
            w.u8(1);
            w.i32(list.len() as i32);
            for (v, d) in list {
                w.b.extend((*v as u16).to_le_bytes());
                w.f32s(&mmd(*d));
            }
        };
        let morphs = ["あ", "い", "う", "え", "お", "まばたき", "笑い"];
        w.i32(morphs.len() as i32 + 3);
        for (k, name) in morphs.iter().enumerate() {
            let list: Vec<(i32, [f32; 3])> = if *name == "まばたき" {
                (eyes..eyes + 8).map(|v| (v, [0.0, -0.2, 0.0])).collect()
            } else {
                [8, 9, 12, 13].iter().map(|&v| (v, [0.0, -0.1 * (k + 1) as f32, 0.05])).collect()
            };
            vertex(&mut w, name, &list);
        }
        // Group: half of あ and all of まばたき; a bone morph and a material morph (skipped).
        w.text("怒り");
        w.text("angry");
        w.u8(4);
        w.u8(0);
        w.i32(2);
        w.idx(0);
        w.f32s(&[0.5]);
        w.idx(5);
        w.f32s(&[1.0]);
        w.text("bone");
        w.text("");
        w.u8(4);
        w.u8(2);
        w.i32(1);
        w.idx(4);
        w.f32s(&[0.0; 7]);
        w.text("material");
        w.text("");
        w.u8(4);
        w.u8(8);
        w.i32(1);
        w.idx(0);
        w.u8(0);
        w.f32s(&[0.0; 28]);
        // Display frames, rigid bodies and joints: none (not read).
        w.i32(0);
        w.i32(0);
        w.i32(0);
        w.b
    }

    pub fn bmp(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x * 60) as u8, (y * 60) as u8, 200]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Bmp).unwrap();
        out.into_inner()
    }

    /// A TGA whose top-left pixel is half transparent red (the rest opaque blue).
    pub fn tga() -> Vec<u8> {
        let img = image::RgbaImage::from_fn(4, 4, |x, y| if (x, y) == (0, 0) { image::Rgba([255, 0, 0, 128]) } else { image::Rgba([0, 0, 255, 255]) });
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Tga).unwrap();
        out.into_inner()
    }

    /// The figure in a folder: `model.pmx` and `tex/body.bmp`, `tex/arms.tga`; `secret.png` lies next to the folder.
    pub fn folder(root: &Path) -> PathBuf {
        let dir = root.join("Figure");
        std::fs::create_dir_all(dir.join("tex")).unwrap();
        std::fs::write(dir.join("model.pmx"), fixture(false)).unwrap();
        std::fs::write(dir.join("tex").join("body.bmp"), bmp(4, 4)).unwrap();
        std::fs::write(dir.join("tex").join("arms.tga"), tga()).unwrap();
        std::fs::write(root.join("secret.png"), model3d::tests::png(4, 4)).unwrap();
        dir.join("model.pmx")
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("talkerbox-pmx-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The converted model of a zip and its .pmx file's name (rig.rs does the same for the app).
    fn from_zip(src: &Path) -> Result<(Vec<u8>, String), String> {
        let mut z = Zipped::open(src)?;
        let bytes = std::mem::take(&mut z.bytes);
        Ok((convert(&bytes, &mut |c: &[String], l: u64| z.fetch(c, l))?, z.name.clone()))
    }

    pub(crate) fn none(_: &[String], _: u64) -> Result<Vec<u8>, String> {
        Err("file not found".into())
    }

    fn json_of(glb: &[u8]) -> Value {
        let len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
        serde_json::from_slice(&glb[20..20 + len]).unwrap()
    }

    #[test]
    fn reads_the_figure() {
        for utf8 in [false, true] {
            let p = parse(&fixture(utf8)).unwrap();
            assert_eq!((p.version, p.name.as_str(), p.name_en.as_str(), p.comment.as_str()), ("2.0", "テスト人形", "Test figure", COMMENT));
            assert_eq!((p.vertices.len(), p.indices.len() / 3, p.textures.len(), p.materials.len(), p.bones.len()), (88, 132, 5, 4, 22));
            assert_eq!(p.textures, TEXTURES);
            assert_eq!(p.bones[7].name, "左ひじ");
            assert_eq!(p.bones[7].parent, Some(6));
            assert_eq!(p.bones[21].parent, None);
            // Vertex morphs, the group as a vertex morph of its members; bone and material morphs left out.
            let names: Vec<&str> = p.morphs.iter().map(|m| m.name.as_str()).collect();
            assert_eq!(names, ["あ", "い", "う", "え", "お", "まばたき", "笑い", "怒り"]);
            let angry = &p.morphs[7];
            assert_eq!(angry.offsets.len(), 12);
            assert_eq!(angry.offsets[0], (8, [0.0, -0.05, -0.025]));
            // A null second bone has no weight.
            assert_eq!((p.vertices[1].joints[1], p.vertices[1].weights[1]), (-1, 0.0));
        }
    }

    #[test]
    fn converts_to_a_valid_model_facing_the_camera() {
        let glb = convert(&fixture(false), &mut none).unwrap();
        let parsed = model3d::parse(&glb, "model.pmx").unwrap().manifest;
        assert_eq!((parsed.format, parsed.file.as_str(), parsed.spec_version.as_str()), (model3d::Format::Pmx, "mmd.glb", "2.0"));
        assert_eq!((parsed.stats.joints, parsed.stats.triangles, parsed.stats.meshes, parsed.stats.images), (22, 132, 4, 0));
        let g = json_of(&glb);
        let nodes = g["nodes"].as_array().unwrap();
        let world = |i: usize| {
            let mut p = [0.0f64; 3];
            let mut cur = Some(i);
            while let Some(c) = cur {
                for (k, v) in p.iter_mut().enumerate() {
                    *v += nodes[c]["translation"][k].as_f64().unwrap();
                }
                cur = nodes.iter().position(|n| n["children"].as_array().is_some_and(|ch| ch.iter().any(|x| x.as_u64() == Some(c as u64))));
            }
            p
        };
        // The figure's left arm is at +x, its toes point to +z (the camera), its head is about 1.3 m high.
        assert!(world(6)[0] > 0.1 && world(10)[0] < -0.1);
        assert!(world(17)[2] > 0.1, "toes to the front: {:?}", world(17));
        assert!((world(4)[1] - 16.0 * 0.08).abs() < 1e-5);
        // Every triangle of every box faces outwards (counter-clockwise from outside) after the axes are turned.
        let bin = &glb[28 + u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize..];
        let acc = |i: u64| -> Vec<u8> {
            let a = &g["accessors"][i as usize];
            let v = &g["bufferViews"][a["bufferView"].as_u64().unwrap() as usize];
            let o = v["byteOffset"].as_u64().unwrap() as usize;
            bin[o..o + v["byteLength"].as_u64().unwrap() as usize].to_vec()
        };
        let f32s = |b: Vec<u8>| b.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect::<Vec<_>>();
        for m in g["meshes"].as_array().unwrap() {
            let prim = &m["primitives"][0];
            let pos = f32s(acc(prim["attributes"]["POSITION"].as_u64().unwrap()));
            let idx: Vec<usize> = acc(prim["indices"].as_u64().unwrap()).as_chunks::<4>().0.iter().map(|c| u32::from_le_bytes(*c) as usize).collect();
            for t in idx.as_chunks::<3>().0 {
                let p = |k: usize| [pos[t[k] * 3], pos[t[k] * 3 + 1], pos[t[k] * 3 + 2]];
                // Each box has 8 vertices in its mesh, in the order of first use: its centre is the mean of its 8.
                let first = t[0] / 8 * 8;
                let mut c = [0.0f32; 3];
                for k in first..first + 8 {
                    for (j, cj) in c.iter_mut().enumerate() {
                        *cj += pos[k * 3 + j] / 8.0;
                    }
                }
                let (a, b, cc) = (p(0), p(1), p(2));
                let (u, v) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]]);
                let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                let out = [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
                assert!(n[0] * out[0] + n[1] * out[1] + n[2] * out[2] > 0.0, "{} faces inwards", m["name"]);
            }
        }
        // Morphs only on the meshes they move: the head (body material) and the eyes.
        let targets = |i: usize| g["meshes"][i]["extras"]["targetNames"].as_array().map_or(0, Vec::len);
        assert_eq!([targets(0), targets(1), targets(2), targets(3)], [7, 0, 0, 2]);
        assert_eq!(g["meshes"][3]["extras"]["targetNames"], json!(["まばたき", "怒り"]));
    }

    #[test]
    fn imports_from_a_folder_with_textures() {
        let root = tmp("folder");
        let src = folder(&root);
        let glb = from_folder(&std::fs::read(&src).unwrap(), &src).unwrap();
        let m = model3d::parse(&glb, "model.pmx").unwrap().manifest;
        assert_eq!(m.stats.images, 2, "BMP and TGA converted");
        assert_eq!(m.meta.name.as_deref(), Some("テスト人形"));
        assert_eq!(m.meta.comment.as_deref(), Some("利用規約: 改変可\n再配布禁止\n\nTerms: free to edit."));
        assert_eq!(m.meta.allow_redistribution, model3d::Allow::Unknown);
        assert_eq!(m.missing_textures, ["tex\\gone.png: file not found", "..\\secret.png: the path is not inside the model's folder"]);
        let g = json_of(&glb);
        assert_eq!(g["images"][0]["mimeType"], "image/png");
        // The TGA's alpha is kept (its material is blended); the BMP has none.
        assert_eq!((g["materials"][0]["alphaMode"].as_str(), g["materials"][1]["alphaMode"].as_str()), (Some("OPAQUE"), Some("BLEND")));
        // Other case on Windows is found; a path through a file or to a folder is not.
        std::fs::rename(src.parent().unwrap().join("tex"), src.parent().unwrap().join("TEX")).unwrap();
        let again = model3d::parse(&from_folder(&std::fs::read(&src).unwrap(), &src).unwrap(), "x").unwrap().manifest;
        assert_eq!(again.stats.images, if cfg!(windows) { 2 } else { 0 });
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn texture_paths_must_stay_inside_the_folder() {
        assert_eq!(rel_path("tex\\a.png").unwrap(), ["tex", "a.png"]);
        assert_eq!(rel_path("./tex//b.bmp").unwrap(), ["tex", "b.bmp"]);
        assert_eq!(rel_path("顔.png").unwrap(), ["顔.png"]);
        for bad in ["..\\a.png", "tex/../../a.png", "C:\\a.png", "c:a.png", "\\\\server\\share\\a.png", "/etc/passwd", "\\a.png", "a.png:stream", "a\0.png", "", ".", "./"] {
            assert!(rel_path(bad).is_err(), "{bad:?}");
        }
        for bad in ["CON", "nul.png", "tex/COM1.bmp", "LPT9.tga", "aux .png", "a.png.", "a.png ", "x\u{1b}.png"] {
            assert!(rel_path(bad).is_err(), "{bad:?}");
        }
        assert!(rel_path("COM10.png").is_ok() && rel_path("console.png").is_ok());
    }

    #[test]
    fn textures_are_sniffed_and_converted() {
        let png_size = |t: &Tex| crate::rig::sniff_image(&t.bytes).unwrap();
        let t = texture(bmp(5, 3)).unwrap();
        assert_eq!((t.mime, t.alpha, png_size(&t)), ("image/png", false, ("png", 5, 3)));
        let t = texture(tga()).unwrap();
        assert!(t.alpha);
        // The TGA's origin is handled: the transparent pixel stays at the top left.
        let back = image::load_from_memory(&t.bytes).unwrap().to_rgba8();
        assert_eq!((back.get_pixel(0, 0).0, back.get_pixel(3, 3).0), ([255, 0, 0, 128], [0, 0, 255, 255]));
        for f in [image::ImageFormat::Tiff, image::ImageFormat::Gif] {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbaImage::from_pixel(6, 2, image::Rgba([9, 9, 9, 255])).write_to(&mut out, f).unwrap();
            let t = texture(out.into_inner()).unwrap();
            assert_eq!((t.alpha, png_size(&t)), (false, ("png", 6, 2)), "{f:?}: opaque alpha is dropped");
        }
        // PNG and JPEG stay as they are; a PNG's alpha is seen from its header or a tRNS chunk.
        let png = model3d::tests::png(8, 8);
        let t = texture(png.clone()).unwrap();
        assert_eq!((t.bytes == png, t.alpha), (true, true));
        let mut rgb = png.clone();
        rgb[25] = 2;
        assert!(!texture(rgb.clone()).unwrap().alpha);
        let mut chunks = rgb.clone();
        chunks.extend([0, 0, 0, 0, 0, 0, 0, 1]); // IHDR's CRC, then the tRNS length
        chunks.extend(b"tRNS\0\0\0\0\0");
        assert!(png_alpha(&chunks));
        let jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xC0, 0, 17, 8, 0, 16, 0, 16, 3];
        assert_eq!(texture(jpg).unwrap().mime, "image/jpeg");
        // Refused with a reason: DDS, too large (by its header), garbage, a truncated BMP.
        assert!(texture(b"DDS |....".to_vec()).err().unwrap().contains("DDS"));
        assert!(texture(model3d::tests::png(9000, 4)).err().unwrap().contains("8192"));
        let mut huge = bmp(4, 4);
        huge[18..22].copy_from_slice(&9000i32.to_le_bytes());
        assert!(texture(huge).is_err());
        let mut tall = bmp(4, 4);
        tall[18..22].copy_from_slice(&8192i32.to_le_bytes());
        tall[22..26].copy_from_slice(&8192i32.to_le_bytes());
        assert!(texture(tall).is_err(), "a header claiming 8192 x 8192 with no data");
        assert!(texture(b"just some text, not an image".to_vec()).is_err());
        assert!(texture(Vec::new()).is_err());
    }

    /// The figure in a zip below `prefix`, with `extra` entries.
    pub fn zipped(prefix: &str, extra: &[(&str, Vec<u8>)]) -> Vec<u8> {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let files = [(format!("{prefix}Figure.pmx"), fixture(false)), (format!("{prefix}Tex/Body.bmp"), bmp(4, 4)), (format!("{prefix}tex\\arms.tga"), tga())];
        for (name, bytes) in files.iter().map(|(n, b)| (n.as_str(), b.clone())).chain(extra.iter().cloned()) {
            z.start_file(name, o).unwrap();
            z.write_all(&bytes).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn imports_from_a_zip() {
        let root = tmp("zip");
        let f = root.join("figure.zip");
        // A smaller .pmx is not chosen; a texture name outside the model's folder in the zip is never used.
        std::fs::write(&f, zipped("Model/", &[("small.pmx", b"PMX tiny".to_vec()), ("secret.png", model3d::tests::png(4, 4)), ("../secret.png", model3d::tests::png(4, 4))])).unwrap();
        let (glb, name) = from_zip(&f).unwrap();
        assert_eq!(name, "Figure.pmx");
        let m = model3d::parse(&glb, &name).unwrap().manifest;
        assert_eq!(m.stats.images, 2, "found in another case and with a backslash");
        assert_eq!(m.missing_textures.len(), 2);
        assert!(m.missing_textures[1].contains("not inside"));
        // No model, a Talkerbox file, a PMD, not a zip, too many entries.
        let err = |bytes: Vec<u8>| {
            std::fs::write(&f, bytes).unwrap();
            from_zip(&f).err().unwrap_or_default()
        };
        let only = |entries: &[(&str, Vec<u8>)]| {
            use std::io::Write;
            let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            for (n, b) in entries {
                z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(b).unwrap();
            }
            z.finish().unwrap().into_inner()
        };
        assert!(err(only(&[("readme.txt", b"hi".to_vec())])).contains("no .pmx or .fbx model"));
        assert!(err(only(&[("rig.json", b"{}".to_vec())])).contains(".tbavatar"));
        assert!(err(only(&[("old/model.pmd", b"Pmd".to_vec())])).contains("PMD"));
        assert!(err(b"PK\x03\x04 not really".to_vec()).contains("not a readable zip"));
        let many: Vec<(String, Vec<u8>)> = (0..=MAX_ZIP_ENTRIES).map(|i| (format!("f{i}"), Vec::new())).collect();
        assert!(err(only(&many.iter().map(|(n, b)| (n.as_str(), b.clone())).collect::<Vec<_>>())).contains("entries"));
        // A damaged pmx inside, and a texture whose stored size lies (its CRC or length no longer matches).
        assert!(err(only(&[("a.pmx", b"PMX \0\0\0\x40".to_vec())])).contains("damaged"));
        let good = zipped("", &[]);
        // Central directory record of Tex/Body.bmp (46 bytes before its name, the last copy of the name): its size lies.
        let name = good.windows(12).rposition(|w| w == b"Tex/Body.bmp").unwrap();
        let mut lie = good.clone();
        lie[name - 46 + 24..name - 46 + 28].copy_from_slice(&1u32.to_le_bytes());
        std::fs::write(&f, &lie).unwrap();
        let (glb, _) = from_zip(&f).unwrap();
        let m = model3d::parse(&glb, "x").unwrap().manifest;
        assert_eq!(m.missing_textures.len(), 3, "{:?}", m.missing_textures);
        assert!(m.missing_textures[0].starts_with("tex\\body.bmp: "));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn caps_and_damage_are_refused() {
        let base = fixture(false);
        // The vertex count sits after the header (17 bytes) and the four texts.
        let p = parse(&base).unwrap();
        let texts = [p.name.as_str(), p.name_en.as_str(), p.comment.as_str(), p.comment_en.as_str()].iter().map(|t| 4 + t.encode_utf16().count() * 2).sum::<usize>();
        let at = 17 + texts;
        let with = |v: i32| {
            let mut b = base.clone();
            b[at..at + 4].copy_from_slice(&v.to_le_bytes());
            parse(&b).err().unwrap_or_default()
        };
        assert!(with(MAX_VERTICES as i32 + 1).contains("at most"));
        assert!(with(100_000).contains("damaged"), "more vertices than the file holds");
        assert!(with(-1).contains("damaged"));
        let mut b = base.clone();
        b[4..8].copy_from_slice(&1.0f32.to_le_bytes());
        assert!(parse(&b).unwrap_err().contains("version"));
        let mut b = base.clone();
        b[9] = 2; // text encoding
        assert!(parse(&b).unwrap_err().contains("header"));
        let mut b = base.clone();
        b[11] = 3; // vertex index size
        assert!(parse(&b).unwrap_err().contains("header"));
        assert!(parse(b"Pmd\0\0\x80\x3f").unwrap_err().contains("PMD"));
        assert!(parse(b"Vocaloid Motion Data 0002").unwrap_err().contains("motion"));
        assert!(parse(b"glTF").unwrap_err().contains("Not an MMD model"));
        // A long text is refused before it is read.
        let mut b = base.clone();
        b[17..21].copy_from_slice(&(MAX_TEXT_BYTES as i32 + 2).to_le_bytes());
        assert!(parse(&b).unwrap_err().contains("longer"));
    }

    #[test]
    fn damage_never_panics() {
        let base = fixture(false);
        for n in 0..base.len() {
            let _ = convert(&base[..n], &mut none);
        }
        // Up to the morphs everything is needed: every cut before them fails cleanly.
        assert!(parse(&base[..base.len() - 200]).is_err());
        let mut seed = 0xA076_1D64_78BD_642Fu64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for _ in 0..20_000 {
            let mut b = base.clone();
            for _ in 0..1 + next() % 4 {
                let i = (next() % b.len() as u64) as usize;
                b[i] = next() as u8;
            }
            if let Ok(glb) = convert(&b, &mut none) {
                let _ = model3d::parse(&glb, "x");
            }
        }
    }

    /// The converted figure without textures is the node test's fixture (tests/fixtures/mmd-figure.glb). Rewrite it after
    /// a change of the converter with `TALKERBOX_WRITE_FIXTURES=1 cargo test pmx`.
    #[test]
    fn ts_fixture_is_current() {
        let glb = convert(&fixture(false), &mut none).unwrap();
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/mmd-figure.glb");
        if std::env::var_os("TALKERBOX_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &glb).unwrap();
        }
        assert!(std::fs::read(&path).unwrap() == glb, "tests/fixtures/mmd-figure.glb is outdated");
    }

    /// Writes the test figure as files for a manual check: `TALKERBOX_PMX_OUT=<folder> cargo test pmx -- --ignored`
    /// (`Figure/model.pmx` with its textures, `figure.zip`, and `figure.glb` as converted).
    #[test]
    #[ignore]
    fn write_test_figure() {
        let out = PathBuf::from(std::env::var("TALKERBOX_PMX_OUT").expect("set TALKERBOX_PMX_OUT"));
        std::fs::create_dir_all(&out).unwrap();
        let src = folder(&out);
        std::fs::write(out.join("figure.zip"), zipped("Figure/", &[])).unwrap();
        std::fs::write(out.join("figure.glb"), from_folder(&std::fs::read(&src).unwrap(), &src).unwrap()).unwrap();
    }
}
