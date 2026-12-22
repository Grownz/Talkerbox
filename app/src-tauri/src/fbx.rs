//! FBX models (binary FBX 7.1 to 7.7), imported from an `.fbx` file (external textures are read from its folder) or
//! from a `.zip` that holds one. FBX's scene graph (pre- and post-rotations, pivots, unit scale, skin clusters, blend
//! shapes) is converted by three.js's FBXLoader in the main window (src/lib/fbxConvert.ts), which sends the result back
//! as a binary glTF. Rust does what touches files and memory: `prepare` walks the whole node tree under caps before a
//! byte reaches the webview (every offset and length checked, every zlib-compressed array inflated to prove its
//! declared size, so a decompression bomb never reaches FBXLoader's inflater), reads the scene information and loads
//! the textures the materials use: embedded or by path below the model's folder, PNG, JPEG, WebP and AVIF as they are,
//! BMP, TGA, TIFF and GIF converted like MMD textures (pmx.rs), anything else reported missing. `finish` puts those
//! textures and the metadata into the converted model, which `model3d::parse` then checks like any glTF model before it
//! is stored as `fbx.glb` (`model3d::Format::Fbx`). The original FBX file is not kept. Not supported: ASCII FBX, FBX
//! before 7.1 (FBX 2011), animation clips, cameras and lights.

use crate::model3d::{self, MAX_EMBEDDED_IMAGE_BYTES, MAX_MODEL_BYTES, MAX_TEXTURES};
use crate::pmx::{self, Fetch, Tex};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::io::Read;

/// Oldest and newest FBX version read (FBX 2011 to FBX 2020).
pub const MIN_VERSION: u32 = 7100;
pub const MAX_VERSION: u32 = 7700;
/// Node records in the file; each property line (`P`) is one. Real character files have well under 200 000.
pub const MAX_NODES: usize = 2_000_000;
/// Properties of all node records together.
pub const MAX_PROPERTIES: usize = 16_000_000;
/// Nesting of node records (real files: under 10).
pub const MAX_DEPTH: usize = 32;
/// Values in one array property (a mesh of a million vertices has 3 million coordinates).
pub const MAX_ARRAY_ELEMENTS: u64 = 32 * 1024 * 1024;
/// Bytes of all array properties together once decoded (compressed ones inflated); FBXLoader holds them all in memory.
pub const MAX_DECODED_ARRAY_BYTES: u64 = 512 * 1024 * 1024;
/// Embedded images (`Content` of `Video` nodes); each at most `model3d::MAX_EMBEDDED_IMAGE_BYTES`.
pub const MAX_EMBEDDED_TEXTURES: usize = 256;
/// Key in `asset.extras` of a converted model: marks it as an FBX model and carries its FBX version, scene information
/// and the textures that are missing (read by `model3d::parse`, so a packaged model keeps them).
pub const MARKER: &str = "talkerboxFbx";
/// Key in a material's `extras` of the model fbxConvert.ts sends: the FBX ids of its base colour and normal textures.
pub const TEXTURE_KEY: &str = "talkerboxTextures";
const MAGIC: &[u8] = b"Kaydara FBX Binary  \0\x1a\0";
const DAMAGED: &str = "The FBX file is damaged";
/// Material properties whose texture the converted model keeps, as FBXLoader reads them: base colour, normal map.
const SLOTS: [&str; 4] = ["DiffuseColor", "Maya|TEX_color_map", "NormalMap", "Maya|TEX_normal_map"];

/// A property value as far as it is used here; floats and arrays are only checked.
#[derive(Debug)]
pub enum Prop<'a> {
    Int(i64),
    Str(&'a [u8]),
    Raw(&'a [u8]),
    Other,
}

#[derive(Debug)]
pub struct Node<'a> {
    pub name: &'a [u8],
    pub props: Vec<Prop<'a>>,
    pub kids: Vec<Node<'a>>,
}

impl<'a> Node<'a> {
    fn kid(&self, name: &str) -> Option<&Node<'a>> {
        self.kids.iter().find(|k| k.name == name.as_bytes())
    }
    fn int(&self, i: usize) -> Option<i64> {
        match self.props.get(i)? {
            Prop::Int(v) => Some(*v),
            _ => None,
        }
    }
    /// String property `i` up to its first NUL (FBX writes object names as `Name\0\x01Class`), as FBXLoader reads it.
    fn text(&self, i: usize) -> Option<String> {
        match self.props.get(i)? {
            Prop::Str(s) => Some(String::from_utf8_lossy(s.split(|&c| c == 0).next().unwrap_or_default()).into_owned()),
            _ => None,
        }
    }
    /// The non-empty string of a child that holds one (`FileName`, `Title` ...).
    fn kid_text(&self, name: &str) -> Option<String> {
        self.kid(name)?.text(0).filter(|s| !s.trim().is_empty())
    }
    /// The string value of a `Properties70` entry (`P`: name, type, label, flags, value).
    fn p70(&self, name: &str) -> Option<String> {
        self.kid("Properties70")?.kids.iter().find(|p| p.text(0).as_deref() == Some(name))?.text(4).filter(|s| !s.trim().is_empty())
    }
}

/// A binary FBX file's version and top-level node records.
#[derive(Debug)]
pub struct Fbx<'a> {
    pub version: u32,
    pub nodes: Vec<Node<'a>>,
}

struct Walk<'a> {
    b: &'a [u8],
    i: usize,
    /// FBX 7.5 and newer: 64-bit offsets and counts in node records.
    wide: bool,
    nodes: usize,
    props: usize,
    decoded: u64,
    embedded: usize,
}

fn damaged() -> String {
    DAMAGED.to_string()
}

impl<'a> Walk<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.i.checked_add(n).filter(|&e| e <= self.b.len()).ok_or_else(damaged)?;
        let s = &self.b[self.i..end];
        self.i = end;
        Ok(s)
    }
    fn le<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let mut a = [0; N];
        a.copy_from_slice(self.take(N)?);
        Ok(a)
    }
    fn u32(&mut self) -> Result<u32, String> {
        self.le().map(u32::from_le_bytes)
    }
    fn word(&mut self) -> Result<u64, String> {
        if self.wide { self.le().map(u64::from_le_bytes) } else { self.u32().map(u64::from) }
    }

    /// The node records up to `end` or a null record, and whether a null record ended them. Each record must fill its
    /// space exactly (properties, then its own records), so FBXLoader, which reads them in order, reads the same.
    fn list(&mut self, end: usize, depth: usize) -> Result<(Vec<Node<'a>>, bool), String> {
        if depth > MAX_DEPTH {
            return Err(format!("{DAMAGED} (its nodes are nested more than {MAX_DEPTH} deep)"));
        }
        let mut out = Vec::new();
        while self.i < end {
            let (end_at, count, len) = (self.word()?, self.word()?, self.word()?);
            let name_len = usize::from(self.le::<1>()?[0]);
            if end_at == 0 {
                return if count == 0 && len == 0 && name_len == 0 { Ok((out, true)) } else { Err(damaged()) };
            }
            self.nodes += 1;
            if self.nodes > MAX_NODES {
                return Err(format!("The FBX file has more than {MAX_NODES} nodes"));
            }
            let name = self.take(name_len)?;
            let end_at = usize::try_from(end_at).ok().filter(|&e| e >= self.i && e <= end).ok_or_else(damaged)?;
            let props_end = usize::try_from(len).ok().and_then(|l| self.i.checked_add(l)).filter(|&p| p <= end_at).ok_or_else(damaged)?;
            // Each property takes at least 2 bytes: a count the record cannot hold is refused before anything is allocated.
            let count = usize::try_from(count).ok().filter(|&n| n.saturating_mul(2) <= props_end - self.i).ok_or_else(damaged)?;
            self.props += count;
            if self.props > MAX_PROPERTIES {
                return Err(format!("The FBX file has more than {MAX_PROPERTIES} properties"));
            }
            let mut props = Vec::with_capacity(count);
            for _ in 0..count {
                props.push(self.prop()?);
            }
            if self.i != props_end {
                return Err(damaged());
            }
            let mut kids = Vec::new();
            if self.i < end_at {
                kids = self.list(end_at, depth + 1)?.0;
                if self.i != end_at {
                    return Err(damaged());
                }
            }
            if let (b"Content", Some(Prop::Raw(r))) = (name, props.first()) {
                self.embedded += usize::from(!r.is_empty());
                if self.embedded > MAX_EMBEDDED_TEXTURES {
                    return Err(format!("The FBX file has more than {MAX_EMBEDDED_TEXTURES} embedded images"));
                }
                if r.len() as u64 > MAX_EMBEDDED_IMAGE_BYTES {
                    return Err(format!("An image embedded in the FBX file is larger than {} MB", MAX_EMBEDDED_IMAGE_BYTES / 1024 / 1024));
                }
            }
            out.push(Node { name, props, kids });
        }
        Ok((out, false))
    }

    fn prop(&mut self) -> Result<Prop<'a>, String> {
        let t = self.le::<1>()?[0];
        Ok(match t {
            b'C' => Prop::Int(i64::from(self.le::<1>()?[0])),
            b'Y' => Prop::Int(i64::from(i16::from_le_bytes(self.le()?))),
            b'I' => Prop::Int(i64::from(i32::from_le_bytes(self.le()?))),
            b'L' => Prop::Int(i64::from_le_bytes(self.le()?)),
            b'F' => self.le::<4>().map(|_| Prop::Other)?,
            b'D' => self.le::<8>().map(|_| Prop::Other)?,
            b'S' | b'R' => {
                let n = self.u32()? as usize;
                let s = self.take(n)?;
                if t == b'S' { Prop::Str(s) } else { Prop::Raw(s) }
            }
            b'b' | b'c' | b'd' | b'f' | b'i' | b'l' => {
                self.array(if matches!(t, b'b' | b'c') { 1 } else if matches!(t, b'f' | b'i') { 4 } else { 8 })?;
                Prop::Other
            }
            _ => return Err(format!("{DAMAGED} (unknown property type)")),
        })
    }

    /// An array of `count` values of `size` bytes: stored as they are, or zlib-compressed (inflated here only to count
    /// its bytes, stopping one past the declared size, so this takes no memory).
    fn array(&mut self, size: u64) -> Result<(), String> {
        let (count, encoding, stored) = (u64::from(self.u32()?), self.u32()?, self.u32()? as usize);
        if count > MAX_ARRAY_ELEMENTS {
            return Err(format!("The FBX file has an array of {count} values; at most {MAX_ARRAY_ELEMENTS} are supported"));
        }
        let bytes = count * size;
        self.decoded += bytes;
        if self.decoded > MAX_DECODED_ARRAY_BYTES {
            return Err(format!("The FBX file's data would take more than {} MB of memory once unpacked", MAX_DECODED_ARRAY_BYTES / 1024 / 1024));
        }
        let data = self.take(stored)?;
        let ok = match encoding {
            0 => stored as u64 == bytes,
            1 => std::io::copy(&mut flate2::read::ZlibDecoder::new(data).take(bytes + 1), &mut std::io::sink()).is_ok_and(|n| n == bytes),
            _ => false,
        };
        if ok { Ok(()) } else { Err(format!("{DAMAGED} (an array does not have its declared size)")) }
    }
}

/// The image embedded in a `Video` node.
fn content<'a>(v: &Node<'a>) -> Option<&'a [u8]> {
    match v.kid("Content")?.props.first()? {
        Prop::Raw(r) if !r.is_empty() => Some(r),
        _ => None,
    }
}

/// Whether a file starts like an FBX file, binary or ASCII (the rest is checked by `parse`).
pub fn sniff(head: &[u8]) -> bool {
    head.starts_with(&MAGIC[..18]) || head.starts_with(b"; FBX")
}

/// `7.4` for 7400.
fn version_text(v: u32) -> String {
    format!("{}.{}", v / 1000, v % 1000 / 100)
}

/// Reads and checks every node record of a binary FBX file (see the module docs); damage is an error, never a panic.
pub fn parse(b: &[u8]) -> Result<Fbx<'_>, String> {
    if b.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    if !b.starts_with(MAGIC) {
        let head = &b[..b.len().min(4096)];
        return Err(if head.starts_with(b"; FBX") || head.windows(19).any(|w| w == b"FBXHeaderExtension:") {
            "ASCII FBX files are not supported; export the model as binary FBX"
        } else {
            "Not an FBX model (the file is not a binary FBX file)"
        }
        .into());
    }
    let mut w = Walk { b, i: MAGIC.len(), wide: false, nodes: 0, props: 0, decoded: 0, embedded: 0 };
    let version = w.u32()?;
    if !(MIN_VERSION..=MAX_VERSION).contains(&version) {
        return Err(format!("FBX version {} is not supported; export the model as binary FBX 7.1 to 7.7 (FBX 2011 to 2020)", version_text(version)));
    }
    w.wide = version >= 7500;
    let (nodes, closed) = w.list(b.len(), 0)?;
    // FBXLoader reads top-level records until the footer is near (BinaryParser.endOfContent): after the closing null
    // record nothing may be left that it would still read as a record.
    let near = |at: usize| if b.len().is_multiple_of(16) { ((at + 176) & !0xf) >= b.len() } else { at + 176 >= b.len() };
    if !closed || !near(w.i) {
        return Err(format!("{DAMAGED} (it does not end like an FBX file)"));
    }
    Ok(Fbx { version, nodes })
}

/// A checked FBX model waiting for its conversion in the main window: the file itself (taken by `avatar_fbx_source`),
/// the textures its materials use by FBX object id, and the marker for the converted model.
#[derive(Debug, Clone)]
pub struct Prepared {
    /// The file name to show (the `.fbx` file's).
    pub name: String,
    pub fbx: Vec<u8>,
    marker: Value,
    textures: Vec<Shared>,
}

/// An image with the FBX object ids of the textures that use it.
type Shared = (Vec<i64>, Tex);

/// Checks an FBX model (`parse`; it must have a skin) and reads the base colour and normal textures of its materials:
/// embedded (also from another video of the same file name, as FBXLoader shares them), or else external by
/// `external`. Missing or unusable textures are listed, not fatal.
pub fn prepare(fbx: Vec<u8>, name: String, fetch: &mut Fetch) -> Result<Prepared, String> {
    let (marker, textures) = {
        let f = parse(&fbx)?;
        let top = |n: &str| f.nodes.iter().find(|x| x.name == n.as_bytes());
        let objects = top("Objects").map_or(&[][..], |o| o.kids.as_slice());
        if !objects.iter().any(|o| o.name == b"Deformer" && o.text(2).as_deref() == Some("Skin")) {
            return Err("The model has no skeleton (skin); only rigged models can be used".into());
        }
        let by_id: HashMap<i64, &Node> = objects.iter().filter_map(|o| Some((o.int(0)?, o))).collect();
        let kind = |id: i64| by_id.get(&id).map(|n| n.name);
        // (child, parent, property) of every connection.
        let links: Vec<(i64, i64, Option<String>)> = top("Connections").map_or(Vec::new(), |c| c.kids.iter().filter_map(|k| Some((k.int(1)?, k.int(2)?, k.text(3)))).collect());
        // The first child of each kind of every object.
        let mut first: HashMap<(i64, &[u8]), i64> = HashMap::new();
        for (child, parent, _) in &links {
            if let Some(k) = kind(*child) {
                first.entry((*parent, k)).or_insert(*child);
            }
        }
        let first_child = |parent: i64, what: &'static [u8]| first.get(&(parent, what)).copied();
        let mut wanted = BTreeSet::new();
        for (child, parent, slot) in &links {
            if kind(*parent) == Some(b"Material") && slot.as_deref().is_some_and(|s| SLOTS.contains(&s)) {
                // Of a layered texture FBXLoader uses the first texture.
                let tex = if kind(*child) == Some(b"LayeredTexture") { first_child(*child, b"Texture") } else { Some(*child).filter(|&c| kind(c) == Some(b"Texture")) };
                wanted.extend(tex);
            }
        }
        if wanted.len() > MAX_TEXTURES {
            return Err(format!("The model has {} textures; at most {MAX_TEXTURES} are supported", wanted.len()));
        }
        let video_file = |v: &Node| v.kid_text("RelativeFilename").or_else(|| v.kid_text("Filename"));
        let videos: Vec<&Node> = objects.iter().filter(|o| o.name == b"Video").collect();
        let mut left = MAX_MODEL_BYTES.saturating_sub(fbx.len() as u64);
        let (mut gpu, mut textures, mut missing) = (0u64, Vec::<Shared>::new(), Vec::new());
        // Many texture objects often share one image: it is loaded and stored once, by the address of the video that holds it or the
        // file names it is looked up by.
        let mut loaded: HashMap<(usize, Vec<String>), Result<usize, String>> = HashMap::new();
        for id in wanted {
            let Some(tex) = by_id.get(&id) else { continue };
            let video = first_child(id, b"Video").and_then(|v| by_id.get(&v));
            let names: Vec<String> = [video.and_then(|v| v.kid_text("RelativeFilename")), video.and_then(|v| v.kid_text("Filename")), tex.kid_text("RelativeFilename"), tex.kid_text("FileName")]
                .into_iter()
                .flatten()
                .collect();
            let holder = video.copied().filter(|v| content(v).is_some()).or_else(|| {
                let file = video.and_then(|v| video_file(v))?;
                videos.iter().copied().find(|v| content(v).is_some() && video_file(v).as_deref() == Some(file.as_str()))
            });
            let key = match holder {
                Some(v) => (std::ptr::from_ref(v) as usize, Vec::new()),
                None => (0, names.clone()),
            };
            let got = loaded.entry(key).or_insert_with(|| {
                let raw = match holder.and_then(content) {
                    Some(raw) => raw.to_vec(),
                    None => external(&names, fetch, &mut left)?,
                };
                textures.push((Vec::new(), pmx::use_texture(raw, &mut gpu)?));
                Ok(textures.len() - 1)
            });
            match got {
                Ok(t) => textures[*t].0.push(id),
                Err(why) => {
                    let shown = names.first().cloned().or_else(|| tex.text(1)).unwrap_or_default();
                    let line = format!("{}: {why}", shown.chars().filter(|c| !c.is_control()).take(200).collect::<String>());
                    if !missing.contains(&line) {
                        missing.push(line);
                    }
                }
            }
        }
        let header = top("FBXHeaderExtension");
        let info = header.and_then(|h| h.kid("SceneInfo"));
        let meta = info.and_then(|i| i.kid("MetaData"));
        let app = info.map(|i| [i.p70("Original|ApplicationName"), i.p70("Original|ApplicationVersion")].into_iter().flatten().collect::<Vec<_>>().join(" "));
        let creator = top("Creator").or_else(|| header.and_then(|h| h.kid("Creator"))).and_then(|c| c.text(0)).filter(|s| !s.trim().is_empty());
        let generator = [app.filter(|a| !a.is_empty()), creator].into_iter().flatten().collect::<Vec<_>>().join("; ");
        let text = |k: &str| meta.and_then(|m| m.kid_text(k));
        let marker = json!({
            "version": version_text(f.version), "name": text("Title"), "author": text("Author"), "comment": text("Comment"),
            "generator": generator, "missingTextures": missing,
        });
        (marker, textures)
    };
    Ok(Prepared { name, fbx, marker, textures })
}

/// An external texture: the path as written if it is relative (`pmx::rel_path` rules), then the bare file name next to
/// the model (exporters often write absolute paths from the artist's computer). The error is the last reason.
fn external(names: &[String], fetch: &mut Fetch, left: &mut u64) -> Result<Vec<u8>, String> {
    let bare: Vec<String> = names.iter().filter_map(|n| n.rsplit(['/', '\\']).next().map(str::to_string)).collect();
    let mut why = "no file name".to_string();
    let mut tried: Vec<Vec<String>> = Vec::new();
    for n in names.iter().chain(&bare) {
        match pmx::rel_path(n) {
            Ok(c) if !tried.contains(&c) => {
                match fetch(&c, *left) {
                    Ok(raw) => {
                        *left -= (raw.len() as u64).min(*left);
                        return Ok(raw);
                    }
                    Err(e) => why = e,
                }
                tried.push(c);
            }
            Ok(_) => {}
            Err(e) => why = e.into(),
        }
    }
    Err(why)
}

/// The converted model fbxConvert.ts sent, with the prepared textures as base colour and normal textures of the
/// materials that name them (`TEXTURE_KEY`, removed) and the marker in `asset.extras`. Only JSON is changed and image
/// data appended; `model3d::parse` checks the result.
pub fn finish(p: Prepared, glb: &[u8]) -> Result<Vec<u8>, String> {
    if glb.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The converted model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    let (json, bin) = model3d::glb_chunks(glb)?;
    let mut g: Value = serde_json::from_slice(json).map_err(|e| format!("The converted model is damaged ({e})"))?;
    if !g.is_object() || !g["asset"].is_object() {
        return Err("The converted model is damaged (no asset)".into());
    }
    let mut bin = bin.to_vec();
    let list = |g: &Value, k: &str| g[k].as_array().cloned().unwrap_or_default();
    let (mut images, mut textures, mut views) = (list(&g, "images"), list(&g, "textures"), list(&g, "bufferViews"));
    let mut index: HashMap<usize, usize> = HashMap::new();
    // FBXLoader's ids are JavaScript numbers: compared as such.
    let by_id: HashMap<u64, usize> = p.textures.iter().enumerate().flat_map(|(i, (ids, _))| ids.iter().map(move |id| ((*id as f64).to_bits(), i))).collect();
    let mut avif = false;
    for m in g["materials"].as_array_mut().into_iter().flatten().filter(|m| m.is_object()) {
        let slots = m["extras"].as_object_mut().and_then(|e| e.remove(TEXTURE_KEY));
        if m["extras"].as_object().is_some_and(serde_json::Map::is_empty) || m["extras"].is_null() {
            m.as_object_mut().map(|o| o.remove("extras"));
        }
        for (slot, normal) in [("base", false), ("normal", true)] {
            let Some(id) = slots.as_ref().and_then(|s| s.get(slot)).and_then(Value::as_f64) else { continue };
            let Some(&i) = by_id.get(&id.to_bits()) else { continue };
            let t = &p.textures[i].1;
            let ti = *index.entry(i).or_insert_with(|| {
                while !bin.len().is_multiple_of(4) {
                    bin.push(0);
                }
                views.push(json!({ "buffer": 0, "byteOffset": bin.len(), "byteLength": t.bytes.len() }));
                bin.extend_from_slice(&t.bytes);
                images.push(json!({ "bufferView": views.len() - 1, "mimeType": t.mime }));
                let source = images.len() - 1;
                avif |= t.mime == "image/avif";
                textures.push(if t.mime == "image/avif" { json!({ "extensions": { "EXT_texture_avif": { "source": source } } }) } else { json!({ "source": source }) });
                textures.len() - 1
            });
            if normal {
                m["normalTexture"] = json!({ "index": ti });
            } else {
                if !m["pbrMetallicRoughness"].is_object() {
                    m["pbrMetallicRoughness"] = json!({});
                }
                m["pbrMetallicRoughness"]["baseColorTexture"] = json!({ "index": ti });
            }
        }
    }
    if !images.is_empty() {
        (g["images"], g["textures"]) = (json!(images), json!(textures));
    }
    if avif {
        let mut used = list(&g, "extensionsUsed");
        if !used.iter().any(|e| e == "EXT_texture_avif") {
            used.push(json!("EXT_texture_avif"));
        }
        g["extensionsUsed"] = json!(used);
    }
    g["bufferViews"] = json!(views);
    if !g["buffers"].as_array().is_some_and(|b| b.len() == 1 && b[0].is_object()) {
        g["buffers"] = json!([{}]);
    }
    g["buffers"][0]["byteLength"] = json!(bin.len());
    g["asset"]["generator"] = json!("Talkerbox FBX import");
    if !g["asset"]["extras"].is_object() {
        g["asset"]["extras"] = json!({});
    }
    g["asset"]["extras"][MARKER] = p.marker;
    if bin.len() as u64 > MAX_MODEL_BYTES {
        return Err(format!("The converted model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    Ok(model3d::write_glb(&g, &bin))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    /// A property for the writer; arrays with `true` are zlib-compressed.
    pub enum P {
        I(i32),
        L(i64),
        D(f64),
        S(Vec<u8>),
        R(Vec<u8>),
        Ds(Vec<f64>, bool),
        Is(Vec<i32>, bool),
    }
    pub struct N {
        pub name: &'static str,
        pub props: Vec<P>,
        pub kids: Vec<N>,
    }
    pub fn n(name: &'static str, props: Vec<P>, kids: Vec<N>) -> N {
        N { name, props, kids }
    }
    fn s(v: &str) -> P {
        P::S(v.as_bytes().to_vec())
    }
    /// An object's name and class as FBX writes them.
    fn named(name: &str, class: &str) -> P {
        P::S(format!("{name}\0\x01{class}").into_bytes())
    }
    /// A child with one value (`Version: 100`).
    fn val(name: &'static str, v: P) -> N {
        n(name, vec![v], vec![])
    }
    /// A `Properties70` entry.
    fn pe(name: &str, ty: &str, values: Vec<P>) -> N {
        let mut props = vec![s(name), s(ty), s(""), s("A")];
        props.extend(values);
        n("P", props, vec![])
    }
    fn p70(entries: Vec<N>) -> N {
        n("Properties70", vec![], entries)
    }
    fn d3(v: [f64; 3]) -> Vec<P> {
        v.map(P::D).into()
    }

    fn put_prop(out: &mut Vec<u8>, p: &P) {
        let array = |out: &mut Vec<u8>, t: u8, count: usize, raw: Vec<u8>, z: bool| {
            let data = if z {
                let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(&raw).unwrap();
                e.finish().unwrap()
            } else {
                raw
            };
            out.push(t);
            out.extend((count as u32).to_le_bytes());
            out.extend(u32::from(z).to_le_bytes());
            out.extend((data.len() as u32).to_le_bytes());
            out.extend(data);
        };
        match p {
            P::I(v) => {
                out.push(b'I');
                out.extend(v.to_le_bytes());
            }
            P::L(v) => {
                out.push(b'L');
                out.extend(v.to_le_bytes());
            }
            P::D(v) => {
                out.push(b'D');
                out.extend(v.to_le_bytes());
            }
            P::S(v) | P::R(v) => {
                out.push(if matches!(p, P::S(_)) { b'S' } else { b'R' });
                out.extend((v.len() as u32).to_le_bytes());
                out.extend(v);
            }
            P::Ds(v, z) => array(out, b'd', v.len(), v.iter().flat_map(|x| x.to_le_bytes()).collect(), *z),
            P::Is(v, z) => array(out, b'i', v.len(), v.iter().flat_map(|x| x.to_le_bytes()).collect(), *z),
        }
    }

    /// A node record: 32-bit offsets and counts, 64-bit ones if `wide` (FBX 7.5 and newer).
    fn put(out: &mut Vec<u8>, node: &N, wide: bool) {
        let w = if wide { 8 } else { 4 };
        let start = out.len();
        out.resize(start + 3 * w, 0);
        out.push(node.name.len() as u8);
        out.extend(node.name.as_bytes());
        let props = out.len();
        for p in &node.props {
            put_prop(out, p);
        }
        let len = out.len() - props;
        if !node.kids.is_empty() {
            for k in &node.kids {
                put(out, k, wide);
            }
            out.resize(out.len() + 3 * w + 1, 0);
        }
        for (k, v) in [out.len(), node.props.len(), len].into_iter().enumerate() {
            let at = start + k * w;
            if wide {
                out[at..at + 8].copy_from_slice(&(v as u64).to_le_bytes());
            } else {
                out[at..at + 4].copy_from_slice(&(v as u32).to_le_bytes());
            }
        }
    }

    /// A binary FBX file: header, records, the closing null record and the footer exporters write.
    pub fn file(version: u32, nodes: &[N]) -> Vec<u8> {
        let wide = version >= 7500;
        let mut out = MAGIC.to_vec();
        out.extend(version.to_le_bytes());
        for node in nodes {
            put(&mut out, node, wide);
        }
        out.resize(out.len() + if wide { 25 } else { 13 }, 0);
        out.extend([0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e]);
        out.extend([0; 4]);
        out.resize(out.len() + 16 - out.len() % 16, 0);
        out.extend(version.to_le_bytes());
        out.resize(out.len() + 120, 0);
        out.extend([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]);
        out
    }

    type M3 = [[f64; 3]; 3];
    const ONE: M3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    fn mul(a: M3, b: M3) -> M3 {
        [0, 1, 2].map(|r| [0, 1, 2].map(|c| (0..3).map(|k| a[r][k] * b[k][c]).sum()))
    }
    fn apply(m: M3, v: [f64; 3]) -> [f64; 3] {
        [0, 1, 2].map(|r| (0..3).map(|k| m[r][k] * v[k]).sum())
    }
    fn transpose(m: M3) -> M3 {
        [0, 1, 2].map(|r| [0, 1, 2].map(|c| m[c][r]))
    }
    fn rot(axis: usize, deg: f64) -> M3 {
        let (s, c) = deg.to_radians().sin_cos();
        match axis {
            0 => [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]],
            1 => [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]],
            _ => [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]],
        }
    }
    /// FBX's default rotation order (XYZ): about x first, then y, then z.
    fn euler(e: [f64; 3]) -> M3 {
        mul(rot(2, e[2]), mul(rot(1, e[1]), rot(0, e[0])))
    }
    /// A 4 x 4 matrix as FBX stores it, column by column.
    fn matrix(r: M3, t: [f64; 3]) -> Vec<f64> {
        let mut m = vec![0.0; 16];
        for c in 0..3 {
            for row in 0..3 {
                m[c * 4 + row] = r[row][c];
            }
            m[12 + c] = t[c];
        }
        m[15] = 1.0;
        m
    }

    /// Bones of the test figure (names after `mixamorig:`; centimetres, y up, facing +z, its left at +x): position,
    /// parent and a pre-rotation about z. The arms' frames are turned by it, so their children's offsets are written in
    /// turned axes and only come out right if the pre-rotation is applied.
    pub const BONES: [(&str, [f64; 3], i32, f64); 22] = [
        ("Hips", [0.0, 100.0, 0.0], -1, 0.0),
        ("Spine", [0.0, 110.0, 0.0], 0, 0.0),
        ("Spine1", [0.0, 120.0, 0.0], 1, 0.0),
        ("Spine2", [0.0, 130.0, 0.0], 2, 0.0),
        ("Neck", [0.0, 150.0, 0.0], 3, 0.0),
        ("Head", [0.0, 160.0, 0.0], 4, 0.0),
        ("LeftShoulder", [5.0, 145.0, 0.0], 3, 0.0),
        ("LeftArm", [15.0, 145.0, 0.0], 6, 90.0),
        ("LeftForeArm", [40.0, 145.0, 0.0], 7, 0.0),
        ("LeftHand", [65.0, 145.0, 0.0], 8, 0.0),
        ("RightShoulder", [-5.0, 145.0, 0.0], 3, 0.0),
        ("RightArm", [-15.0, 145.0, 0.0], 10, -90.0),
        ("RightForeArm", [-40.0, 145.0, 0.0], 11, 0.0),
        ("RightHand", [-65.0, 145.0, 0.0], 12, 0.0),
        ("LeftUpLeg", [10.0, 95.0, 0.0], 0, 0.0),
        ("LeftLeg", [10.0, 52.0, 0.0], 14, 0.0),
        ("LeftFoot", [10.0, 8.0, 0.0], 15, 0.0),
        ("LeftToeBase", [10.0, 2.0, 12.0], 16, 0.0),
        ("RightUpLeg", [-10.0, 95.0, 0.0], 0, 0.0),
        ("RightLeg", [-10.0, 52.0, 0.0], 18, 0.0),
        ("RightFoot", [-10.0, 8.0, 0.0], 19, 0.0),
        ("RightToeBase", [-10.0, 2.0, 12.0], 20, 0.0),
    ];
    /// Boxes (min, max, bone, material): T-pose arms, the eyes in front of the head, a knot on its back.
    const BOXES: [([f64; 3], [f64; 3], usize, usize); 14] = [
        ([-15.0, 95.0, -10.0], [15.0, 150.0, 10.0], 2, 0),
        ([-12.0, 150.0, -12.0], [12.0, 180.0, 12.0], 5, 0),
        ([15.0, 140.0, -5.0], [40.0, 150.0, 5.0], 7, 1),
        ([40.0, 140.0, -5.0], [65.0, 150.0, 5.0], 8, 1),
        ([-40.0, 140.0, -5.0], [-15.0, 150.0, 5.0], 11, 1),
        ([-65.0, 140.0, -5.0], [-40.0, 150.0, 5.0], 12, 1),
        ([5.0, 52.0, -6.0], [15.0, 95.0, 6.0], 14, 2),
        ([5.0, 8.0, -6.0], [15.0, 52.0, 6.0], 15, 2),
        ([-15.0, 52.0, -6.0], [-5.0, 95.0, 6.0], 18, 2),
        ([-15.0, 8.0, -6.0], [-5.0, 52.0, 6.0], 19, 2),
        ([5.0, 0.0, -6.0], [15.0, 8.0, 15.0], 16, 2),
        ([-15.0, 0.0, -6.0], [-5.0, 8.0, 15.0], 20, 2),
        ([-6.0, 166.0, 12.0], [6.0, 169.0, 13.0], 5, 3),
        ([-4.0, 165.0, -14.0], [4.0, 172.0, -12.0], 5, 3),
    ];
    pub const MATERIALS: [&str; 4] = ["Body", "Arms", "Legs", "Eyes"];
    /// Textures (name, file name, relative file name, embedded bytes, material, slot): two embedded PNGs, a TGA by its
    /// relative path, a BMP whose relative path leads out of the folder (found by its bare name), a missing file.
    #[allow(clippy::type_complexity)]
    fn textures() -> [(&'static str, &'static str, &'static str, Vec<u8>, i64, &'static str); 5] {
        [
            ("body", "C:\\Users\\artist\\body.png", "body.png", png(|x, y| if (x + y) % 2 == 0 { [230, 140, 60] } else { [250, 200, 150] }), 0, "DiffuseColor"),
            ("armsNormal", "C:\\Users\\artist\\arms_n.png", "arms_n.png", png(|_, _| [128, 128, 255]), 1, "NormalMap"),
            ("arms", "C:\\Users\\artist\\textures\\arms.tga", "textures\\arms.tga", Vec::new(), 1, "DiffuseColor"),
            ("legs", "D:\\maps\\legs.bmp", "..\\maps\\legs.bmp", Vec::new(), 2, "DiffuseColor"),
            ("eyes", "missing.png", "missing.png", Vec::new(), 3, "DiffuseColor"),
        ]
    }
    /// A 4 x 4 PNG.
    fn png(f: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::RgbImage::from_fn(4, 4, |x, y| image::Rgb(f(x, y))).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    /// FBX object ids, above 2^32 like real ones.
    pub fn id(k: i64) -> i64 {
        2_000_000_000_000 + k
    }

    /// The test figure as a binary FBX file: Mixamo bone names, a skin with a cluster per bone (some without weights),
    /// three blend shapes (`jawOpen`, `blendShape1.eyesClosed`, `mouthSmile`), quads, four Phong materials with the
    /// textures above, a compressed vertex and polygon array, centimetres, an ambient colour (FBXLoader adds a light).
    /// `zup`: FBX 7.5 (64-bit records), z up, and the figure turned to face +y, which FBXLoader turns to face -z.
    pub fn fixture(zup: bool) -> Vec<u8> {
        let turn = if zup { [-90.0, 180.0, 0.0] } else { [0.0; 3] };
        let a = euler(turn);
        let mut frame = [ONE; 22];
        for (i, b) in BONES.iter().enumerate() {
            frame[i] = mul(if b.2 < 0 { ONE } else { frame[b.2 as usize] }, rot(2, b.3));
        }
        let (mut cps, mut pvi, mut normals, mut mats) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        let mut weights: Vec<Vec<(i32, f64)>> = vec![Vec::new(); BONES.len()];
        for (bi, (lo, hi, bone, mat)) in BOXES.iter().enumerate() {
            let base = cps.len() as i32;
            for c in 0..8 {
                cps.push([0, 1, 2].map(|k| if c >> k & 1 == 0 { lo[k] } else { hi[k] }));
                // The head's lower corners follow the neck by half.
                if bi == 1 && c & 2 == 0 {
                    weights[4].push((base + c, 0.5));
                    weights[*bone].push((base + c, 0.5));
                } else {
                    weights[*bone].push((base + c, 1.0));
                }
            }
            for ax in 0..3 {
                let (u, v) = ((ax + 1) % 3, (ax + 2) % 3);
                for side in 0..2 {
                    let k = |bu: i32, bv: i32| base + ((side << ax) | (bu << u) | (bv << v));
                    let q = [k(0, 0), k(1, 0), k(1, 1), k(0, 1)];
                    let q = if side == 1 { q } else { [q[0], q[3], q[2], q[1]] };
                    pvi.extend([q[0], q[1], q[2], !q[3]]);
                    let mut nrm = [0.0; 3];
                    nrm[ax] = if side == 1 { 1.0 } else { -1.0 };
                    for _ in 0..4 {
                        normals.extend(nrm);
                    }
                    mats.push(*mat as i32);
                }
            }
        }
        let uv: Vec<f64> = cps.iter().flat_map(|p| [p[0] / 130.0 + 0.5, p[1] / 180.0]).collect();
        let uvi: Vec<i32> = pvi.iter().map(|&i| if i < 0 { !i } else { i }).collect();
        let element = |name: &'static str, version: i32, mapping: &str, reference: &str, data: Vec<N>| {
            let mut kids = vec![val("Version", P::I(version)), val("Name", s("")), val("MappingInformationType", s(mapping)), val("ReferenceInformationType", s(reference))];
            kids.extend(data);
            n(name, vec![P::I(0)], kids)
        };
        let layer = |t: &str| n("LayerElement", vec![], vec![val("Type", s(t)), val("TypedIndex", P::I(0))]);
        let mut objects = vec![n(
            "Geometry",
            vec![P::L(id(2)), named("Body", "Geometry"), s("Mesh")],
            vec![
                val("GeometryVersion", P::I(124)),
                val("Vertices", P::Ds(cps.iter().flatten().copied().collect(), true)),
                val("PolygonVertexIndex", P::Is(pvi, true)),
                element("LayerElementNormal", 102, "ByPolygonVertex", "Direct", vec![val("Normals", P::Ds(normals, false))]),
                element("LayerElementUV", 101, "ByPolygonVertex", "IndexToDirect", vec![val("UV", P::Ds(uv, false)), val("UVIndex", P::Is(uvi, false))]),
                element("LayerElementMaterial", 101, "ByPolygon", "IndexToDirect", vec![val("Materials", P::Is(mats, false))]),
                n("Layer", vec![P::I(0)], vec![val("Version", P::I(100)), layer("LayerElementNormal"), layer("LayerElementUV"), layer("LayerElementMaterial")]),
            ],
        )];
        // Blend shapes: the head's lower front corners (12, 13) and the eyes (the 13th box: 96 .. 104).
        let shapes: [(&str, Vec<_>); 3] = [
            ("jawOpen", vec![(12, [0.0, -3.0, 0.0]), (13, [0.0, -3.0, 0.0])]),
            ("blendShape1.eyesClosed", (96..104).map(|v| (v, [0.0, -1.5, 0.0])).collect()),
            ("mouthSmile", vec![(12, [-2.0, 1.0, 0.0]), (13, [2.0, 1.0, 0.0])]),
        ];
        objects.push(n("Deformer", vec![P::L(id(4)), named("Body", "Deformer"), s("BlendShape")], vec![val("Version", P::I(100))]));
        for (j, (name, offs)) in shapes.iter().enumerate() {
            let j = j as i64;
            objects.push(n(
                "Geometry",
                vec![P::L(id(400 + j)), named(name, "Geometry"), s("Shape")],
                vec![
                    val("Version", P::I(100)),
                    val("Indexes", P::Is(offs.iter().map(|o| o.0).collect(), false)),
                    val("Vertices", P::Ds(offs.iter().flat_map(|o| o.1).collect(), false)),
                    val("Normals", P::Ds(vec![0.0; offs.len() * 3], false)),
                ],
            ));
            objects.push(n(
                "Deformer",
                vec![P::L(id(300 + j)), named(name, "SubDeformer"), s("BlendShapeChannel")],
                vec![val("Version", P::I(100)), val("DeformPercent", P::D(0.0)), val("FullWeights", P::Ds(vec![100.0], false))],
            ));
        }
        objects.push(n("Deformer", vec![P::L(id(3)), named("Body", "Deformer"), s("Skin")], vec![val("Version", P::I(101)), val("Link_DeformAcuracy", P::D(50.0))]));
        for (i, b) in BONES.iter().enumerate() {
            let mut kids = vec![val("Version", P::I(100)), n("UserData", vec![s(""), s("")], vec![])];
            if !weights[i].is_empty() {
                kids.push(val("Indexes", P::Is(weights[i].iter().map(|w| w.0).collect(), false)));
                kids.push(val("Weights", P::Ds(weights[i].iter().map(|w| w.1).collect(), false)));
            }
            kids.push(val("Transform", P::Ds(matrix(transpose(a), [0.0; 3]), false)));
            kids.push(val("TransformLink", P::Ds(matrix(mul(a, frame[i]), apply(a, b.1)), false)));
            objects.push(n("Deformer", vec![P::L(id(200 + i as i64)), named(&format!("Cluster {}", b.0), "SubDeformer"), s("Cluster")], kids));
        }
        for (i, b) in BONES.iter().enumerate() {
            // The root carries the turn; a child's offset is in its parent's (pre-rotated) frame.
            let (t, r) = if b.2 < 0 {
                (apply(a, b.1), turn)
            } else {
                let p = b.2 as usize;
                (apply(transpose(frame[p]), [0, 1, 2].map(|k| b.1[k] - BONES[p].1[k])), [0.0; 3])
            };
            let mut props = vec![pe("Lcl Translation", "Lcl Translation", d3(t)), pe("Lcl Rotation", "Lcl Rotation", d3(r)), pe("RotationActive", "bool", vec![P::I(1)])];
            if b.3 != 0.0 {
                props.push(pe("PreRotation", "Vector3D", d3([0.0, 0.0, b.3])));
            }
            let name = format!("mixamorig:{}", b.0);
            objects.push(n("Model", vec![P::L(id(100 + i as i64)), named(&name, "Model"), s("LimbNode")], vec![val("Version", P::I(232)), p70(props), val("Culling", s("CullingOff"))]));
        }
        objects.push(n("Model", vec![P::L(id(1)), named("Body", "Model"), s("Mesh")], vec![val("Version", P::I(232)), p70(vec![pe("Lcl Rotation", "Lcl Rotation", d3(turn))]), val("Culling", s("CullingOff"))]));
        for (m, name) in MATERIALS.iter().enumerate() {
            let colour = p70(vec![pe("DiffuseColor", "Color", d3([0.8, 0.8, 0.8])), pe("Shininess", "double", vec![P::D(20.0)])]);
            objects.push(n("Material", vec![P::L(id(10 + m as i64)), named(name, "Material"), s("")], vec![val("Version", P::I(102)), val("ShadingModel", s("phong")), val("MultiLayer", P::I(0)), colour]));
        }
        for (t, (name, file, rel, content, _, _)) in textures().into_iter().enumerate() {
            let t = t as i64;
            objects.push(n(
                "Texture",
                vec![P::L(id(20 + t)), named(name, "Texture"), s("")],
                vec![val("Type", s("TextureVideoClip")), val("Version", P::I(202)), val("TextureName", named(name, "Texture")), val("Media", named(name, "Video")), val("FileName", s(file)), val("RelativeFilename", s(rel))],
            ));
            objects.push(n(
                "Video",
                vec![P::L(id(30 + t)), named(name, "Video"), s("Clip")],
                vec![val("Type", s("Clip")), val("UseMipMap", P::I(0)), val("Filename", s(file)), val("RelativeFilename", s(rel)), val("Content", P::R(content))],
            ));
        }
        let oo = |child: i64, parent: i64| n("C", vec![s("OO"), P::L(child), P::L(parent)], vec![]);
        let mut links = vec![oo(id(1), 0)];
        for (i, b) in BONES.iter().enumerate() {
            links.push(oo(id(100 + i as i64), if b.2 < 0 { 0 } else { id(100 + i64::from(b.2)) }));
        }
        links.push(oo(id(2), id(1)));
        links.extend((0..4).map(|m| oo(id(10 + m), id(1))));
        links.push(oo(id(3), id(2)));
        for i in 0..BONES.len() as i64 {
            links.push(oo(id(200 + i), id(3)));
            links.push(oo(id(100 + i), id(200 + i)));
        }
        links.push(oo(id(4), id(2)));
        for j in 0..3 {
            links.push(oo(id(300 + j), id(4)));
            links.push(oo(id(400 + j), id(300 + j)));
        }
        for (t, (_, _, _, _, m, slot)) in textures().into_iter().enumerate() {
            let t = t as i64;
            links.push(n("C", vec![s("OP"), P::L(id(20 + t)), P::L(id(10 + m)), s(slot)], vec![]));
            links.push(oo(id(30 + t), id(20 + t)));
        }
        let kstring = |k: &str, v: &str| n("P", vec![s(k), s("KString"), s(""), s(""), s(v)], vec![]);
        let meta = n("MetaData", vec![], vec![val("Version", P::I(100)), val("Title", s("Box Figure")), val("Subject", s("")), val("Author", s("Test Author")), val("Comment", s("Made for tests.\r\nFree to use."))]);
        let app = p70(vec![kstring("Original|ApplicationVendor", "Talkerbox"), kstring("Original|ApplicationName", "Fixture Writer"), kstring("Original|ApplicationVersion", "1.0")]);
        let info = n("SceneInfo", vec![named("GlobalInfo", "SceneInfo"), s("UserData")], vec![val("Type", s("UserData")), val("Version", P::I(100)), meta, app]);
        let version = if zup { 7500 } else { 7400 };
        let header = n("FBXHeaderExtension", vec![], vec![val("FBXHeaderVersion", P::I(1003)), val("FBXVersion", P::I(version)), info]);
        let int = |k: &str, v: i32| pe(k, "int", vec![P::I(v)]);
        let axes = vec![
            int("UpAxis", if zup { 2 } else { 1 }),
            int("UpAxisSign", 1),
            int("FrontAxis", if zup { 1 } else { 2 }),
            int("FrontAxisSign", if zup { -1 } else { 1 }),
            int("CoordAxis", 0),
            int("CoordAxisSign", 1),
            pe("UnitScaleFactor", "double", vec![P::D(1.0)]),
            pe("AmbientColor", "ColorRGB", d3([0.2, 0.2, 0.2])),
        ];
        let global = n("GlobalSettings", vec![], vec![val("Version", P::I(1000)), p70(axes)]);
        let nodes = [header, val("FileId", P::R(vec![7; 16])), val("Creator", s("Talkerbox test writer, FBX 7.4")), global, n("Objects", vec![], objects), n("Connections", vec![], links)];
        file(version as u32, &nodes)
    }

    /// The figure in a folder: `figure.fbx`, `textures/arms.tga` and `legs.bmp`.
    pub fn folder(root: &Path) -> PathBuf {
        let dir = root.join("Figure");
        std::fs::create_dir_all(dir.join("textures")).unwrap();
        std::fs::write(dir.join("figure.fbx"), fixture(false)).unwrap();
        std::fs::write(dir.join("textures").join("arms.tga"), pmx::tests::tga()).unwrap();
        std::fs::write(dir.join("legs.bmp"), pmx::tests::bmp(4, 4)).unwrap();
        dir.join("figure.fbx")
    }

    /// The figure's folder in a zip below `Model/` (the texture folder in another case), with `extra` entries.
    pub fn zipped(extra: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let files = [("Model/figure.fbx", fixture(false)), ("Model/Textures/Arms.tga", pmx::tests::tga()), ("Model/legs.bmp", pmx::tests::bmp(4, 4))];
        for (name, bytes) in files.into_iter().chain(extra.iter().cloned()) {
            z.start_file(name, o).unwrap();
            z.write_all(&bytes).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("talkerbox-fbx-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn json_of(glb: &[u8]) -> Value {
        serde_json::from_slice(model3d::glb_chunks(glb).unwrap().0).unwrap()
    }

    /// The figure as fbxConvert.ts converts it (written by tests/fbxConvert.test.ts).
    pub fn converted() -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/fbx-figure.glb")).expect("tests/fixtures/fbx-figure.glb")
    }

    fn xorshift(mut seed: u64) -> impl FnMut() -> u64 {
        move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        }
    }

    #[test]
    fn reads_the_figure() {
        for (zup, version) in [(false, 7400), (true, 7500)] {
            let b = fixture(zup);
            let f = parse(&b).unwrap();
            assert_eq!(f.version, version);
            let names: Vec<&[u8]> = f.nodes.iter().map(|n| n.name).collect();
            assert_eq!(names, [&b"FBXHeaderExtension"[..], b"FileId", b"Creator", b"GlobalSettings", b"Objects", b"Connections"]);
        }
        let root = tmp("folder");
        let src = folder(&root);
        let p = prepare(std::fs::read(&src).unwrap(), "figure.fbx".into(), &mut *pmx::folder_fetch(&src).unwrap()).unwrap();
        // Both embedded PNGs, the TGA by its relative path, the BMP by its bare name (its path leads out of the folder),
        // all as PNG; the missing file is listed.
        assert_eq!(p.textures.iter().map(|t| t.0.clone()).collect::<Vec<_>>(), [[id(20)], [id(21)], [id(22)], [id(23)]]);
        assert!(p.textures.iter().all(|t| t.1.mime == "image/png"));
        assert!(p.textures[2].1.alpha, "the TGA's alpha is kept");
        assert_eq!(p.marker["missingTextures"], json!(["missing.png: file not found"]));
        assert_eq!((p.marker["version"].as_str(), p.marker["name"].as_str(), p.marker["author"].as_str()), (Some("7.4"), Some("Box Figure"), Some("Test Author")));
        assert_eq!(p.marker["generator"], "Fixture Writer 1.0; Talkerbox test writer, FBX 7.4");
        // Without the folder: only the embedded ones.
        let p = prepare(fixture(false), "x.fbx".into(), &mut pmx::tests::none).unwrap();
        assert_eq!(p.textures.len(), 2);
        assert_eq!(p.marker["missingTextures"].as_array().unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finish_adds_textures_and_marker() {
        let p = prepare(fixture(false), "figure.fbx".into(), &mut pmx::tests::none).unwrap();
        let mut g = json_of(&model3d::tests::rigged_glb(json!({})));
        g["materials"] = json!([
            { "name": "Body", "extras": { TEXTURE_KEY: { "base": id(20) as f64 } } },
            { "name": "Arms", "extras": { TEXTURE_KEY: { "base": id(22), "normal": id(21) }, "keep": 1 } },
            { "name": "Eyes", "extras": { TEXTURE_KEY: { "base": id(24) } } },
            { "name": "Again", "pbrMetallicRoughness": { "roughnessFactor": 1 }, "extras": { TEXTURE_KEY: { "base": id(20) } } },
        ]);
        g["meshes"][0]["primitives"][0]["material"] = json!(0);
        let glb = finish(p.clone(), &model3d::tests::glb(&g, &[0; 8])).unwrap();
        let out = json_of(&glb);
        let m = &out["materials"];
        assert_eq!((m[0]["pbrMetallicRoughness"]["baseColorTexture"]["index"].as_u64(), m[0].get("extras")), (Some(0), None));
        assert_eq!((m[1]["normalTexture"]["index"].as_u64(), &m[1]["extras"]), (Some(1), &json!({ "keep": 1 })));
        assert!(m[1]["pbrMetallicRoughness"].get("baseColorTexture").is_none(), "the TGA was not loaded");
        assert_eq!(m[3]["pbrMetallicRoughness"], json!({ "roughnessFactor": 1, "baseColorTexture": { "index": 0 } }), "one image per texture");
        assert_eq!(out["images"].as_array().unwrap().len(), 2);
        let man = model3d::parse(&glb, "figure.fbx").unwrap().manifest;
        assert_eq!((man.format, man.file.as_str(), man.spec_version.as_str(), man.stats.images), (model3d::Format::Fbx, "fbx.glb", "7.4", 2));
        assert_eq!((man.meta.name.as_deref(), man.meta.authors.as_slice()), (Some("Box Figure"), &["Test Author".to_string()][..]));
        assert_eq!(man.meta.comment.as_deref(), Some("Made for tests.\nFree to use."));
        assert_eq!(man.meta.generator.as_deref(), Some("Fixture Writer 1.0; Talkerbox test writer, FBX 7.4"));
        assert_eq!((man.meta.allow_redistribution, man.missing_textures.len()), (model3d::Allow::Unknown, 3));
        // Not a glTF model, or one without an asset: refused.
        assert!(finish(p.clone(), b"nonsense").is_err());
        assert!(finish(p, &model3d::tests::glb(&json!([1, 2]), &[])).unwrap_err().contains("damaged"));
    }

    #[test]
    fn imports_from_a_zip() {
        let root = tmp("zip");
        let f = root.join("figure.zip");
        std::fs::write(&f, zipped(&[])).unwrap();
        let mut z = pmx::Zipped::open(&f).unwrap();
        assert_eq!((z.fbx, z.name.as_str()), (true, "figure.fbx"));
        let bytes = std::mem::take(&mut z.bytes);
        let p = prepare(bytes, z.name.clone(), &mut |c: &[String], l: u64| z.fetch(c, l)).unwrap();
        assert_eq!(p.textures.len(), 4, "found in another case in the zip");
        std::fs::write(&f, zipped(&[("other.pmx", pmx::tests::fixture(false))])).unwrap();
        assert!(pmx::Zipped::open(&f).err().unwrap_or_default().contains("both"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn refusals() {
        let base = fixture(false);
        let err = |b: &[u8]| parse(b).err().unwrap_or_default();
        assert!(err(b"; FBX 7.4.0 project file\nFBXHeaderExtension:  {").contains("ASCII"));
        assert!(err(b"glTF").contains("Not an FBX"));
        for (v, text) in [(7000u32, "version 7.0"), (7800, "version 7.8"), (6100, "version 6.1")] {
            let mut b = base.clone();
            b[23..27].copy_from_slice(&v.to_le_bytes());
            assert!(err(&b).contains(text), "{v}");
        }
        // Bytes after the footer that FBXLoader would still read as records; a missing closing record.
        let mut junk = base.clone();
        junk.extend([0; 64]);
        assert!(err(&junk).contains("does not end"));
        assert!(err(&base[..base.len() - 200]).contains("damaged"));
        // One record `X` with one property: its type byte, then (arrays) count, encoding and stored length.
        let one = |p: P| file(7400, &[n("X", vec![p], vec![])]);
        let at = MAGIC.len() + 4 + 13 + 1;
        let mut b = one(P::I(5));
        b[at] = b'Z';
        assert!(err(&b).contains("unknown property type"));
        // A compressed array that inflates to more than it declares (a decompression bomb), or to less.
        for count in [4u32, 2000] {
            let mut b = one(P::Ds(vec![0.0; 1000], true));
            b[at + 1..at + 5].copy_from_slice(&count.to_le_bytes());
            assert!(err(&b).contains("declared size"), "{count}");
        }
        let mut b = one(P::Ds(vec![0.0; 4], false));
        b[at + 1..at + 5].copy_from_slice(&(MAX_ARRAY_ELEMENTS as u32 + 1).to_le_bytes());
        assert!(err(&b).contains("at most"));
        // Nested too deep; too many embedded images.
        let mut deep = n("X", vec![P::I(0)], vec![]);
        for _ in 0..MAX_DEPTH + 1 {
            deep = n("X", vec![], vec![deep]);
        }
        assert!(err(&file(7400, &[deep])).contains("nested"));
        let many: Vec<N> = (0..=MAX_EMBEDDED_TEXTURES).map(|_| n("Video", vec![], vec![val("Content", P::R(vec![1]))])).collect();
        assert!(err(&file(7400, &[n("Objects", vec![], many)])).contains("embedded images"));
        // A model without a skin.
        assert!(prepare(file(7400, &[n("Objects", vec![], vec![])]), String::new(), &mut pmx::tests::none).unwrap_err().contains("no skeleton"));
    }

    /// Materials that share one image (an atlas), embedded or in a file, get one copy of it.
    #[test]
    fn a_shared_image_is_stored_once() {
        let link = |c: i64, p: i64, slot: Option<&str>| {
            let mut v = vec![s(if slot.is_some() { "OP" } else { "OO" }), P::L(c), P::L(p)];
            v.extend(slot.map(s));
            n("C", v, vec![])
        };
        let model = |k: i64, embedded: bool| {
            let content = if embedded { model3d::tests::png(4096, 4096) } else { Vec::new() };
            let mut objects = vec![n("Deformer", vec![P::L(1), named("s", "Deformer"), s("Skin")], vec![])];
            objects.push(n("Video", vec![P::L(2), named("v", "Video"), s("Clip")], vec![val("RelativeFilename", s("atlas.png")), val("Content", P::R(content))]));
            let mut links = Vec::new();
            for i in 0..k {
                objects.push(n("Material", vec![P::L(1000 + i), named("m", "Material"), s("")], vec![]));
                objects.push(n("Texture", vec![P::L(100_000 + i), named("t", "Texture"), s("")], vec![]));
                links.push(link(100_000 + i, 1000 + i, Some("DiffuseColor")));
                links.push(link(2, 100_000 + i, None));
            }
            file(7400, &[n("Objects", vec![], objects), n("Connections", vec![], links)])
        };
        let materials: Vec<Value> = (0..20).map(|i| json!({ "extras": { TEXTURE_KEY: { "base": 100_000 + i } } })).collect();
        let glb = model3d::write_glb(&json!({ "asset": { "version": "2.0" }, "materials": materials }), &[]);
        for embedded in [true, false] {
            let mut reads = 0;
            let p = prepare(model(20, embedded), String::new(), &mut |_, _| {
                reads += 1;
                Ok(model3d::tests::png(4096, 4096))
            })
            .unwrap();
            assert_eq!((p.textures.len(), p.textures[0].0.len(), &p.marker["missingTextures"]), (1, 20, &json!([])));
            assert_eq!(reads, if embedded { 0 } else { 1 });
            let g = json_of(&finish(p, &glb).unwrap());
            assert_eq!(g["images"].as_array().unwrap().len(), 1);
            assert!(g["materials"].as_array().unwrap().iter().all(|m| m["pbrMetallicRoughness"]["baseColorTexture"]["index"] == 0));
        }
        // A missing one is listed once.
        let p = prepare(model(20, false), String::new(), &mut pmx::tests::none).unwrap();
        assert_eq!(p.marker["missingTextures"].as_array().unwrap().len(), 1);
    }

    /// Looking up a layered texture's image does not go through every connection again.
    #[test]
    fn many_connections_are_read_in_one_pass() {
        let objects = vec![
            n("Deformer", vec![P::L(1), named("s", "Deformer"), s("Skin")], vec![]),
            n("Material", vec![P::L(3), named("m", "Material"), s("")], vec![]),
            n("LayeredTexture", vec![P::L(4), named("l", "LayeredTexture"), s("")], vec![]),
        ];
        let links = (0..100_000).map(|_| n("C", vec![s("OP"), P::L(4), P::L(3), s("DiffuseColor")], vec![])).collect();
        let b = file(7400, &[n("Objects", vec![], objects), n("Connections", vec![], links)]);
        let t = std::time::Instant::now();
        assert!(prepare(b, String::new(), &mut pmx::tests::none).unwrap().textures.is_empty());
        assert!(t.elapsed().as_secs() < 30, "{:?}", t.elapsed()); // over a minute when quadratic
    }

    #[test]
    fn decoded_arrays_are_capped() {
        // As if the arrays before had used all but 8 bytes of the budget: two more values are refused.
        let b = file(7400, &[n("X", vec![P::Ds(vec![0.0; 2], true)], vec![])]);
        let mut w = Walk { b: &b, i: MAGIC.len() + 4, wide: false, nodes: 0, props: 0, decoded: MAX_DECODED_ARRAY_BYTES - 8, embedded: 0 };
        assert!(w.list(b.len(), 0).unwrap_err().contains("once unpacked"));
        w = Walk { decoded: MAX_DECODED_ARRAY_BYTES - 16, i: MAGIC.len() + 4, ..w };
        assert!(w.list(b.len(), 0).unwrap().1, "exactly at the cap");
    }

    #[test]
    fn damage_never_panics() {
        let base = fixture(false);
        for n in 0..base.len() {
            let _ = prepare(base[..n].to_vec(), String::new(), &mut pmx::tests::none);
        }
        let mut next = xorshift(0x9E37_79B9_7F4A_7C15);
        for _ in 0..20_000 {
            let mut b = base.clone();
            for _ in 0..1 + next() % 4 {
                let i = (next() % b.len() as u64) as usize;
                b[i] = next() as u8;
            }
            let _ = prepare(b, String::new(), &mut pmx::tests::none);
        }
    }

    /// The figure as fbxConvert.ts converts it goes through `finish` and the import checks; damaged copies never panic.
    #[test]
    fn converted_figure_is_finished() {
        let glb = converted();
        let root = tmp("e2e");
        let src = folder(&root);
        let p = prepare(std::fs::read(&src).unwrap(), "figure.fbx".into(), &mut *pmx::folder_fetch(&src).unwrap()).unwrap();
        let out = finish(p.clone(), &glb).unwrap();
        let m = model3d::parse(&out, "figure.fbx").unwrap().manifest;
        assert_eq!((m.format, m.spec_version.as_str(), m.stats.joints, m.stats.images, m.stats.triangles), (model3d::Format::Fbx, "7.4", 22, 4, 168));
        assert_eq!(m.missing_textures, ["missing.png: file not found"]);
        let g = json_of(&out);
        let tex = |name: &str, normal: bool| {
            let mat = g["materials"].as_array().unwrap().iter().find(|x| x["name"] == name).unwrap_or_else(|| panic!("{name}"));
            assert!(mat.get("extras").is_none());
            if normal { mat["normalTexture"]["index"].as_u64() } else { mat["pbrMetallicRoughness"]["baseColorTexture"]["index"].as_u64() }
        };
        assert_eq!([tex("Body", false), tex("Arms", false), tex("Arms", true), tex("Legs", false), tex("Eyes", false)], [Some(0), Some(1), Some(2), Some(3), None]);
        let mut next = xorshift(0x2545_F491_4F6C_DD1D);
        for _ in 0..20_000 {
            let mut b = glb.clone();
            for _ in 0..1 + next() % 4 {
                let i = (next() % b.len() as u64) as usize;
                b[i] = next() as u8;
            }
            if let Ok(done) = finish(p.clone(), &b) {
                let _ = model3d::parse(&done, "x");
            }
        }
        let _ = std::fs::remove_dir_all(root);
    }

    /// The node test's FBX files (tests/fixtures/fbx-figure.fbx and fbx-figure-zup.fbx). Rewrite them after a change of
    /// the writer with `TALKERBOX_WRITE_FIXTURES=1 cargo test fbx`, then fbx-figure.glb with the node test (same variable).
    #[test]
    fn ts_fixtures_are_current() {
        for (name, zup) in [("fbx-figure.fbx", false), ("fbx-figure-zup.fbx", true)] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures").join(name);
            if std::env::var_os("TALKERBOX_WRITE_FIXTURES").is_some() {
                std::fs::write(&path, fixture(zup)).unwrap();
            }
            assert!(std::fs::read(&path).unwrap() == fixture(zup), "tests/fixtures/{name} is outdated");
        }
    }

    /// Writes the test figure as files for a manual check: `TALKERBOX_FBX_OUT=<folder> cargo test fbx -- --ignored`
    /// (`Figure/figure.fbx` with its textures, `figure.zip`, `figure-zup.fbx` and `fbx.glb`, the figure as it is stored).
    #[test]
    #[ignore]
    fn write_test_figure() {
        let out = PathBuf::from(std::env::var("TALKERBOX_FBX_OUT").expect("set TALKERBOX_FBX_OUT"));
        std::fs::create_dir_all(&out).unwrap();
        let src = folder(&out);
        let p = prepare(std::fs::read(&src).unwrap(), "figure.fbx".into(), &mut *pmx::folder_fetch(&src).unwrap()).unwrap();
        std::fs::write(out.join("fbx.glb"), finish(p, &converted()).unwrap()).unwrap();
        std::fs::write(out.join("figure.zip"), zipped(&[])).unwrap();
        std::fs::write(out.join("figure-zup.fbx"), fixture(true)).unwrap();
    }
}
