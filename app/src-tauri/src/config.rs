//! Settings persisted as JSON in the Tauri app config dir.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub ollama_path: Option<String>,
    /// blender.exe for importing .blend files (`set_blender_path`); None = found by `blend::find_on_system`.
    pub blender_path: Option<String>,
    /// Bake the complex materials of a .blend file into textures at import (slower, closer to Blender's look).
    pub blender_bake: bool,
    pub last_model: Option<String>,
    /// Let thinking models reason before answering (their default); false sends `think: false` to Ollama.
    pub think: bool,
    pub voice: Option<String>,
    pub tts_enabled: bool,
    pub tts_speed: f32,
    /// Speech output volume 0-100 (the wheel next to the send button).
    pub tts_volume: u32,
    /// Folder with the Kokoro files; None = `tts` in the app data dir.
    pub tts_model_dir: Option<String>,
    /// Speech engine whose voices the sidecar serves; owned by the backend (`set_tts_engine`).
    pub tts_engine: TtsEngine,
    /// Folder with the Kartoffel TinyVoca files; None = `tts\tinyvoca` in the app data dir.
    pub tinyvoca_dir: Option<String>,
    /// Display names keyed by Ollama model id.
    pub display_names: HashMap<String, String>,
    /// Speech input language ("de" or "en").
    pub stt_language: String,
    /// Seconds without transcript change before speech input sends the text.
    pub stt_idle_secs: u32,
    /// Speech input microphone by name; None = system default.
    pub stt_device: Option<String>,
    /// Start `ollama serve` when the app opens.
    pub ollama_autostart: bool,
    /// Avatar window background: "normal", "green" or "transparent".
    pub avatar_bg: String,
    /// File name of the image behind the avatar in transparent mode (`background.rs`); None = no image. Owned by the backend.
    pub avatar_bg_image: Option<String>,
    /// Avatar opacity 0-100: background alpha in transparent mode, figure opacity otherwise.
    pub avatar_opacity: u32,
    /// Strength 0-100 of the text-driven facial expression; 0 = off.
    pub avatar_expression: u32,
    /// Intensity 0-100 of each mood on top of `avatar_expression`.
    pub avatar_moods: MoodIntensity,
    /// 0-200 % of a 3D model's own spring-bone stiffness (hair, clothes); 100 = the model's value.
    pub avatar3d_stiffness: u32,
    /// 10-200 % of a 3D model's own spring-bone drag; 100 = the model's value.
    pub avatar3d_damping: u32,
    /// Graphics settings of the 3D characters (avatar window, docked view and model editor).
    pub avatar_graphics: Graphics,
    /// A small frames-per-second figure over the avatar, docked and in its window (Graphics menu).
    pub avatar_show_fps: bool,
    /// Whether a character's loose clothes are simulated at all (Graphics menu).
    pub avatar_cloth: bool,
    /// What reads the mood of a spoken sentence; the word list also stands in whenever the other two cannot answer.
    pub avatar_emotion: EmotionDetector,
    /// Avatar window position and inner size in logical px [x, y, w, h]; owned by the backend.
    pub avatar_bounds: Option<[f64; 4]>,
    /// Id of the character shown in the avatar window; None = built-in demo figure.
    pub avatar_active: Option<String>,
    /// The avatar is shown in the main window's sidebar instead of its own window (restored at start).
    pub avatar_docked: bool,
    /// The avatar window stays above other windows (its pin button); owned by the backend.
    pub avatar_on_top: bool,
    /// System prompt per Ollama model id (chat header button); written by the UI, checked by `clean_prompts`.
    pub system_prompts: HashMap<String, SystemPrompt>,
    /// Ask GitHub for a newer release when the app opens (the only request Talkerbox makes by itself).
    pub check_updates: bool,
}

/// One model's system prompt choice. The UI composes the message from it (`src/lib/systemPrompts.ts`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SystemPrompt {
    /// Template id from `SYSTEM_TEMPLATES`, or None.
    pub template: Option<String>,
    /// Free text, at most `MAX_PROMPT_CHARS` chars.
    pub text: String,
}

/// Per-mood expression intensity in percent (`MOODS` in src/lib/emotion.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MoodIntensity {
    pub joy: u32,
    pub sadness: u32,
    pub anger: u32,
    pub surprise: u32,
    pub thinking: u32,
}

impl Default for MoodIntensity {
    fn default() -> Self {
        Self { joy: 100, sadness: 100, anger: 100, surprise: 100, thinking: 100 }
    }
}

/// Graphics settings of the 3D view: the preset and the values its "custom" uses (src/lib/graphics3d.ts knows what the
/// other presets set; a test keeps the choices in step).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Graphics {
    pub preset: String,
    pub anisotropy: u32,
    /// Percent.
    pub supersampling: u32,
    pub shadow_map: u32,
    pub tone_mapping: String,
    /// Percent.
    pub exposure: u32,
    pub environment: String,
    pub aa: String,
    /// Percent.
    pub sharpen: u32,
    pub look: String,
    /// Percent.
    pub bloom: u32,
    pub ground_shadow: bool,
    pub anime_look: bool,
    /// Percent.
    pub light_wrap: u32,
    // Percent, except the switch.
    pub ambient_occlusion: u32,
    pub contact_shadows: u32,
    pub hardening_shadows: bool,
    pub skin_glow: u32,
    pub hair_highlight: u32,
}

impl Default for Graphics {
    fn default() -> Self {
        Self {
            preset: "off".into(),
            anisotropy: 1,
            supersampling: 100,
            shadow_map: 1024,
            tone_mapping: "none".into(),
            exposure: 100,
            environment: "room".into(),
            aa: "none".into(),
            sharpen: 0,
            look: "none".into(),
            bloom: 0,
            ground_shadow: false,
            anime_look: false,
            light_wrap: 0,
            ambient_occlusion: 0,
            contact_shadows: 0,
            hardening_shadows: false,
            skin_glow: 0,
            hair_highlight: 0,
        }
    }
}

const PRESETS: &[&str] = &["off", "low", "medium", "high", "custom"];
const ANISOTROPY: &[u32] = &[1, 4, 8, 16];
const SUPERSAMPLING: &[u32] = &[100, 150, 200];
const SHADOW_MAPS: &[u32] = &[1024, 2048, 4096];
const TONE_MAPPINGS: &[&str] = &["none", "neutral", "agx", "aces"];
const ENVIRONMENTS: &[&str] = &["room", "studio", "sunset", "neon"];
const ANTI_ALIASING: &[&str] = &["none", "fxaa", "smaa"];
const LOOKS: &[&str] = &["none", "warm", "film", "pastel"];

impl Graphics {
    /// Unknown choices become their default (the first one), the sliders are clamped.
    fn check(&mut self) {
        for (v, all) in [
            (&mut self.preset, PRESETS),
            (&mut self.tone_mapping, TONE_MAPPINGS),
            (&mut self.environment, ENVIRONMENTS),
            (&mut self.aa, ANTI_ALIASING),
            (&mut self.look, LOOKS),
        ] {
            if !all.contains(&v.as_str()) {
                *v = all[0].into();
            }
        }
        for (v, all) in [(&mut self.anisotropy, ANISOTROPY), (&mut self.supersampling, SUPERSAMPLING), (&mut self.shadow_map, SHADOW_MAPS)] {
            if !all.contains(v) {
                *v = all[0];
            }
        }
        self.exposure = self.exposure.clamp(25, 200);
        self.sharpen = self.sharpen.min(100);
        self.bloom = self.bloom.min(100);
        self.light_wrap = self.light_wrap.min(100);
        for v in [&mut self.ambient_occlusion, &mut self.contact_shadows, &mut self.skin_glow, &mut self.hair_highlight] {
            *v = (*v).min(100);
        }
    }
}

/// Highest value of the 3D spring sliders (`MAX_SPRING_PCT` in src/lib/view3d.ts).
pub const MAX_SPRING_PCT: u32 = 200;
/// Lowest damping (`MIN_DAMPING_PCT` in src/lib/view3d.ts): without drag hair and clothes would never come to rest.
pub const MIN_DAMPING_PCT: u32 = 10;

/// Caps the percent fields at 100, the spring sliders at `MAX_SPRING_PCT` and raises the damping to at least
/// `MIN_DAMPING_PCT` (a hand-edited file, an older settings file or a UI bug must not over-drive the face or the physics).
fn clamp_percents(s: &mut Settings) {
    let m = &mut s.avatar_moods;
    for v in [&mut s.tts_volume, &mut s.avatar_opacity, &mut s.avatar_expression, &mut m.joy, &mut m.sadness, &mut m.anger, &mut m.surprise, &mut m.thinking] {
        *v = (*v).min(100);
    }
    for v in [&mut s.avatar3d_stiffness, &mut s.avatar3d_damping] {
        *v = (*v).min(MAX_SPRING_PCT);
    }
    s.avatar3d_damping = s.avatar3d_damping.max(MIN_DAMPING_PCT);
    s.avatar_graphics.check();
    s.avatar_bg_image = s.avatar_bg_image.take().filter(|n| crate::background::valid_file(n));
}

/// Template ids the UI offers (`TEMPLATES` in src/lib/systemPrompts.ts; a test keeps both lists in step).
const SYSTEM_TEMPLATES: [&str; 3] = ["friendly-chat", "spoken-replies", "critical-thinker"];
/// Most chars of free text in one system prompt (`MAX_PROMPT_CHARS` in the UI, which enforces it too).
const MAX_PROMPT_CHARS: usize = 4000;

/// Rejects over-long texts (never cuts them), turns unknown template ids into None and drops empty entries.
fn clean_prompts(prompts: &mut HashMap<String, SystemPrompt>) -> Result<(), String> {
    for (model, p) in prompts.iter_mut() {
        let n = p.text.chars().count();
        if n > MAX_PROMPT_CHARS {
            return Err(format!("The system prompt for {model} has {n} characters; at most {MAX_PROMPT_CHARS} are allowed."));
        }
        if p.template.as_deref().is_some_and(|t| !SYSTEM_TEMPLATES.contains(&t)) {
            p.template = None;
        }
    }
    prompts.retain(|_, p| p.template.is_some() || !p.text.trim().is_empty());
    Ok(())
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            ollama_path: None,
            blender_path: None,
            blender_bake: true,
            last_model: None,
            think: true,
            voice: None,
            tts_enabled: true,
            tts_speed: 1.0,
            tts_volume: 100,
            tts_model_dir: None,
            tts_engine: TtsEngine::Kokoro,
            tinyvoca_dir: None,
            display_names: HashMap::new(),
            stt_language: "en".into(),
            stt_idle_secs: 5,
            stt_device: None,
            ollama_autostart: true,
            avatar_bg: "normal".into(),
            avatar_bg_image: None,
            avatar_opacity: 100,
            avatar_expression: 100,
            avatar_moods: MoodIntensity::default(),
            avatar3d_stiffness: 100,
            avatar3d_damping: 100,
            avatar_graphics: Graphics::default(),
            avatar_show_fps: false,
            avatar_cloth: true,
            avatar_emotion: EmotionDetector::Lexicon,
            avatar_bounds: None,
            avatar_active: None,
            avatar_docked: false,
            avatar_on_top: false,
            system_prompts: HashMap::new(),
            check_updates: true,
        }
    }
}

/// One sidecar serves one engine at a time. An unknown stored value falls back to Kokoro (see `parse`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TtsEngine {
    Kokoro,
    Tinyvoca,
}

/// Mood detection for the avatar (one at a time). An unknown stored value falls back to the word list (see `parse`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EmotionDetector {
    Lexicon,
    Gemma,
    Encoder,
}

// Serialises load-modify-save cycles from different commands.
static LOCK: Mutex<()> = Mutex::new(());

// A file held briefly by antivirus or backup tools is read again before giving up.
const READ_RETRIES: u32 = 3;
const READ_RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(100);

/// Applies `f` to the stored settings and saves them.
pub fn update<R>(app: &AppHandle, f: impl FnOnce(&mut Settings) -> R) -> Result<R, String> {
    update_at(&file(app)?, f)
}

fn update_at<R>(path: &Path, f: impl FnOnce(&mut Settings) -> R) -> Result<R, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut tries = 0;
    let read = loop {
        match std::fs::read(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound && tries < READ_RETRIES => {
                tries += 1;
                std::thread::sleep(READ_RETRY_DELAY);
            }
            r => break r,
        }
    };
    let mut s = match read {
        Ok(b) => match parse(&b) {
            Some(s) => s,
            None => keep_bad(path).map(|()| Settings::default())?,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
        // An unreadable (e.g. locked) file must not be replaced by defaults.
        Err(e) => return Err(format!("Cannot read {}: {e}", path.display())),
    };
    let r = f(&mut s);
    write_atomic(path, &serde_json::to_vec_pretty(&s).map_err(|e| e.to_string())?)?;
    Ok(r)
}

/// Moves an unparseable settings file to `<name>.bad` (or `.bad.1`, `.bad.2`, ...) so it is not overwritten.
fn keep_bad(path: &Path) -> Result<(), String> {
    let bad = |n: u32| {
        let mut p = path.as_os_str().to_owned();
        p.push(if n == 0 { ".bad".to_string() } else { format!(".bad.{n}") });
        PathBuf::from(p)
    };
    let target = (0..).map(bad).find(|p| !p.exists()).expect("unbounded range");
    std::fs::rename(path, &target).map_err(|e| format!("Cannot keep unreadable {}: {e}", path.display()))
}

/// Saves settings coming from the UI. Fields owned by backend commands keep their stored values.
pub fn save_from_ui(app: &AppHandle, mut ui: Settings) -> Result<(), String> {
    clean_prompts(&mut ui.system_prompts)?;
    clamp_percents(&mut ui);
    update(app, |s| from_ui(s, ui))
}

fn from_ui(s: &mut Settings, ui: Settings) {
    *s = Settings {
        ollama_path: s.ollama_path.take(),
        blender_path: s.blender_path.take(),
        tts_model_dir: s.tts_model_dir.take(),
        tts_engine: s.tts_engine,
        tinyvoca_dir: s.tinyvoca_dir.take(),
        display_names: std::mem::take(&mut s.display_names),
        avatar_bounds: s.avatar_bounds.take(),
        avatar_bg_image: s.avatar_bg_image.take(),
        avatar_on_top: s.avatar_on_top,
        ..ui
    }
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| format!("No config dir: {e}"))?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    file(app).map(|f| load_from(&f)).unwrap_or_default()
}

fn load_from(path: &Path) -> Settings {
    // A missing or corrupt file falls back to defaults rather than blocking startup.
    std::fs::read(path).ok().and_then(|b| parse(&b)).unwrap_or_default()
}

/// Parses settings field by field: a field with a wrong type or range keeps its default, the others are kept.
/// None only if the bytes are not a JSON object at all.
fn parse(bytes: &[u8]) -> Option<Settings> {
    let serde_json::Value::Object(stored) = serde_json::from_slice(bytes).ok()? else { return None };
    let serde_json::Value::Object(mut merged) = serde_json::to_value(Settings::default()).ok()? else { return None };
    for (k, v) in stored {
        // Unknown keys are dropped, as plain deserialisation did.
        let Some(old) = merged.insert(k.clone(), v) else {
            merged.remove(&k);
            continue;
        };
        if serde_json::from_value::<Settings>(serde_json::Value::Object(merged.clone())).is_err() {
            merged.insert(k, old);
        }
    }
    let mut s: Settings = serde_json::from_value(serde_json::Value::Object(merged)).ok()?;
    clamp_percents(&mut s);
    Some(s)
}

/// Writes `bytes` to a temp file next to `f`, then renames it over `f`, so readers never see half a file.
pub fn write_atomic(f: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = f.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    }
    let mut tmp = f.as_os_str().to_owned();
    tmp.push(".tmp");
    let err = |e: std::io::Error| format!("Cannot write {}: {e}", f.display());
    // sync_all before the rename, so a crash cannot leave an empty file under the final name.
    let mut t = std::fs::File::create(&tmp).map_err(err)?;
    t.write_all(bytes).and_then(|()| t.sync_all()).map_err(err)?;
    drop(t);
    std::fs::rename(&tmp, f).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("talkerbox-cfg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn corrupt_file_is_kept_as_bad_and_never_overwritten() {
        let d = dir("corrupt");
        let f = d.join("settings.json");
        std::fs::write(&f, b"{ broken one").unwrap();
        update_at(&f, |s| s.last_model = Some("a".into())).unwrap();
        assert_eq!(std::fs::read(d.join("settings.json.bad")).unwrap(), b"{ broken one");
        assert_eq!(load_from(&f).last_model.as_deref(), Some("a"));
        // A second corrupt file must not replace the first backup.
        std::fs::write(&f, b"{ broken two").unwrap();
        update_at(&f, |_| ()).unwrap();
        assert_eq!(std::fs::read(d.join("settings.json.bad")).unwrap(), b"{ broken one");
        let bads = std::fs::read_dir(&d).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().contains(".bad")).count();
        assert_eq!(bads, 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn wrongly_typed_field_falls_back_alone() {
        let d = dir("lenient");
        let f = d.join("settings.json");
        std::fs::write(&f, br#"{"sttIdleSecs":5.5,"lastModel":"x","displayNames":{"m":"N"}}"#).unwrap();
        let s = load_from(&f);
        assert_eq!(s.last_model.as_deref(), Some("x"));
        assert_eq!(s.display_names.get("m").map(String::as_str), Some("N"));
        assert_eq!(s.stt_idle_secs, Settings::default().stt_idle_secs);
        update_at(&f, |_| ()).unwrap();
        assert!(!d.join("settings.json.bad").exists());
        assert_eq!(load_from(&f).last_model.as_deref(), Some("x"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn unreadable_path_is_an_error_and_left_alone() {
        let d = dir("unreadable");
        let f = d.join("settings.json");
        std::fs::create_dir(&f).unwrap();
        let t = std::time::Instant::now();
        assert!(update_at(&f, |_| ()).is_err());
        assert!(t.elapsed() >= READ_RETRY_DELAY * READ_RETRIES, "the read was not retried");
        assert!(f.is_dir());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn missing_file_gives_defaults_without_bad_copy() {
        let d = dir("missing");
        let f = d.join("settings.json");
        assert_eq!(load_from(&f).stt_idle_secs, Settings::default().stt_idle_secs);
        update_at(&f, |_| ()).unwrap();
        assert!(f.is_file());
        assert!(!d.join("settings.json.bad").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn save_from_ui_keeps_backend_owned_fields() {
        let d = dir("ui");
        let f = d.join("settings.json");
        update_at(&f, |s| {
            s.ollama_path = Some("C:/ollama.exe".into());
            s.blender_path = Some("C:/b/blender.exe".into());
            s.tts_model_dir = Some("D:/tts".into());
            s.tts_engine = TtsEngine::Tinyvoca;
            s.tinyvoca_dir = Some("D:/tv".into());
            s.display_names.insert("m".into(), "Name".into());
            s.avatar_bounds = Some([1.0, 2.0, 3.0, 4.0]);
            s.avatar_bg_image = Some("background-1.png".into());
            s.avatar_on_top = true;
            s.last_model = Some("old".into());
        })
        .unwrap();
        let ui = Settings { last_model: Some("new".into()), stt_idle_secs: 9, ollama_path: None, ..Settings::default() };
        update_at(&f, |s| from_ui(s, ui)).unwrap();
        let s = load_from(&f);
        assert_eq!((s.ollama_path.as_deref(), s.blender_path.as_deref()), (Some("C:/ollama.exe"), Some("C:/b/blender.exe")));
        assert_eq!(s.tts_model_dir.as_deref(), Some("D:/tts"));
        assert_eq!((s.tts_engine, s.tinyvoca_dir.as_deref()), (TtsEngine::Tinyvoca, Some("D:/tv")));
        assert_eq!(s.display_names.get("m").map(String::as_str), Some("Name"));
        assert_eq!(s.avatar_bounds, Some([1.0, 2.0, 3.0, 4.0]));
        assert_eq!(s.avatar_bg_image.as_deref(), Some("background-1.png"));
        assert_eq!(parse(br#"{"avatarBgImage":"../x.png"}"#).unwrap().avatar_bg_image, None);
        assert!(s.avatar_on_top);
        assert_eq!((s.last_model.as_deref(), s.stt_idle_secs), (Some("new"), 9));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn tts_engine_defaults_and_round_trips() {
        let d = dir("engine");
        let f = d.join("settings.json");
        // A settings file from before the engine setting existed.
        std::fs::write(&f, br#"{"voice":"af_heart","ttsModelDir":"D:/tts"}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.tts_engine, s.tinyvoca_dir, s.voice.as_deref()), (TtsEngine::Kokoro, None, Some("af_heart")));
        std::fs::write(&f, br#"{"ttsEngine":"tinyvoca","tinyvocaDir":"E:/tv"}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.tts_engine, s.tinyvoca_dir.as_deref()), (TtsEngine::Tinyvoca, Some("E:/tv")));
        update_at(&f, |_| ()).unwrap();
        assert!(std::fs::read_to_string(&f).unwrap().contains(r#""ttsEngine": "tinyvoca""#));
        // An unknown engine (e.g. from a newer version) falls back alone; the other fields stay.
        std::fs::write(&f, br#"{"ttsEngine":"piper","voice":"m10"}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.tts_engine, s.voice.as_deref()), (TtsEngine::Kokoro, Some("m10")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn tts_volume_defaults_to_full_and_is_capped() {
        let d = dir("volume");
        let f = d.join("settings.json");
        std::fs::write(&f, br#"{"ttsSpeed":1.2}"#).unwrap();
        assert_eq!(load_from(&f).tts_volume, 100);
        std::fs::write(&f, br#"{"ttsVolume":400}"#).unwrap();
        assert_eq!(load_from(&f).tts_volume, 100);
        std::fs::write(&f, br#"{"ttsVolume":35}"#).unwrap();
        assert_eq!(load_from(&f).tts_volume, 35);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn avatar_expression_defaults_clamps_and_round_trips() {
        let d = dir("expression");
        let f = d.join("settings.json");
        // A settings file from before the expression settings existed.
        std::fs::write(&f, br#"{"avatarOpacity":80}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.avatar_opacity, s.avatar_expression, s.avatar_moods), (80, 100, MoodIntensity::default()));
        // Missing moods keep 100, too large values are capped, a wrongly typed value falls back alone.
        std::fs::write(&f, br#"{"avatarExpression":250,"avatarMoods":{"anger":0,"joy":400}}"#).unwrap();
        let s = load_from(&f);
        assert_eq!(s.avatar_expression, 100);
        assert_eq!(s.avatar_moods, MoodIntensity { joy: 100, anger: 0, ..MoodIntensity::default() });
        std::fs::write(&f, br#"{"avatarExpression":-5,"avatarMoods":{"sadness":30}}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.avatar_expression, s.avatar_moods.sadness), (100, 30));
        // Saved from the UI (capped there too) and read back.
        let mut ui = Settings { avatar_expression: 40, ..Settings::default() };
        ui.avatar_moods.surprise = 120;
        ui.avatar_moods.thinking = 0;
        clamp_percents(&mut ui);
        update_at(&f, |s| from_ui(s, ui)).unwrap();
        let s = load_from(&f);
        assert_eq!(s.avatar_expression, 40);
        assert_eq!(s.avatar_moods, MoodIntensity { surprise: 100, thinking: 0, ..MoodIntensity::default() });
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn avatar_3d_springs_default_to_the_model_and_are_capped() {
        let d = dir("springs");
        let f = d.join("settings.json");
        std::fs::write(&f, br#"{"avatarOpacity":80}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.avatar3d_stiffness, s.avatar3d_damping), (100, 100));
        std::fs::write(&f, br#"{"avatar3dStiffness":999,"avatar3dDamping":-1}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.avatar3d_stiffness, s.avatar3d_damping), (MAX_SPRING_PCT, 100));
        let mut ui = Settings { avatar3d_stiffness: 0, avatar3d_damping: 250, ..Settings::default() };
        clamp_percents(&mut ui);
        update_at(&f, |s| from_ui(s, ui)).unwrap();
        assert!(std::fs::read_to_string(&f).unwrap().contains(r#""avatar3dStiffness": 0"#));
        let s = load_from(&f);
        assert_eq!((s.avatar3d_stiffness, s.avatar3d_damping), (0, 200));
        // A file saved when damping could go down to 0 is raised to the new lower bound on load.
        std::fs::write(&f, br#"{"avatar3dDamping":0}"#).unwrap();
        assert_eq!(load_from(&f).avatar3d_damping, MIN_DAMPING_PCT);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn graphics_default_to_off_and_are_checked() {
        // A settings file from before the graphics settings existed.
        assert_eq!(parse(br#"{"avatarOpacity":80}"#).unwrap().avatar_graphics, Graphics::default());
        // Unknown choices fall back one by one, sliders are clamped, the rest stays.
        let g = parse(br#"{"avatarGraphics":{"preset":"custom","anisotropy":7,"shadowMap":2048,"aa":"taa","look":"film","exposure":5,"bloom":900,"groundShadow":true,"animeLook":true,"lightWrap":101,"ambientOcclusion":101,"contactShadows":30,"hardeningShadows":true,"skinGlow":40,"hairHighlight":999}}"#).unwrap().avatar_graphics;
        let want = Graphics { preset: "custom".into(), shadow_map: 2048, look: "film".into(), exposure: 25, bloom: 100, ground_shadow: true, anime_look: true, light_wrap: 100, ambient_occlusion: 100, contact_shadows: 30, hardening_shadows: true, skin_glow: 40, hair_highlight: 100, ..Graphics::default() };
        assert_eq!(g, want);
        // Saved from the UI and read back; a wrongly typed value resets only the graphics settings.
        let mut s = Settings::default();
        from_ui(&mut s, Settings { avatar_graphics: want.clone(), ..Settings::default() });
        assert_eq!(parse(&serde_json::to_vec(&s).unwrap()).unwrap().avatar_graphics, want);
        let s = parse(br#"{"avatarOpacity":80,"avatarGraphics":{"bloom":-1}}"#).unwrap();
        assert_eq!((s.avatar_opacity, s.avatar_graphics), (80, Graphics::default()));
    }

    #[test]
    fn graphics_choices_match_the_ui() {
        let ts = include_str!("../../src/lib/graphics3d.ts");
        // `name: { key: 'Label', ... }` in CHOICES: the keys.
        let keys = |name: &str| -> Vec<String> {
            let line = ts.lines().find_map(|l| l.trim().strip_prefix(name)?.strip_prefix(": { ")?.strip_suffix(" },")).unwrap();
            line.split("', ").map(|p| p.split(':').next().unwrap().to_string()).collect()
        };
        for (name, all) in [("toneMapping", TONE_MAPPINGS), ("environment", ENVIRONMENTS), ("aa", ANTI_ALIASING), ("look", LOOKS)] {
            assert_eq!(keys(name), all);
        }
        for (name, all) in [("anisotropy", ANISOTROPY), ("supersampling", SUPERSAMPLING), ("shadowMap", SHADOW_MAPS)] {
            assert_eq!(keys(name), all.iter().map(u32::to_string).collect::<Vec<_>>());
        }
        let presets = ts.lines().find_map(|l| l.strip_prefix("export const PRESETS = [")?.strip_suffix("] as const")).unwrap();
        assert_eq!(presets.replace('\'', "").split(", ").collect::<Vec<_>>(), PRESETS);
    }

    #[test]
    fn emotion_detector_defaults_and_round_trips() {
        let d = dir("emotion");
        let f = d.join("settings.json");
        // A settings file from before mood detection could be chosen.
        std::fs::write(&f, br#"{"avatarExpression":60}"#).unwrap();
        assert_eq!(load_from(&f).avatar_emotion, EmotionDetector::Lexicon);
        let ui = Settings { avatar_emotion: EmotionDetector::Encoder, ..Settings::default() };
        update_at(&f, |s| from_ui(s, ui)).unwrap();
        assert!(std::fs::read_to_string(&f).unwrap().contains(r#""avatarEmotion": "encoder""#));
        assert_eq!(load_from(&f).avatar_emotion, EmotionDetector::Encoder);
        std::fs::write(&f, br#"{"avatarEmotion":"gemma"}"#).unwrap();
        assert_eq!(load_from(&f).avatar_emotion, EmotionDetector::Gemma);
        // Unknown or wrongly typed values fall back alone; the other fields stay.
        std::fs::write(&f, br#"{"avatarEmotion":"gpt","avatarExpression":60}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.avatar_emotion, s.avatar_expression), (EmotionDetector::Lexicon, 60));
        std::fs::write(&f, br#"{"avatarEmotion":3}"#).unwrap();
        assert_eq!(load_from(&f).avatar_emotion, EmotionDetector::Lexicon);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn prompt(template: Option<&str>, text: &str) -> SystemPrompt {
        SystemPrompt { template: template.map(Into::into), text: text.into() }
    }

    #[test]
    fn update_check_defaults_on_and_is_a_ui_setting() {
        let d = dir("updates");
        let f = d.join("settings.json");
        assert!(load_from(&f).check_updates, "new and old settings files check for updates");
        std::fs::write(&f, br#"{"lastModel":"m"}"#).unwrap();
        assert!(load_from(&f).check_updates);
        let mut s = Settings::default();
        let ui = Settings { check_updates: false, ..Settings::default() };
        from_ui(&mut s, ui);
        assert!(!s.check_updates);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn blender_baking_defaults_on_and_is_a_ui_setting() {
        assert!(parse(br#"{"lastModel":"m"}"#).unwrap().blender_bake);
        let mut s = Settings::default();
        from_ui(&mut s, parse(br#"{"blenderBake":false}"#).unwrap());
        assert!(!s.blender_bake);
    }

    #[test]
    fn system_prompts_default_and_round_trip() {
        let d = dir("prompts");
        let f = d.join("settings.json");
        // A settings file from before system prompts existed.
        std::fs::write(&f, br#"{"lastModel":"m"}"#).unwrap();
        assert!(load_from(&f).system_prompts.is_empty());
        let mut ui = Settings::default();
        ui.system_prompts.insert("m:1b".into(), prompt(Some("spoken-replies"), "Call me Sam."));
        ui.system_prompts.insert("x".into(), prompt(None, "Only text"));
        update_at(&f, |s| from_ui(s, ui.clone())).unwrap();
        assert_eq!(load_from(&f).system_prompts, ui.system_prompts);
        // A hand-edited entry of the wrong shape falls back alone; the other fields stay.
        std::fs::write(&f, br#"{"lastModel":"m","systemPrompts":{"m":{"text":5}}}"#).unwrap();
        let s = load_from(&f);
        assert_eq!((s.last_model.as_deref(), s.system_prompts.len()), (Some("m"), 0));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn clean_prompts_checks_ids_and_length() {
        let mut p = HashMap::from([
            ("a".to_string(), prompt(Some("from-a-newer-version"), "keep")),
            ("b".to_string(), prompt(Some("from-a-newer-version"), " ")),
            ("c".to_string(), prompt(None, "")),
            ("d".to_string(), prompt(Some("critical-thinker"), "")),
            ("e".to_string(), prompt(None, &"\u{e4}".repeat(MAX_PROMPT_CHARS))),
        ]);
        clean_prompts(&mut p).unwrap();
        let mut keys: Vec<_> = p.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["a", "d", "e"]);
        assert_eq!(p["a"], prompt(None, "keep"));
        let mut long = HashMap::from([("m".to_string(), prompt(None, &"x".repeat(MAX_PROMPT_CHARS + 1)))]);
        assert_eq!(clean_prompts(&mut long).unwrap_err(), "The system prompt for m has 4001 characters; at most 4000 are allowed.");
        assert_eq!(long["m"].text.len(), MAX_PROMPT_CHARS + 1, "never truncated");
    }

    #[test]
    fn template_ids_match_the_ui() {
        let ts = include_str!("../../src/lib/systemPrompts.ts");
        let ui: Vec<&str> = ts.lines().filter_map(|l| l.trim().strip_prefix("id: '")?.strip_suffix("',")).collect();
        assert_eq!(ui, SYSTEM_TEMPLATES);
    }

    #[test]
    fn write_atomic_leaves_no_tmp() {
        let d = dir("atomic");
        let f = d.join("x.json");
        write_atomic(&f, b"1").unwrap();
        write_atomic(&f, b"22").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"22");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }
}
