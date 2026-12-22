//! Blender files (`.blend`), converted by an installed Blender (2.80 or newer) into a binary glTF that is then checked
//! and stored like any glTF model, as `blend.glb` (`model3d::Format::Blend`); the original file is not kept. Blender is
//! found by the `blenderPath` setting or in the usual install folders (`find_on_system`) and run in the background
//! with a fixed argument vector, never through a shell: factory settings, scripts in the file switched off
//! (`--disable-autoexec`), our own export script (`blend_export.py`, written to a fresh folder in the temp dir and
//! removed afterwards) that takes only the input and output paths and whether to bake complex materials (`blenderBake`). No window, no stdin, output capped, one conversion
//! at a time, killed with its process tree after `TIMEOUT`, and assigned to the app's job object so it dies with the
//! app. Blender opens the file like it would in its window, so a file is only as safe as Blender's own reader: libraries
//! it links to are read while it opens, wherever they are (network paths too), which is why the UI asks before the
//! import. Any other file outside the .blend's folder is not read, and OSL shader scripts are off (`blend_export.py`).
//! The converted model only has to be a glTF: an own `.blend` reader could replace `convert` later.

use crate::model3d::{self, MAX_MODEL_BYTES};
use serde_json::{json, Value};
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// Key in the converted model's `asset.extras`: Blender's version, the images it could not find, the materials that were not
/// translated and what else the script simplified.
pub const MARKER: &str = "talkerboxBlend";
/// Largest `.blend` file Blender is started for.
pub const MAX_BLEND_BYTES: u64 = 1024 * 1024 * 1024;
/// How long a conversion may take before Blender is stopped; the script limits baking itself (`BAKE_SECONDS`).
pub const TIMEOUT: Duration = Duration::from_secs(600);
/// Blender's output kept for the error message (the rest is read and dropped, see `drain`).
const MAX_LOG_BYTES: usize = 64 * 1024;
const EXE: &str = "blender.exe";
const SCRIPT: &str = include_str!("blend_export.py");

pub const NO_BLENDER: &str = "Blender 2.80 or newer is needed to import .blend files, and it was not found. Install it from blender.org/download or choose blender.exe under \"Blender\" on the Characters card. Without Blender, export the model from Blender as glTF (.glb) or FBX and import that file.";
pub const NOT_RIGGED: &str = "The Blender file has no armature (skeleton) with skin weights. Parent the meshes to an armature (Armature modifier, for example with automatic weights) in Blender, save, and import again.";

/// Whether a file is a Blender file: named `.blend`, with `BLENDER` or a compressed file (zstd since Blender 3.0, gzip
/// before) at the start. One under another name is refused: the UI asks before Blender opens a file, by its name.
pub fn sniff(head: &[u8], file_name: &str) -> Result<bool, &'static str> {
    let (plain, compressed) = (head.starts_with(b"BLENDER"), head.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) || head.starts_with(&[0x1F, 0x8B]));
    let named = file_name.to_ascii_lowercase().ends_with(".blend");
    if plain && !named {
        return Err("This is a Blender file, but its name does not end in .blend. If you trust where it comes from, rename it to end in .blend and import it again");
    }
    Ok(named && (plain || compressed))
}

/// The blender.exe a user-picked path designates: the file itself or the one in a picked folder; None for any other name.
pub fn exe_from_user_path(input: &Path, is_dir: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    crate::discovery::exe_named(input, EXE, is_dir)
}

/// Where Blender may be, in priority order: the saved path, `Blender Foundation\Blender <version>` under Program Files
/// (newest version first), Steam's default library, then PATH. Microsoft Store installs are not reachable (WindowsApps).
pub fn candidates(saved: Option<&Path>, program_files: &[PathBuf], path_env: Option<&std::ffi::OsStr>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = saved.and_then(|s| exe_from_user_path(s, |p| p.is_dir())).into_iter().collect();
    for pf in program_files {
        let mut versions: Vec<(Vec<u32>, PathBuf)> = std::fs::read_dir(pf.join("Blender Foundation"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let v = name.strip_prefix("Blender")?.trim().split('.').map(|n| n.parse().ok()).collect::<Option<Vec<u32>>>().unwrap_or_default();
                Some((v, e.path().join(EXE)))
            })
            .collect();
        versions.sort_by(|a, b| b.0.cmp(&a.0));
        out.extend(versions.into_iter().map(|(_, p)| p));
    }
    out.extend(program_files.iter().map(|pf| pf.join("Steam").join("steamapps").join("common").join("Blender").join(EXE)));
    if let Some(env) = path_env {
        out.extend(std::env::split_paths(env).filter(|d| !d.as_os_str().is_empty()).map(|d| d.join(EXE)));
    }
    out
}

/// The first Blender that exists, by `candidates` from the process environment.
pub fn find_on_system(saved: Option<&Path>) -> Option<PathBuf> {
    let pf: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    candidates(saved, &pf, std::env::var_os("PATH").as_deref()).into_iter().find(|p| p.is_file())
}

static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A fresh folder in the temp dir, removed with everything in it when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Result<Self, String> {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("talkerbox-blend-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create a temporary folder: {e}"))?;
        Ok(TempDir(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Reads a pipe to the end on a thread, keeping the first `MAX_LOG_BYTES` and, however much Blender logs, the script's
/// own `TB_` lines (as many bytes again).
fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let (mut kept, mut line) = (Vec::new(), Vec::new());
        if let Some(p) = pipe {
            let mut p = std::io::BufReader::new(p);
            // A line of any length is read in pieces.
            while let Ok(1..) = (&mut p).take(8192).read_until(b'\n', &mut line) {
                let limit = if line.starts_with(b"TB_") { 2 * MAX_LOG_BYTES } else { MAX_LOG_BYTES };
                if kept.len() + line.len() <= limit {
                    kept.extend_from_slice(&line);
                }
                line.clear();
            }
        }
        String::from_utf8_lossy(&kept).into_owned()
    })
}

/// Converts the `.blend` file `src` with Blender at `exe` into a binary glTF with the `MARKER` metadata; `bake` renders
/// complex materials into textures (slower). `track` gets
/// the started process (the app's job object). One conversion at a time; the model must still pass `model3d::parse`.
pub fn convert(exe: &Path, src: &Path, bake: bool, timeout: Duration, track: &dyn Fn(&Child)) -> Result<Vec<u8>, String> {
    let _one = BUSY.try_lock().map_err(|_| "Another Blender file is being converted; wait until it is done".to_string())?;
    let len = std::fs::metadata(src).map_err(|e| format!("Cannot read the model: {e}"))?.len();
    if len > MAX_BLEND_BYTES {
        return Err(format!("The Blender file is larger than {} MB", MAX_BLEND_BYTES / 1024 / 1024));
    }
    let dir = TempDir::new()?;
    let (script, out) = (dir.0.join("export.py"), dir.0.join("model.glb"));
    std::fs::write(&script, SCRIPT).map_err(|e| format!("Cannot write the export script: {e}"))?;
    let mut cmd = Command::new(exe);
    cmd.args(["--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "2", "--python"]).arg(&script).arg("--").arg(src).arg(&out).arg(if bake { "bake" } else { "plain" });
    crate::hidden(&mut cmd);
    // Blender's own temporary folder goes into ours: it leaves it behind when it is stopped or ends early.
    cmd.env("TEMP", &dir.0).env("TMP", &dir.0);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start Blender ({}): {e}", exe.display()))?;
    track(&child);
    let (stdout, stderr) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                crate::kill_tree(&mut child);
                return Err(format!("Blender did not finish the conversion within {} s and was stopped", timeout.as_secs()));
            }
        }
    };
    let (stdout, stderr) = (stdout.join().unwrap_or_default(), stderr.join().unwrap_or_default());
    let tagged = |tag: &'static str| stdout.lines().filter_map(move |l| l.trim_end().strip_prefix(tag)).map(str::trim);
    // Blender can crash while shutting down after it wrote the model (the script ends it early, but older scripts or
    // versions may not): a finished export with its output is a success whatever the exit code says.
    if !status.success() && !(tagged("TB_DONE").next().is_some() && out.is_file()) {
        let why = tagged("TB_ERROR ").next().map(str::to_string).or_else(|| stderr.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_string()));
        return Err(match why {
            Some(w) => format!("Blender could not convert the file: {}", w.chars().take(300).collect::<String>()),
            None => format!("Blender stopped while converting the file ({status})"),
        });
    }
    let size = std::fs::metadata(&out).map_err(|_| "Blender wrote no model".to_string())?.len();
    if size > MAX_MODEL_BYTES {
        return Err(format!("The converted model is larger than {} MB", MAX_MODEL_BYTES / 1024 / 1024));
    }
    let glb = std::fs::read(&out).map_err(|e| format!("Cannot read the converted model: {e}"))?;
    let version = tagged("TB_VERSION ").next().unwrap_or_default().to_string();
    let names = |tag| tagged(tag).map(str::to_string).collect();
    finish(&glb, &version, names("TB_MISSING_IMAGE "), names("TB_UNTRANSLATED "), names("TB_NOTICE "))
}

/// Puts Blender's version, the missing images, the materials the script could not translate and its notices into the
/// converted model's `asset.extras` (`MARKER`).
fn finish(glb: &[u8], version: &str, missing: Vec<String>, untranslated: Vec<String>, notices: Vec<String>) -> Result<Vec<u8>, String> {
    let (json, bin) = model3d::glb_chunks(glb)?;
    let mut g: Value = serde_json::from_slice(json).map_err(|e| format!("The converted model is damaged ({e})"))?;
    if !g["asset"].is_object() {
        return Err("The converted model is damaged (no asset)".into());
    }
    if !g["asset"]["extras"].is_object() {
        g["asset"]["extras"] = json!({});
    }
    g["asset"]["extras"][MARKER] = json!({ "version": version, "missingTextures": missing, "untranslatedMaterials": untranslated, "notices": notices });
    Ok(model3d::write_glb(&g, bin))
}

/// The Blender the import would use (`exe`, None if none is found) and the saved choice (None: found automatically).
#[derive(serde::Serialize)]
pub struct BlenderStatus {
    pub exe: Option<String>,
    pub saved: Option<String>,
}

fn status(saved: Option<String>) -> BlenderStatus {
    let exe = find_on_system(saved.as_deref().map(Path::new)).map(|p| p.display().to_string());
    BlenderStatus { exe, saved }
}

#[tauri::command(async)]
pub fn blender_status(app: tauri::AppHandle) -> BlenderStatus {
    status(crate::config::load(&app).blender_path)
}

/// Saves a user-picked blender.exe (or its folder); an empty path goes back to finding Blender automatically.
#[tauri::command(async)]
pub fn set_blender_path(app: tauri::AppHandle, path: String) -> Result<BlenderStatus, String> {
    let saved = match path.trim() {
        "" => None,
        p => {
            let exe = exe_from_user_path(Path::new(p), |p| p.is_dir()).ok_or("Please pick blender.exe or the folder containing it")?;
            if !exe.is_file() {
                return Err(format!("{} does not exist", exe.display()));
            }
            Some(exe.display().to_string())
        }
    };
    crate::config::update(&app, |s| s.blender_path = saved.clone())?;
    Ok(status(saved))
}

/// A store error of a converted model, said for a Blender file (no skin: `NOT_RIGGED`).
pub fn explain(e: String) -> String {
    if e.contains("no skeleton") { NOT_RIGGED.into() } else { e }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("talkerbox-blendtest-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The synthetic rigged figure (tests/fixtures), as Blender's exporter would write it.
    pub fn rigged() -> Vec<u8> {
        crate::fbx::tests::converted()
    }

    /// The same figure without its skin, like a Blender file without an armature.
    pub fn unrigged() -> Vec<u8> {
        let glb = rigged();
        let (json, bin) = model3d::glb_chunks(&glb).unwrap();
        let mut g: Value = serde_json::from_slice(json).unwrap();
        g.as_object_mut().unwrap().remove("skins");
        for n in g["nodes"].as_array_mut().unwrap() {
            n.as_object_mut().unwrap().remove("skin");
        }
        model3d::write_glb(&g, bin)
    }

    /// A stand-in for blender.exe: a batch file that logs its arguments and then does `body` (%9 is the output path).
    pub fn fake(dir: &Path, body: &str) -> PathBuf {
        let exe = dir.join("blender.cmd");
        std::fs::write(&exe, format!("@echo off\r\necho %*> \"%~dp0args.txt\"\r\necho %TEMP%> \"%~dp0temp.txt\"\r\nshift /1\r\n{body}\r\n")).unwrap();
        exe
    }

    /// A fake that copies `glb` to the output path and prints what the export script prints.
    pub fn fake_ok(dir: &Path, glb: &[u8]) -> PathBuf {
        std::fs::write(dir.join("out.glb"), glb).unwrap();
        fake(dir, "echo TB_VERSION 4.2\r\necho TB_MISSING_IMAGE skin.png\r\necho TB_UNTRANSLATED Lace trim\r\necho TB_NOTICE Hair: 10 of 20 strands are kept.\r\ncopy /y \"%~dp0out.glb\" %9 >nul\r\necho TB_DONE")
    }

    fn blend(dir: &Path) -> PathBuf {
        let f = dir.join("figure one.blend");
        std::fs::write(&f, b"BLENDER17-01v0502 fake").unwrap();
        f
    }

    /// Tests that convert take turns (`convert` refuses a second conversion at the same time).
    pub fn serial() -> std::sync::MutexGuard<'static, ()> {
        static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
        SERIAL.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn run(exe: &Path, src: &Path, timeout: Duration) -> Result<Vec<u8>, String> {
        let _turn = serial();
        convert(exe, src, true, timeout, &|_| {})
    }

    #[test]
    fn one_conversion_at_a_time() {
        let d = tmp("busy");
        let _turn = serial();
        let _busy = BUSY.lock().unwrap();
        assert!(convert(&fake_ok(&d, &rigged()), &blend(&d), true, TIMEOUT, &|_| {}).unwrap_err().contains("Another Blender file"));
    }

    /// With an installed Blender: converts the `.blend` file `TALKERBOX_BLEND_FILE` and prints what came out
    /// (`TALKERBOX_BLEND_PLAIN`: without baking).
    #[test]
    #[ignore]
    fn blender_real() {
        let src = PathBuf::from(std::env::var("TALKERBOX_BLEND_FILE").expect("TALKERBOX_BLEND_FILE"));
        let exe = find_on_system(None).expect("Blender installed");
        let _turn = serial();
        let t = Instant::now();
        let bake = std::env::var_os("TALKERBOX_BLEND_PLAIN").is_none();
        let r = convert(&exe, &src, bake, TIMEOUT, &|_| {}).and_then(|glb| model3d::parse(&glb, "x.blend").map(|p| p.manifest).map_err(explain));
        match r {
            Ok(m) => println!("{} in {:?}: {} {} joints {} triangles {} bytes {} missing {:?} untranslated {:?} notices {:?}", exe.display(), t.elapsed(), m.file, m.spec_version, m.stats.joints, m.stats.triangles, m.bytes, m.missing_textures, m.untranslated_materials, m.conversion_notices),
            Err(e) => println!("{} in {:?}: {e}", exe.display(), t.elapsed()),
        }
    }

    /// With an installed Blender: `tests/blend_fixture.py` builds a small rigged .blend, which is converted with baking.
    #[test]
    #[ignore]
    fn blender_converts_a_synthetic_file() {
        let d = tmp("synthetic");
        std::fs::create_dir_all(d.join("model")).unwrap();
        let exe = find_on_system(None).expect("Blender installed");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/blend_fixture.py");
        let made = Command::new(&exe).args(["--background", "--factory-startup", "--python-exit-code", "2", "--python"]).arg(fixture).arg("--").arg(&d).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let _ = std::fs::remove_file(d.join("ran.txt")); // building the file may run its driver
        let glb = run(&exe, &d.join("model/figure.blend"), TIMEOUT).unwrap();
        let m = model3d::parse(&glb, "figure.blend").unwrap().manifest;
        assert_eq!((m.format, m.stats.joints), (model3d::Format::Blend, 2));
        assert_eq!(m.missing_textures, ["outside.png: outside the folder of the .blend file"]);
        assert_eq!(m.untranslated_materials, ["Script"]);
        assert!(!d.join("ran.txt").exists(), "a driver or script of the file ran");
        let g: Value = serde_json::from_slice(model3d::glb_chunks(&glb).unwrap().0).unwrap();
        assert!(g["meshes"].as_array().unwrap().iter().any(|m| m["extras"]["targetNames"] == json!(["jawOpen"])), "{}", g["meshes"]);
        let textured = |name: &str| {
            let mat = g["materials"].as_array().unwrap().iter().find(|x| x["name"] == name).unwrap_or_else(|| panic!("{name}"));
            mat["pbrMetallicRoughness"]["baseColorTexture"].is_object()
        };
        // Baked; inside the folder; packed; outside the folder; an OSL script, which must not run.
        assert_eq!(["Noise", "Inside", "Packed", "Outside", "Script"].map(textured), [true, true, true, false, false]);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn sniffs_blend_files_by_content() {
        assert_eq!(sniff(b"BLENDER-v300REND", "x.blend"), Ok(true));
        assert_eq!(sniff(b"BLENDER17-01v0502", "Figure.BLEND"), Ok(true));
        assert_eq!(sniff(&[0x28, 0xB5, 0x2F, 0xFD, 0], "Figure.BLEND"), Ok(true));
        assert_eq!(sniff(&[0x1F, 0x8B, 8, 0], "old.blend"), Ok(true));
        assert_eq!(sniff(&[0x28, 0xB5, 0x2F, 0xFD, 0], "figure.glb"), Ok(false));
        assert_eq!(sniff(b"glTF\x02\0\0\0", "figure.blend"), Ok(false));
        for name in ["figur.glb", "figure", "figure.blend1", "figure.blend."] {
            assert!(sniff(b"BLENDER-v300REND", name).unwrap_err().contains("does not end in .blend"), "{name}");
            let f = tmp("sniff").join(name);
            std::fs::write(&f, b"BLENDER-v300REND").unwrap();
            assert!(crate::rig::import_model(f.parent().unwrap(), &f).unwrap_err().contains("does not end in .blend"), "{name}");
        }
    }

    #[test]
    fn the_saved_path_must_be_blender_exe_or_its_folder() {
        let d = tmp("path");
        assert_eq!(exe_from_user_path(&d, |p| p.is_dir()), Some(d.join("blender.exe")));
        assert_eq!(exe_from_user_path(Path::new(r"X:\Blender\BLENDER.EXE"), |_| false), Some(PathBuf::from(r"X:\Blender\BLENDER.EXE")));
        assert_eq!(exe_from_user_path(Path::new(r"X:\Blender\blender-launcher.exe"), |_| false), None);
        assert_eq!(exe_from_user_path(Path::new(r"X:\evil.exe"), |_| false), None);
        assert_eq!(exe_from_user_path(Path::new(""), |_| false), None);
    }

    #[test]
    fn discovery_takes_the_saved_path_then_the_newest_install_then_steam_then_path() {
        let d = tmp("find");
        let pf = d.join("pf");
        for v in ["Blender 3.6", "Blender 4.10", "Blender 4.2", "Blender", "Other"] {
            std::fs::create_dir_all(pf.join("Blender Foundation").join(v)).unwrap();
        }
        let path_env = std::env::join_paths([d.join("bin")]).unwrap();
        let c = candidates(Some(&d.join("mine").join("blender.exe")), std::slice::from_ref(&pf), Some(&path_env));
        let bf = pf.join("Blender Foundation");
        let expected = [
            d.join("mine").join("blender.exe"),
            bf.join("Blender 4.10").join(EXE),
            bf.join("Blender 4.2").join(EXE),
            bf.join("Blender 3.6").join(EXE),
            bf.join("Blender").join(EXE),
            pf.join("Steam").join("steamapps").join("common").join("Blender").join(EXE),
            d.join("bin").join(EXE),
        ];
        assert_eq!(c, expected);
        // A saved path of the wrong name is skipped; nothing installed leaves Steam and PATH.
        let c = candidates(Some(Path::new(r"X:\evil.exe")), &[d.join("none")], None);
        assert_eq!(c, vec![d.join("none").join("Steam").join("steamapps").join("common").join("Blender").join(EXE)]);
    }

    #[test]
    fn converts_with_a_fixed_argument_vector_and_marks_the_model() {
        let d = tmp("ok");
        let src = blend(&d);
        let glb = run(&fake_ok(&d, &rigged()), &src, TIMEOUT).unwrap();
        let args = std::fs::read_to_string(d.join("args.txt")).unwrap();
        let script = args.split_whitespace().nth(6).unwrap().to_string();
        assert!(args.starts_with("--background --factory-startup --disable-autoexec --python-exit-code 2 --python "), "{args}");
        assert!(args.contains(&format!(" -- \"{}\" ", src.display())) && args.trim_end().ends_with("model.glb bake"), "{args}");
        // Blender's temporary files go there too.
        assert_eq!(Path::new(std::fs::read_to_string(d.join("temp.txt")).unwrap().trim()), Path::new(&script).parent().unwrap());
        // Without baking only the last argument changes.
        let plain = { let _turn = serial(); convert(&fake_ok(&d, &rigged()), &src, false, TIMEOUT, &|_| {}) };
        assert!(plain.is_ok() && std::fs::read_to_string(d.join("args.txt")).unwrap().trim_end().ends_with("model.glb plain"));
        // The script and the output were in a temporary folder that is gone.
        assert!(script.ends_with("export.py") && !Path::new(&script).exists());
        let m = model3d::parse(&glb, "figure one.blend").unwrap().manifest;
        assert_eq!((m.format, m.file.as_str(), m.spec_version.as_str(), m.missing_textures.clone()), (model3d::Format::Blend, "blend.glb", "4.2", vec!["skin.png".to_string()]));
        assert_eq!(m.untranslated_materials, ["Lace trim"]);
        assert_eq!(m.conversion_notices, ["Hair: 10 of 20 strands are kept."]);
    }

    /// Blender logs warnings for every broken driver; the script's lines after them must still arrive.
    #[test]
    fn script_lines_survive_a_long_log() {
        let d = tmp("noise");
        std::fs::write(d.join("noise.txt"), "WARNING Invalid driver on Object\r\n".repeat(3 * MAX_LOG_BYTES / 30)).unwrap();
        std::fs::write(d.join("out.glb"), rigged()).unwrap();
        let body = "type \"%~dp0noise.txt\"\r\necho TB_UNTRANSLATED Lace\r\ncopy /y \"%~dp0out.glb\" %9 >nul\r\necho TB_DONE\r\nexit /b 3";
        let glb = run(&fake(&d, body), &blend(&d), TIMEOUT).unwrap();
        assert_eq!(model3d::parse(&glb, "x.blend").unwrap().manifest.untranslated_materials, ["Lace"]);
        let log = drain(Some(std::io::Cursor::new(vec![b'x'; 5 * MAX_LOG_BYTES]))).join().unwrap();
        assert_eq!(log.len(), MAX_LOG_BYTES);
    }

    #[test]
    fn failures_are_reported() {
        let d = tmp("fail");
        let src = blend(&d);
        let err = run(&fake(&d, "echo TB_VERSION 4.2\r\necho TB_ERROR Cannot read file: truncated\r\nexit /b 2"), &src, TIMEOUT).unwrap_err();
        assert!(err.contains("could not convert") && err.contains("truncated"), "{err}");
        let err = run(&fake(&d, "echo crashed 1>&2\r\nexit /b 3"), &src, TIMEOUT).unwrap_err();
        assert!(err.contains("crashed"), "{err}");
        assert_eq!(run(&fake(&d, "exit /b 0"), &src, TIMEOUT).unwrap_err(), "Blender wrote no model");
        // A crash while shutting down after the export finished does not lose the model.
        std::fs::write(d.join("out.glb"), rigged()).unwrap();
        assert!(run(&fake(&d, "copy /y \"%~dp0out.glb\" %9 >nul\r\necho TB_DONE\r\nexit /b 3"), &src, TIMEOUT).is_ok());
        // Without TB_DONE the same exit code is a failure, even if a file was written.
        assert!(run(&fake(&d, "copy /y \"%~dp0out.glb\" %9 >nul\r\nexit /b 3"), &src, TIMEOUT).is_err());
        assert!(run(&d.join("missing.exe"), &src, TIMEOUT).unwrap_err().contains("Cannot start Blender"));
        assert!(run(&fake_ok(&d, &rigged()), &d.join("gone.blend"), TIMEOUT).unwrap_err().contains("Cannot read"));
        // Output that is no glTF, and output beyond the model limit (a sparse file).
        assert!(run(&fake_ok(&d, b"not a model"), &src, TIMEOUT).is_err());
        let big = std::fs::File::create(d.join("big.glb")).unwrap();
        big.set_len(MAX_MODEL_BYTES + 1).unwrap();
        drop(big);
        let err = run(&fake(&d, "copy /y \"%~dp0big.glb\" %9 >nul"), &src, TIMEOUT).unwrap_err();
        assert!(err.contains("larger than"), "{err}");
    }

    #[test]
    fn a_hanging_blender_is_stopped_with_its_children() {
        let d = tmp("hang");
        let src = blend(&d);
        let t = Instant::now();
        let err = run(&fake(&d, "ping -n 30 127.0.0.1 >nul"), &src, Duration::from_secs(1)).unwrap_err();
        assert!(err.contains("within 1 s"), "{err}");
        assert!(TIMEOUT >= Duration::from_secs(600)); // baking a large file takes minutes
        assert!(t.elapsed() < Duration::from_secs(25), "{:?}", t.elapsed()); // less than the ping takes; taskkill is slow under load
    }

    #[test]
    fn an_unrigged_model_gets_the_blender_message() {
        let d = tmp("unrigged");
        let glb = run(&fake_ok(&d, &unrigged()), &blend(&d), TIMEOUT).unwrap();
        assert_eq!(model3d::parse(&glb, "x.blend").map(drop).map_err(explain).unwrap_err(), NOT_RIGGED);
        assert_eq!(explain("other".into()), "other");
    }
}
