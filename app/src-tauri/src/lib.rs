mod avatar;
mod background;
mod blend;
mod config;
mod discovery;
mod download;
mod emotion;
mod face;
mod faceanim;
mod fbx;
mod featured;
mod hf;
mod inpaint;
mod links;
mod model3d;
mod names;
mod ollama;
mod packs;
mod pmx;
mod rig;
mod sam;
mod stt;
mod term;
#[cfg(test)]
mod testsrv;
mod tinyvoca;
mod tts;
mod ttsupdate;
mod updater;

use config::{Settings, TtsEngine};
use ollama::{ChatMessage, ModelInfo};
use serde::Serialize;
use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, RunEvent, State};
use tokio::sync::Notify;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type Res<T> = Result<T, String>;

/// Progress update streamed to the frontend over a Tauri channel.
#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub message: String,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

pub fn net_err(e: reqwest::Error) -> String {
    if e.is_connect() {
        "Connection refused: is the server running?".into()
    } else if e.is_timeout() {
        "Request timed out".into()
    } else {
        format!("Network error: {e}")
    }
}

/// Configures a child process to run without a console window and with no stdin.
pub fn hidden(cmd: &mut Command) {
    cmd.stdin(Stdio::null()).creation_flags(CREATE_NO_WINDOW);
}

/// Configures a child process to run hidden with stdout/stderr appended to `log`.
pub fn background(cmd: &mut Command, log: &Path) -> Res<()> {
    if let Some(dir) = log.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let f = std::fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| format!("{}: {e}", log.display()))?;
    let f2 = f.try_clone().map_err(|e| e.to_string())?;
    hidden(cmd);
    cmd.stdout(f).stderr(f2);
    Ok(())
}

/// Kills a child and its descendants (ollama serve spawns runner processes).
pub(crate) fn kill_tree(child: &mut Child) {
    let ok = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &child.id().to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !ok {
        let _ = child.kill();
    }
    let _ = child.wait();
}

/// A Windows job object with KILL_ON_JOB_CLOSE: its handle closes when Talkerbox exits for any reason
/// (including a crash), which kills every assigned process and its descendants.
struct KillJob(isize);

impl KillJob {
    fn new() -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: plain Win32 calls with valid pointers; the struct is zero-initialised as the API allows.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&info) as u32,
            );
            (ok != 0).then_some(KillJob(job as isize))
        }
    }

    fn assign(&self, child: &Child) {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: both handles are valid for the duration of the call. Failure only loses crash cleanup.
        unsafe { windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(self.0 as _, child.as_raw_handle() as _) };
    }
}

/// Returns the exit description if the child has exited.
fn exited(child: &mut Child) -> Option<String> {
    child.try_wait().ok().flatten().map(|s| s.to_string())
}

#[derive(Default)]
struct TtsProc {
    child: Option<Child>,
    port: Option<u16>,
}

struct AppState {
    http: reqwest::Client,
    ollama: Mutex<Option<Child>>,
    ollama_log: Arc<Mutex<term::LogBuf>>,
    tts: Mutex<TtsProc>,
    /// Serialises TTS start/stop/restart (held across awaits, hence tokio's mutex).
    tts_life: tokio::sync::Mutex<()>,
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
    /// Ollama capabilities per model id (`/api/show`); cleared whenever the model list is reloaded.
    model_caps: Mutex<HashMap<String, Vec<String>>>,
    job: Option<KillJob>,
    stt: Mutex<Option<stt::Listener>>,
    /// Serialises speech input start/stop (held across awaits, like `tts_life`).
    stt_life: tokio::sync::Mutex<()>,
    /// Set while a reply is read aloud: speech input drops the audio (kept across listeners).
    stt_muted: Arc<AtomicBool>,
    /// Smart select model, loaded on first use while a mask editor is open (released when it closes).
    sam: Arc<Mutex<Option<sam::Sam>>>,
}

impl AppState {
    fn track(&self, child: &Child) {
        if let Some(j) = &self.job {
            j.assign(child);
        }
    }
    /// Registers a cancellable operation; the returned guard unregisters it on drop.
    fn op(&self, id: &str) -> OpGuard<'_> {
        let n = Arc::new(Notify::new());
        self.cancels.lock().unwrap().insert(id.to_string(), n.clone());
        OpGuard { state: self, id: id.to_string(), notify: n }
    }
    /// App exit: Ollama is killed with its runners; the sidecar gets the same graceful stop as `tts_stop`.
    fn kill_children(&self) {
        if let Some(l) = self.stt.lock().unwrap().take() {
            l.stop();
        }
        if let Some(mut c) = self.ollama.lock().unwrap().take() {
            kill_tree(&mut c);
        }
        let tts = {
            let mut t = self.tts.lock().unwrap();
            t.port = None;
            t.child.take()
        };
        if let Some(c) = tts {
            stop_gracefully(c);
        }
    }
}

struct OpGuard<'a> {
    state: &'a AppState,
    id: String,
    notify: Arc<Notify>,
}

impl Drop for OpGuard<'_> {
    fn drop(&mut self) {
        self.state.cancels.lock().unwrap().remove(&self.id);
    }
}

/// Large files and logs go to the local (non-roaming) app data dir.
fn data_dir(app: &AppHandle) -> Res<PathBuf> {
    app.path().app_local_data_dir().map_err(|e| format!("No app data dir: {e}"))
}

fn send<T: tauri::ipc::IpcResponse + Clone>(ch: &Channel<T>, v: T) {
    // A closed channel only means the window went away; the operation itself still completes.
    let _ = ch.send(v);
}

fn valid_model_name(name: &str) -> Res<()> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "._-:/".contains(c)) {
        return Err("Model name may only contain letters, digits and . _ - : /".into());
    }
    Ok(())
}

// ---------- settings ----------

#[tauri::command(async)]
fn get_settings(app: AppHandle) -> Settings {
    config::load(&app)
}

#[tauri::command(async)]
fn save_settings(app: AppHandle, settings: Settings) -> Res<()> {
    config::save_from_ui(&app, settings)
}

// ---------- ollama process ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OllamaStatus {
    running: bool,
    version: Option<String>,
    exe: Option<String>,
    started_by_app: bool,
}

#[tauri::command]
async fn ollama_status(app: AppHandle, state: State<'_, AppState>) -> Res<OllamaStatus> {
    let version = ollama::version(&state.http).await;
    let started_by_app = {
        let mut g = state.ollama.lock().unwrap();
        if g.as_mut().is_some_and(|c| exited(c).is_some()) {
            *g = None;
        }
        g.is_some()
    };
    let saved = config::load(&app).ollama_path.map(PathBuf::from);
    let exe = discovery::find_on_system(saved.as_deref()).map(|p| p.display().to_string());
    Ok(OllamaStatus { running: version.is_some(), version, exe, started_by_app })
}

/// Validates a user-picked folder or exe and persists it.
#[tauri::command(async)]
fn set_ollama_path(app: AppHandle, path: String) -> Res<String> {
    let exe = discovery::exe_from_user_path(Path::new(path.trim()), |p| p.is_dir())
        .ok_or("Please pick ollama.exe or the folder containing it")?;
    if !exe.is_file() {
        return Err(format!("{} does not exist", exe.display()));
    }
    let exe = exe.display().to_string();
    config::update(&app, |s| s.ollama_path = Some(exe.clone()))?;
    Ok(exe)
}

#[tauri::command]
async fn ollama_start(app: AppHandle, state: State<'_, AppState>) -> Res<OllamaStatus> {
    if ollama::version(&state.http).await.is_none() {
        let saved = config::load(&app).ollama_path.map(PathBuf::from);
        let exe = discovery::find_on_system(saved.as_deref()).ok_or("ollama.exe not found; set its path first")?;
        let mut child = ollama::spawn_serve(&exe)?;
        state.track(&child);
        let marker = state.ollama_log.lock().unwrap().push(format!("--- Talkerbox started {} serve ---", exe.display()));
        let _ = tauri::Emitter::emit(&app, term::EVENT, marker);
        if let Some(out) = child.stdout.take() {
            term::capture(out, state.ollama_log.clone(), app.clone());
        }
        if let Some(err) = child.stderr.take() {
            term::capture(err, state.ollama_log.clone(), app.clone());
        }
        *state.ollama.lock().unwrap() = Some(child);
        let start = Instant::now();
        loop {
            if ollama::version(&state.http).await.is_some() {
                break;
            }
            let gone = state.ollama.lock().unwrap().as_mut().and_then(exited);
            if let Some(code) = gone {
                *state.ollama.lock().unwrap() = None;
                return Err(format!("ollama serve exited ({code}); see the Ollama terminal view for its output"));
            }
            if start.elapsed() > Duration::from_secs(20) {
                return Err("ollama serve did not respond within 20 s".into());
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
    ollama_status(app, state).await
}

#[tauri::command]
async fn ollama_stop(app: AppHandle, state: State<'_, AppState>) -> Res<OllamaStatus> {
    let child = state.ollama.lock().unwrap().take();
    match child {
        Some(mut c) => tauri::async_runtime::spawn_blocking(move || kill_tree(&mut c)).await.map_err(|e| e.to_string())?,
        None => return Err("Ollama was not started by Talkerbox; stop it from its tray icon instead".into()),
    }
    ollama_status(app, state).await
}

/// Buffered output of the `ollama serve` that Talkerbox started; new lines arrive as `ollama-log` events.
#[tauri::command]
fn ollama_log(state: State<'_, AppState>) -> Vec<term::LogLine> {
    state.ollama_log.lock().unwrap().snapshot()
}

/// The terminal view tells whether it is open; closed, new lines are buffered but not sent as events.
#[tauri::command]
fn ollama_log_watch(open: bool) {
    term::set_watched(open);
}

#[tauri::command]
fn ollama_log_clear(state: State<'_, AppState>) {
    state.ollama_log.lock().unwrap().clear();
}

// ---------- chat & models ----------

#[tauri::command]
async fn list_models(app: AppHandle, state: State<'_, AppState>) -> Res<Vec<ModelInfo>> {
    let mut models = ollama::tags(&state.http).await?;
    state.model_caps.lock().unwrap().clear(); // a model may have been replaced under the same name
    let stored = config::load(&app).display_names;
    for m in &mut models {
        m.display_name = stored.get(&m.name).cloned().unwrap_or_else(|| names::from_id(&m.name));
    }
    Ok(models)
}

#[tauri::command]
async fn delete_model(app: AppHandle, state: State<'_, AppState>, name: String) -> Res<()> {
    ollama::delete(&state.http, &name).await?;
    config::update(&app, |s| s.display_names.remove(&name))?;
    Ok(())
}

/// HuggingFace model metadata (`/api/models/{repo}`) with a 5 s timeout; None on any failure.
async fn hf_model_json(http: &reqwest::Client, repo: &str) -> Option<serde_json::Value> {
    let url = format!("https://huggingface.co/api/models/{repo}");
    http.get(url).timeout(Duration::from_secs(5)).send().await.ok()?.error_for_status().ok()?.json().await.ok()
}

/// Canonical HF repo id; None on any failure.
async fn hf_repo_id(http: &reqwest::Client, repo: &str) -> Option<String> {
    hf_model_json(http, repo).await?.get("id").and_then(|i| i.as_str()).map(str::to_owned)
}

/// Capabilities of an installed model as Ollama reports them (e.g. "thinking"), cached until the next model list.
#[tauri::command]
async fn model_capabilities(state: State<'_, AppState>, model: String) -> Res<Vec<String>> {
    if let Some(c) = state.model_caps.lock().unwrap().get(&model) {
        return Ok(c.clone());
    }
    let caps = ollama::capabilities(&state.http, &model).await?;
    state.model_caps.lock().unwrap().insert(model, caps.clone());
    Ok(caps)
}

/// Streams reply tokens over `on_token` and the model's reasoning (if any) over `on_thinking`. `think: false`
/// switches reasoning off for models that support it. `system` (the model's system prompt, composed by the UI) is sent
/// as the first message; over `ollama::MAX_SYSTEM_CHARS` chars it is rejected. Resolves with cancellation flag and
/// Ollama's final eval stats.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // command arguments come from the frontend by name
async fn chat(
    state: State<'_, AppState>,
    id: String,
    model: String,
    messages: Vec<ChatMessage>,
    system: Option<String>,
    think: bool,
    on_token: Channel<String>,
    on_thinking: Channel<String>,
) -> Res<ollama::ChatResult> {
    let op = state.op(&id);
    // Unknown support (lookup failed) counts as none: `think` must not reach models without it.
    let think_off = !think
        && model_capabilities(state.clone(), model.clone()).await.is_ok_and(|c| c.iter().any(|c| c == "thinking"));
    ollama::chat(&state.http, &model, system.as_deref(), &messages, think_off, &op.notify, |p| {
        match p {
            ollama::Piece::Content(t) => send(&on_token, t),
            ollama::Piece::Thinking(t) => send(&on_thinking, t),
        }
        Ok(())
    })
    .await
}

/// Loads the model into memory ahead of the first message, so the chat can show the loading. Ok(true) if cancelled.
#[tauri::command]
async fn load_model(state: State<'_, AppState>, id: String, model: String) -> Res<bool> {
    valid_model_name(&model)?;
    let op = state.op(&id);
    ollama::load(&state.http, &model, &op.notify).await
}

#[tauri::command]
fn cancel(state: State<'_, AppState>, id: String) {
    if let Some(n) = state.cancels.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

#[tauri::command]
async fn pull_model(state: State<'_, AppState>, id: String, input: String, on_progress: Channel<Progress>) -> Res<bool> {
    let name = hf::pull_target(&input)?;
    let op = state.op(&id);
    send(&on_progress, Progress { message: format!("Pulling {name}"), completed: None, total: None });
    ollama::pull(&state.http, &name, &op.notify, |p| send(&on_progress, p)).await
}

/// Downloads a .gguf from any http(s) URL (resumable), then imports it into Ollama as `model_name`.
#[tauri::command]
async fn import_gguf_url(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    url: String,
    model_name: String,
    on_progress: Channel<Progress>,
) -> Res<bool> {
    let model_name = model_name.trim();
    valid_model_name(model_name)?;
    let (url, file) = download::gguf_file_name(&url)?;
    // One folder per URL: resume never mixes files, and a finished download is reused when an import is retried.
    let root = data_dir(&app)?.join("gguf");
    let folder = root.join(download::url_hash(url.as_str()));
    // shortcut: assumes one GGUF import at a time (the Models view runs one); track active folders if that changes.
    download::remove_other_dirs(&root, &folder);
    let dest = folder.join(&file);
    let hf_repo = names::hf_repo_from_url(&url);
    let op = state.op(&id);
    if !dest.is_file() && download::download(&state.http, url, &dest, None, None, &op.notify, |p| send(&on_progress, p)).await? {
        return Ok(true);
    }
    if ollama::import_gguf(&state.http, &dest, model_name, &op.notify, |p| send(&on_progress, p)).await? {
        return Ok(true);
    }
    // Ollama keeps its own copy of the blob; drop ours to avoid storing the model twice.
    let _ = tokio::fs::remove_dir_all(&folder).await;
    let repo = match hf_repo {
        Some(r) => Some(hf_repo_id(&state.http, &r).await.unwrap_or(r)),
        None => None,
    };
    let display = names::for_import(repo.as_deref(), &file);
    // Ollama lists untagged names as `<name>:latest`.
    let key = if model_name.contains(':') { model_name.to_string() } else { format!("{model_name}:latest") };
    config::update(&app, |s| s.display_names.insert(key, display))?;
    Ok(false)
}

// ---------- TTS ----------

#[derive(Serialize)]
struct TtsFile {
    name: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TtsStatus {
    sidecar_present: bool,
    /// Why the sidecar is unavailable (paths checked), when it is.
    sidecar_error: Option<String>,
    model_ready: bool,
    model_file: Option<TtsFile>,
    voices_file: Option<TtsFile>,
    running: bool,
    model_dir: String,
    /// True when the user pointed Talkerbox at an existing folder instead of the app data dir.
    custom_dir: bool,
    default_model_url: &'static str,
    default_voices_url: &'static str,
    /// Engine whose voices the sidecar serves.
    engine: TtsEngine,
    tinyvoca: TinyVocaStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TinyVocaStatus {
    ready: bool,
    /// Every file of `tinyvoca::FILES`, in that order; size 0 = missing or too small.
    files: Vec<TtsFile>,
    model_dir: String,
    custom_dir: bool,
    /// Bytes of all files together (the full download).
    download_size: u64,
}

/// Active Kokoro folder and whether it is user-chosen.
fn tts_dir(app: &AppHandle) -> Res<(PathBuf, bool)> {
    Ok(match config::load(app).tts_model_dir {
        Some(d) => (PathBuf::from(d), true),
        None => (data_dir(app)?.join("tts"), false),
    })
}

/// Active TinyVoca folder and whether it is user-chosen.
fn tinyvoca_dir(app: &AppHandle) -> Res<(PathBuf, bool)> {
    Ok(match config::load(app).tinyvoca_dir {
        Some(d) => (PathBuf::from(d), true),
        None => (data_dir(app)?.join("tts").join("tinyvoca"), false),
    })
}

fn tts_file(p: &Path) -> TtsFile {
    TtsFile {
        name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        size: std::fs::metadata(p).map(|m| m.len()).unwrap_or(0),
    }
}

#[tauri::command(async)]
fn tts_status(app: AppHandle, state: State<'_, AppState>) -> Res<TtsStatus> {
    let (dir, custom_dir) = tts_dir(&app)?;
    let running = {
        let mut t = state.tts.lock().unwrap();
        if t.child.as_mut().is_some_and(|c| exited(c).is_some()) {
            *t = TtsProc::default();
        }
        t.port.is_some()
    };
    let sidecar = tts::sidecar_path();
    let files = tts::model_files(&dir);
    let (tv_dir, tv_custom) = tinyvoca_dir(&app)?;
    let tv_files = tinyvoca::present(&tv_dir);
    Ok(TtsStatus {
        sidecar_present: sidecar.is_ok(),
        sidecar_error: sidecar.err(),
        model_ready: files.is_some(),
        model_file: files.as_ref().map(|f| tts_file(&f.0)),
        voices_file: files.as_ref().map(|f| tts_file(&f.1)),
        running,
        model_dir: dir.display().to_string(),
        custom_dir,
        default_model_url: tts::KOKORO_MODEL_URL,
        default_voices_url: tts::KOKORO_VOICES_URL,
        engine: config::load(&app).tts_engine,
        tinyvoca: TinyVocaStatus {
            ready: tv_files.iter().all(Option::is_some),
            files: tinyvoca::FILES
                .iter()
                .zip(&tv_files)
                .map(|(f, p)| TtsFile { name: f.name.into(), size: p.as_ref().map_or(0, |p| p.1) })
                .collect(),
            model_dir: tv_dir.display().to_string(),
            custom_dir: tv_custom,
            download_size: tinyvoca::total_size(),
        },
    })
}

/// Points Talkerbox at an existing folder with Kokoro files (None = back to the app data dir).
#[tauri::command(async)]
fn set_tts_model_dir(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> Res<TtsStatus> {
    let path = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    if let Some(p) = &path {
        if tts::model_files(Path::new(p)).is_none() {
            return Err(format!("No Kokoro model (.onnx) and voices (.bin) file found in {p}"));
        }
    }
    config::update(&app, |s| s.tts_model_dir = path)?;
    tts_status(app, state)
}

/// Deletes the Kokoro files from the app data dir (never from a user-chosen folder).
#[tauri::command]
async fn delete_tts_files(app: AppHandle, state: State<'_, AppState>) -> Res<TtsStatus> {
    let (dir, custom) = tts_dir(&app)?;
    if custom {
        return Err("Files in a user-chosen folder are not deleted; switch back to the default folder instead".into());
    }
    {
        let _life = state.tts_life.lock().await;
        // Stop first: the sidecar may hold the files open.
        if config::load(&app).tts_engine == TtsEngine::Kokoro {
            stop_tts_locked(&state).await;
        }
        if let Some((m, v)) = tts::model_files(&dir) {
            for f in [m, v] {
                std::fs::remove_file(&f).map_err(|e| format!("{}: {e}", f.display()))?;
            }
        }
    }
    tts_status(app, state)
}

#[tauri::command]
async fn download_tts_file(app: AppHandle, state: State<'_, AppState>, id: String, url: String, on_progress: Channel<Progress>) -> Res<bool> {
    let (url, file) = tts::base_file_url(&url)?;
    let dest = tts_dir(&app)?.0.join(file);
    let sha = tts::pinned_sha256(url.as_str());
    let op = state.op(&id);
    download::download(&state.http, url, &dest, None, sha, &op.notify, |p| send(&on_progress, p)).await
}

/// Points Talkerbox at an existing folder with the TinyVoca files (None = back to the app data dir).
#[tauri::command(async)]
fn set_tinyvoca_dir(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> Res<TtsStatus> {
    let path = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    if let Some(p) = &path {
        let missing: Vec<&str> = tinyvoca::FILES.iter().zip(tinyvoca::present(Path::new(p))).filter(|(_, x)| x.is_none()).map(|(f, _)| f.name).collect();
        if !missing.is_empty() {
            return Err(format!("Missing in {p}: {}", missing.join(", ")));
        }
    }
    config::update(&app, |s| s.tinyvoca_dir = path)?;
    tts_status(app, state)
}

/// Deletes the TinyVoca files from the app data dir (never from a user-chosen folder).
#[tauri::command]
async fn delete_tinyvoca_files(app: AppHandle, state: State<'_, AppState>) -> Res<TtsStatus> {
    let (dir, custom) = tinyvoca_dir(&app)?;
    if custom {
        return Err("Files in a user-chosen folder are not deleted; switch back to the default folder instead".into());
    }
    {
        let _life = state.tts_life.lock().await;
        if config::load(&app).tts_engine == TtsEngine::Tinyvoca {
            stop_tts_locked(&state).await;
        }
        for f in &tinyvoca::FILES {
            let p = dir.join(f.name);
            if p.is_file() {
                std::fs::remove_file(&p).map_err(|e| format!("{}: {e}", p.display()))?;
            }
        }
    }
    tts_status(app, state)
}

/// Downloads every TinyVoca file that is not complete yet (exact size, SHA-256 checked) into the default folder.
/// Ok(true) if cancelled; finished files stay and partial ones resume next time.
#[tauri::command]
async fn download_tinyvoca(app: AppHandle, state: State<'_, AppState>, id: String, on_progress: Channel<Progress>) -> Res<bool> {
    let (dir, custom) = tinyvoca_dir(&app)?;
    if custom {
        return Err("Downloads go to the default folder; switch back to it first".into());
    }
    let op = state.op(&id);
    let todo: Vec<&tinyvoca::ModelFile> = tinyvoca::FILES.iter().filter(|f| tinyvoca::needs_download(&dir, f)).collect();
    for (n, f) in todo.iter().enumerate() {
        let (url, _) = download::safe_file_name(f.url)?;
        let label = format!("{} ({}/{})", f.name, n + 1, todo.len());
        let on = |p: Progress| send(&on_progress, Progress { message: format!("{label}: {}", p.message), ..p });
        if download::download(&state.http, url, &dir.join(f.name), Some(f.size), Some(f.sha256), &op.notify, on).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Selects the engine whose voices the sidecar serves and restarts a running sidecar with it.
#[tauri::command]
async fn set_tts_engine(app: AppHandle, state: State<'_, AppState>, engine: TtsEngine) -> Res<TtsStatus> {
    let ready = match engine {
        TtsEngine::Kokoro => tts::model_files(&tts_dir(&app)?.0).is_some(),
        TtsEngine::Tinyvoca => tinyvoca::ready(&tinyvoca_dir(&app)?.0),
    };
    if !ready {
        return Err("Download or choose this engine's files first".into());
    }
    config::update(&app, |s| s.tts_engine = engine)?;
    restart_tts_if_running(&app, &state).await?;
    tts_status(app, state)
}

/// Extra voices live in `tts/voices` of the app data dir (never in a user-chosen model folder).
fn voices_dir(app: &AppHandle) -> Res<PathBuf> {
    Ok(data_dir(app)?.join("tts").join("voices"))
}

fn packs_dir(app: &AppHandle) -> Res<PathBuf> {
    Ok(data_dir(app)?.join("tts").join("packs"))
}

#[derive(Serialize)]
struct LinkInfo {
    kind: tts::LinkKind,
    /// Suggested pack name (model links only).
    name: String,
    /// Candidate language codes from HuggingFace tags (model links only, may be empty).
    languages: Vec<String>,
}

/// Classifies a TTS link; for .onnx models also suggests a pack name and languages (HF API, 5 s timeout).
#[tauri::command]
async fn tts_link_info(state: State<'_, AppState>, url: String) -> Res<LinkInfo> {
    let kind = tts::link_kind(&url)?;
    let mut info = LinkInfo { kind, name: String::new(), languages: Vec::new() };
    if info.kind == tts::LinkKind::Model {
        let (u, file) = download::safe_file_name(tts::direct_url(&url)?.as_ref())?;
        let repo = names::hf_repo_from_url(&u);
        info.name = names::for_import(repo.as_deref(), &file);
        if let Some(v) = match repo {
            Some(r) => hf_model_json(&state.http, &r).await,
            None => None,
        } {
            let tags: Vec<String> = serde_json::from_value(v["tags"].clone()).unwrap_or_default();
            info.languages = packs::languages_from_tags(&tags);
        }
    }
    Ok(info)
}

#[tauri::command(async)]
fn list_packs(app: AppHandle) -> Res<Vec<packs::Pack>> {
    Ok(packs::list(&packs_dir(&app)?).into_iter().map(|(_, p)| p).collect())
}

/// Downloads `url` into `folder`, labelling progress; returns the stored file name, or None if cancelled.
async fn fetch_into(
    state: &AppState,
    notify: &Notify,
    url: String,
    folder: &Path,
    max: u64,
    label: &str,
    ch: &Channel<Progress>,
) -> Res<Option<String>> {
    let (u, file) = download::safe_file_name(&url)?;
    let on = |p: Progress| send(ch, Progress { message: format!("{label}: {}", p.message), ..p });
    if download::download(&state.http, u, &folder.join(&file), Some(max), None, notify, on).await? {
        return Ok(None);
    }
    Ok(Some(file))
}

/// Creates a language pack: downloads the ONNX model, optional vocab and voices into `tts/packs/<id>`,
/// writes pack.json last (so the sidecar never sees half a pack) and restarts a running sidecar.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn create_pack(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
    language: String,
    model_url: String,
    vocab_url: Option<String>,
    voice_urls: Vec<String>,
    on_progress: Channel<Progress>,
) -> Res<bool> {
    let name = name.trim().to_string();
    let language = language.trim().to_lowercase();
    if name.is_empty() {
        return Err("Please enter a pack name".into());
    }
    if !packs::valid_language(&language) {
        return Err("Language must be an espeak-ng code such as de or pt-br".into());
    }
    let model_url = tts::url_of_kind(&model_url, tts::LinkKind::Model)?;
    let vocab_url = vocab_url.filter(|v| !v.trim().is_empty()).map(|v| tts::url_of_kind(&v, tts::LinkKind::Vocab)).transpose()?;
    let voice_urls = voice_urls.iter().filter(|v| !v.trim().is_empty()).map(|v| tts::voice_url(v)).collect::<Res<Vec<_>>>()?;
    if voice_urls.is_empty() {
        return Err("Add at least one voice link".into());
    }
    let root = packs_dir(&app)?;
    let pack_id = packs::unique_id(&name, |c| root.join(c).exists());
    let folder = root.join(&pack_id);
    // Exclusive: a second install that picked the same id at the same time fails instead of sharing the folder.
    std::fs::create_dir_all(&root).and_then(|()| std::fs::create_dir(&folder)).map_err(|e| format!("{}: {e}", folder.display()))?;

    let result: Res<Option<packs::Pack>> = async {
        let op = state.op(&id);
        let Some(model) = fetch_into(&state, &op.notify, model_url, &folder, tts::MAX_MODEL_BYTES, "Model", &on_progress).await? else {
            return Ok(None);
        };
        let vocab = match vocab_url {
            Some(u) => match fetch_into(&state, &op.notify, u, &folder, tts::MAX_VOCAB_BYTES, "Vocab", &on_progress).await? {
                Some(f) => Some(f),
                None => return Ok(None),
            },
            None => None,
        };
        let mut voices = Vec::new();
        for (n, u) in voice_urls.into_iter().enumerate() {
            let label = format!("Voice {}", n + 1);
            let Some(f) = fetch_into(&state, &op.notify, u, &folder, tts::MAX_VOICE_BYTES, &label, &on_progress).await? else {
                return Ok(None);
            };
            if !voices.contains(&f) {
                voices.push(f);
            }
        }
        Ok(Some(packs::Pack { id: pack_id.clone(), name, language, model, vocab, voices }))
    }
    .await;

    match result {
        Ok(Some(pack)) => finish_pack(&app, &state, &folder, &pack, &on_progress).await.map(|_| false),
        // Cancelled or failed: remove the incomplete pack folder.
        other => {
            let _ = std::fs::remove_dir_all(&folder);
            other.map(|_| true)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FeaturedView {
    #[serde(flatten)]
    pack: &'static featured::Featured,
    total_size: u64,
    installed: bool,
}

#[tauri::command(async)]
fn list_featured(app: AppHandle) -> Res<Vec<FeaturedView>> {
    let installed: Vec<String> = packs::list(&packs_dir(&app)?).into_iter().map(|(_, p)| p.id).collect();
    Ok(featured::FEATURED
        .iter()
        .map(|f| FeaturedView {
            pack: f,
            total_size: f.model.size + f.voices.iter().map(|v| v.size).sum::<u64>(),
            installed: installed.iter().any(|i| i == f.id),
        })
        .collect())
}

/// Downloads one featured file (size must match exactly) and applies its conversion. None if cancelled.
async fn fetch_featured(
    state: &AppState,
    notify: &Notify,
    f: &featured::FeaturedFile,
    folder: &Path,
    label: &str,
    ch: &Channel<Progress>,
) -> Res<Option<()>> {
    let (u, raw_name) = download::safe_file_name(f.url)?;
    let raw_path = folder.join(&raw_name);
    let on = |p: Progress| send(ch, Progress { message: format!("{label}: {}", p.message), ..p });
    if download::download(&state.http, u, &raw_path, Some(f.size), Some(f.sha256), notify, on).await? {
        return Ok(None);
    }
    let got = std::fs::metadata(&raw_path).map(|m| m.len()).unwrap_or(0);
    if got != f.size {
        return Err(format!("{raw_name}: got {got} bytes, expected {}", f.size));
    }
    if f.convert == featured::Convert::RawStyleToNpy {
        let raw = std::fs::read(&raw_path).map_err(|e| e.to_string())?;
        std::fs::write(folder.join(f.file), featured::raw_f32_to_npy(&raw)?).map_err(|e| e.to_string())?;
        std::fs::remove_file(&raw_path).map_err(|e| e.to_string())?;
    } else if raw_name != f.file {
        std::fs::rename(&raw_path, folder.join(f.file)).map_err(|e| e.to_string())?;
    }
    Ok(Some(()))
}

/// One-click install of a curated pack; ends up exactly like a user-made pack.
#[tauri::command]
async fn install_featured(app: AppHandle, state: State<'_, AppState>, id: String, featured_id: String, on_progress: Channel<Progress>) -> Res<bool> {
    let f = featured::find(&featured_id).ok_or("Unknown featured pack")?;
    let folder = packs_dir(&app)?.join(f.id);
    if folder.join(packs::MANIFEST).exists() {
        return Err(format!("{} is already installed", f.name));
    }
    std::fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let result: Res<Option<()>> = async {
        let op = state.op(&id);
        if fetch_featured(&state, &op.notify, &f.model, &folder, "Model", &on_progress).await?.is_none() {
            return Ok(None);
        }
        for (n, v) in f.voices.iter().enumerate() {
            if fetch_featured(&state, &op.notify, v, &folder, &format!("Voice {}", n + 1), &on_progress).await?.is_none() {
                return Ok(None);
            }
        }
        Ok(Some(()))
    }
    .await;
    match result {
        Ok(Some(())) => {
            let pack = packs::Pack {
                id: f.id.into(),
                name: f.name.into(),
                language: f.language.into(),
                model: f.model.file.into(),
                vocab: None,
                voices: f.voices.iter().map(|v| v.file.to_string()).collect(),
            };
            finish_pack(&app, &state, &folder, &pack, &on_progress).await.map(|_| false)
        }
        other => {
            let _ = std::fs::remove_dir_all(&folder);
            other.map(|_| true)
        }
    }
}

fn find_pack(app: &AppHandle, pack_id: &str) -> Res<(PathBuf, packs::Pack)> {
    packs::list(&packs_dir(app)?).into_iter().find(|(_, p)| p.id == pack_id).ok_or_else(|| "No such pack".into())
}

#[tauri::command]
async fn add_pack_voice(app: AppHandle, state: State<'_, AppState>, id: String, pack_id: String, url: String, on_progress: Channel<Progress>) -> Res<bool> {
    let (folder, mut pack) = find_pack(&app, &pack_id)?;
    let url = tts::voice_url(&url)?;
    {
        let op = state.op(&id);
        let Some(f) = fetch_into(&state, &op.notify, url, &folder, tts::MAX_VOICE_BYTES, "Voice", &on_progress).await? else {
            return Ok(true);
        };
        if !pack.voices.contains(&f) {
            pack.voices.push(f);
        }
    }
    finish_pack(&app, &state, &folder, &pack, &on_progress).await.map(|_| false)
}

/// Shared tail of every pack install/change: write pack.json (last, so the sidecar never sees half a pack),
/// restart a running sidecar and confirm it really loaded the pack. Installed files stay on failure.
async fn finish_pack(app: &AppHandle, state: &AppState, folder: &Path, pack: &packs::Pack, ch: &Channel<Progress>) -> Res<()> {
    packs::write_manifest(folder, pack)?;
    send(ch, Progress { message: "Restarting TTS to load the pack".into(), completed: None, total: None });
    restart_tts_if_running(app, state).await?;
    let Some(port) = state.tts.lock().unwrap().port else {
        return Ok(()); // TTS is off: nothing to check now.
    };
    let list = tts::voices(&state.http, port).await?;
    if list.details.iter().any(|d| d.pack.as_deref() == Some(pack.id.as_str())) {
        Ok(())
    } else {
        Err(format!("Pack '{}' was installed but not loaded by the speech engine; see logs\\sidecar.log in the app data folder", pack.id))
    }
}

#[tauri::command]
async fn delete_pack(app: AppHandle, state: State<'_, AppState>, pack_id: String) -> Res<()> {
    let (folder, _) = find_pack(&app, &pack_id)?;
    let _life = state.tts_life.lock().await;
    // Stop first: the sidecar may hold the model file open.
    let was_running = state.tts.lock().unwrap().port.is_some();
    stop_tts_locked(&state).await;
    std::fs::remove_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    if was_running {
        start_tts_locked(&app, &state).await?;
    }
    Ok(())
}

#[tauri::command(async)]
fn list_custom_voices(app: AppHandle) -> Res<Vec<TtsFile>> {
    Ok(tts::custom_voices(&voices_dir(&app)?).iter().map(|p| tts_file(p)).collect())
}

/// Downloads a voice file (HF blob links are converted to raw links), max 50 MB, then restarts a running sidecar.
#[tauri::command]
async fn download_voice(app: AppHandle, state: State<'_, AppState>, id: String, url: String, on_progress: Channel<Progress>) -> Res<bool> {
    let (url, file) = download::safe_file_name(&tts::voice_url(&url)?)?;
    let dest = voices_dir(&app)?.join(file);
    {
        let op = state.op(&id);
        if download::download(&state.http, url, &dest, Some(tts::MAX_VOICE_BYTES), None, &op.notify, |p| send(&on_progress, p)).await? {
            return Ok(true);
        }
    }
    send(&on_progress, Progress { message: "Restarting TTS to load the voice".into(), completed: None, total: None });
    restart_tts_if_running(&app, &state).await?;
    Ok(false)
}

#[tauri::command]
async fn delete_custom_voice(app: AppHandle, state: State<'_, AppState>, name: String) -> Res<()> {
    let dir = voices_dir(&app)?;
    // Only names of files actually listed in the voices folder are accepted (no path traversal).
    let path = tts::custom_voices(&dir).into_iter().find(|p| p.file_name().is_some_and(|n| n.to_string_lossy() == name)).ok_or("No such voice file")?;
    std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    restart_tts_if_running(&app, &state).await
}

// TTS lifecycle: every start/stop/restart holds `state.tts_life`, so parallel calls run one after another
// and each sees the state the previous one left. The `*_locked` helpers expect the caller to hold it.

/// Starts the sidecar unless it is already running.
async fn start_tts_locked(app: &AppHandle, state: &AppState) -> Res<()> {
    if state.tts.lock().unwrap().port.is_some() {
        return Ok(());
    }
    let exe = tts::sidecar_path()?;
    let args = match config::load(app).tts_engine {
        TtsEngine::Kokoro => {
            let (model, voices) = tts::model_files(&tts_dir(app)?.0).ok_or("Kokoro model files are missing; download them on the Speech page")?;
            tts::kokoro_args(&model, &voices, tts::voices_dir_arg(&voices_dir(app)?), packs::dir_arg(&packs_dir(app)?))
        }
        TtsEngine::Tinyvoca => {
            let dir = tinyvoca_dir(app)?.0;
            if !tinyvoca::ready(&dir) {
                return Err("Kartoffel TinyVoca files are missing; download them on the Speech page".into());
            }
            tinyvoca::args(&dir)
        }
    };
    // The mood encoder loads from here on first use, so it may be downloaded while the sidecar runs.
    let args = [args, vec!["--emotion-dir".into(), emotion::encoder_dir(app)?.into()]].concat();
    let data = data_dir(app)?;
    let (child, ready) = tts::spawn(&exe, &args, &data.join("logs").join("sidecar.log"), &data.join("tts-tmp"))?;
    state.track(&child);
    state.tts.lock().unwrap().child = Some(child);
    let ready = tts::wait_ready(&state.http, ready, || state.tts.lock().unwrap().child.as_mut().and_then(exited)).await;
    match ready {
        Ok(port) => {
            state.tts.lock().unwrap().port = Some(port);
            Ok(())
        }
        Err(e) => {
            stop_tts_locked(state).await;
            Err(e)
        }
    }
}

/// Takes the sidecar out of the state and stops it (see `stop_gracefully`).
async fn stop_tts_locked(state: &AppState) {
    let child = {
        let mut t = state.tts.lock().unwrap();
        t.port = None;
        t.child.take()
    };
    if let Some(c) = child {
        let _ = tauri::async_runtime::spawn_blocking(move || stop_gracefully(c)).await;
    }
}

/// Closes the child's stdin and waits up to 3 s for it to exit before killing it. The sidecar exits on stdin
/// EOF, and only a clean exit lets its PyInstaller bootloader delete the unpacked `_MEI*` folder.
fn stop_gracefully(mut c: Child) {
    drop(c.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if c.try_wait().ok().flatten().is_some() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    kill_tree(&mut c);
}

/// Restarts a running sidecar so it rescans voices and packs (also right after a start that was in progress).
async fn restart_tts_if_running(app: &AppHandle, state: &AppState) -> Res<()> {
    let _life = state.tts_life.lock().await;
    if state.tts.lock().unwrap().port.is_some() {
        stop_tts_locked(state).await;
        start_tts_locked(app, state).await?;
    }
    Ok(())
}

#[tauri::command]
async fn tts_start(app: AppHandle, state: State<'_, AppState>) -> Res<TtsStatus> {
    {
        let _life = state.tts_life.lock().await;
        start_tts_locked(&app, &state).await?;
    }
    tts_status(app, state)
}

#[tauri::command]
async fn tts_stop(app: AppHandle, state: State<'_, AppState>) -> Res<TtsStatus> {
    {
        let _life = state.tts_life.lock().await;
        stop_tts_locked(&state).await;
    }
    tts_status(app, state)
}

fn tts_port(state: &AppState) -> Res<u16> {
    state.tts.lock().unwrap().port.ok_or_else(|| "TTS is not running".into())
}

#[tauri::command]
async fn tts_voices(state: State<'_, AppState>) -> Res<tts::VoiceList> {
    tts::voices(&state.http, tts_port(&state)?).await
}

/// Raw binary IPC response: one flag byte (1 = sidecar used the base model as fallback) followed by the WAV.
/// A binary response cannot carry headers, so the flag travels in-band.
#[tauri::command]
async fn tts_synthesize(state: State<'_, AppState>, text: String, voice: String, speed: f32) -> Res<Response> {
    let speed = speed.clamp(0.5, 2.0);
    Ok(Response::new(tts::synthesize(&state.http, tts_port(&state)?, &text, &voice, speed).await?))
}

// ---------- speech input ----------

fn stt_dir(app: &AppHandle) -> Res<PathBuf> {
    Ok(data_dir(app)?.join("stt"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SttModelView {
    lang: &'static str,
    name: &'static str,
    installed: bool,
    /// Bytes on disk of the installed model folder.
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SttStatus {
    /// Why speech input cannot run at all (Vosk runtime missing), if so.
    runtime_error: Option<String>,
    listening: bool,
    models: Vec<SttModelView>,
}

#[tauri::command(async)]
fn stt_status(app: AppHandle, state: State<'_, AppState>) -> Res<SttStatus> {
    let dir = stt_dir(&app)?;
    stt::clean_stale(&dir);
    Ok(SttStatus {
        runtime_error: stt::runtime_error(),
        listening: state.stt.lock().unwrap().as_ref().is_some_and(|l| l.running()),
        models: stt::MODELS
            .iter()
            .map(|&(lang, name)| {
                let installed = stt::installed(&dir.join(name));
                SttModelView { lang, name, installed, bytes: if installed { stt::disk_size(&dir.join(name)) } else { 0 } }
            })
            .collect(),
    })
}

/// Deletes the installed Vosk model for `lang` (only names from the known model list, inside `stt\`).
/// Refused while speech input is listening with that model; stop the microphone first.
#[tauri::command]
async fn stt_remove_model(app: AppHandle, state: State<'_, AppState>, lang: String) -> Res<()> {
    let name = stt::model_name(&lang)?;
    let root = stt_dir(&app)?;
    // Held to the end, so a speech input start cannot load the model while it is being deleted.
    let _life = state.stt_life.lock().await;
    refuse_if_listening(&state, &root.join(name))?;
    tauri::async_runtime::spawn_blocking(move || stt::remove_model(&root, name)).await.map_err(|e| e.to_string())?
}

/// Refuses while speech input is listening with the model in `dir`; call it holding `stt_life`.
fn refuse_if_listening(state: &AppState, dir: &Path) -> Res<()> {
    if state.stt.lock().unwrap().as_ref().is_some_and(|l| l.uses(dir)) {
        return Err("Speech input is listening with this model; stop the microphone in the chat first".into());
    }
    Ok(())
}

/// Downloads (resumable) and unpacks the Vosk model for `lang` into `stt/<model>` of the app data dir.
#[tauri::command]
async fn stt_download(app: AppHandle, state: State<'_, AppState>, id: String, lang: String, on_progress: Channel<Progress>) -> Res<bool> {
    let name = stt::model_name(&lang)?;
    let root = stt_dir(&app)?;
    let zip = root.join(format!("{name}.zip"));
    let url = reqwest::Url::parse(&stt::model_url(name)).map_err(|e| e.to_string())?;
    {
        let op = state.op(&id);
        if download::download(&state.http, url, &zip, Some(stt::MAX_ZIP_BYTES), Some(stt::model_sha256(name)), &op.notify, |p| send(&on_progress, p)).await? {
            return Ok(true);
        }
    }
    send(&on_progress, Progress { message: "Unpacking".into(), completed: None, total: None });
    // Only the install replaces the live model folder; the download itself must not block speech input start/stop.
    let _life = state.stt_life.lock().await;
    let z = zip.clone();
    let r = match refuse_if_listening(&state, &root.join(name)) {
        Ok(()) => tauri::async_runtime::spawn_blocking(move || stt::install_model(&z, &root, name)).await.map_err(|e| e.to_string())?,
        Err(e) => Err(e),
    };
    let _ = std::fs::remove_file(&zip);
    r.map(|_| false)
}

#[derive(Serialize)]
struct InputDevice {
    name: String,
    default: bool,
}

/// Microphones for the device menu; the system default is marked.
#[tauri::command]
async fn stt_devices() -> Res<Vec<InputDevice>> {
    let list = tauri::async_runtime::spawn_blocking(stt::input_devices).await.map_err(|e| e.to_string())??;
    Ok(list.into_iter().map(|(name, default)| InputDevice { name, default }).collect())
}

/// Starts listening (stops a previous listener first). Errors: runtime or model missing, no microphone, access denied.
/// `device`: microphone name, None = system default. Returns a hint when that device was not found.
/// `continuous`: keep listening after each send.
#[tauri::command]
async fn stt_start(
    app: AppHandle,
    state: State<'_, AppState>,
    lang: String,
    idle_secs: u32,
    device: Option<String>,
    continuous: bool,
) -> Res<Option<String>> {
    let dir = stt_dir(&app)?.join(stt::model_name(&lang)?);
    if !stt::installed(&dir) {
        return Err("The speech input model for this language is not installed; download it on the Speech page".into());
    }
    let opts = stt::Options {
        model_dir: dir,
        idle: Duration::from_secs(u64::from(idle_secs.clamp(1, 60))),
        continuous,
        device,
        muted: state.stt_muted.clone(),
    };
    let a = app.clone();
    start_listener(&state.stt_life, &state.stt, stt::Listener::stop, move || stt::start(a, opts)).await
}

/// Stops the listener in `slot`, runs the blocking `start` and stores the new listener. `life` is held for the whole
/// call, so a stop arriving during a slow start waits and then stops the new listener instead of finding none.
async fn start_listener<L: Send + 'static, T: Send + 'static>(
    life: &tokio::sync::Mutex<()>,
    slot: &Mutex<Option<L>>,
    stop: fn(L),
    start: impl FnOnce() -> Res<(L, T)> + Send + 'static,
) -> Res<T> {
    let _life = life.lock().await;
    let old = slot.lock().unwrap().take();
    let (l, t) = tauri::async_runtime::spawn_blocking(move || {
        if let Some(o) = old {
            stop(o);
        }
        start()
    })
    .await
    .map_err(|e| e.to_string())??;
    // Never drop a listener without stopping it: it would keep listening invisibly.
    let prev = slot.lock().unwrap().replace(l);
    if let Some(p) = prev {
        tauri::async_runtime::spawn_blocking(move || stop(p)).await.map_err(|e| e.to_string())?;
    }
    Ok(t)
}

/// Stops and removes the listener in `slot`, if any (waits for a start in progress, see `start_listener`).
async fn stop_listener<L: Send + 'static>(life: &tokio::sync::Mutex<()>, slot: &Mutex<Option<L>>, stop: fn(L)) -> Res<()> {
    let _life = life.lock().await;
    let l = slot.lock().unwrap().take();
    if let Some(l) = l {
        tauri::async_runtime::spawn_blocking(move || stop(l)).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// While muted, speech input ignores the microphone (set while a reply is read aloud).
#[tauri::command]
fn stt_mute(state: State<'_, AppState>, muted: bool) {
    state.stt_muted.store(muted, Ordering::Relaxed);
}

#[tauri::command]
async fn stt_stop(state: State<'_, AppState>) -> Res<()> {
    stop_listener(&state.stt_life, &state.stt, stt::Listener::stop).await
}

// ---------- smart select (mask editor) ----------

fn sam_dir(app: &AppHandle) -> Res<PathBuf> {
    Ok(data_dir(app)?.join("sam"))
}

#[derive(Serialize)]
struct SamStatus {
    installed: bool,
    /// Bytes on disk in `sam\` (models, runtime, partial downloads).
    bytes: u64,
}

#[tauri::command(async)]
fn sam_status(app: AppHandle) -> Res<SamStatus> {
    let dir = sam_dir(&app)?;
    sam::clean_stale(&dir);
    Ok(SamStatus { installed: sam::installed(&dir), bytes: sam::disk_size(&dir) })
}

/// Deletes the smart select runtime and models (unloading them first); a re-download is needed to use it again.
#[tauri::command]
async fn sam_remove(app: AppHandle, state: State<'_, AppState>) -> Res<()> {
    let (dir, cell) = (sam_dir(&app)?, state.sam.clone());
    tauri::async_runtime::spawn_blocking(move || {
        drop(cell.lock().unwrap().take());
        sam::remove(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Downloads (resumable) the ONNX Runtime DLL and the MobileSAM encoder and decoder into `sam\` of the app data dir;
/// every file must match its pinned size and SHA-256. Files already in place are skipped.
#[tauri::command]
async fn sam_download(app: AppHandle, state: State<'_, AppState>, id: String, on_progress: Channel<Progress>) -> Res<bool> {
    let dir = sam_dir(&app)?;
    sam::clean_stale(&dir);
    let op = state.op(&id);
    for (a, label) in [(&sam::RUNTIME_WHEEL, "Runtime"), (&sam::ENCODER, "Image encoder"), (&sam::DECODER, "Mask decoder")] {
        if sam::fetch_pinned(&state.http, &op.notify, &dir, a, label, &on_progress).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Encodes the image for smart select (raw body: RGBA bytes; headers `x-key`, `x-width`, `x-height`, long side at most
/// 1024). Loads the model on first use; an image with the key encoded last is not encoded again. Returns the encoder ms.
#[tauri::command]
async fn sam_encode(app: AppHandle, state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> Res<f64> {
    let tauri::ipc::InvokeBody::Raw(rgba) = request.body() else {
        return Err("Smart select expects raw image bytes".into());
    };
    let hdr = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string).ok_or(format!("Missing header {k}"));
    let key = hdr("x-key")?;
    let num = |k: &str| hdr(k)?.parse::<usize>().map_err(|_| format!("Invalid header {k}"));
    let (w, h) = (num("x-width")?, num("x-height")?);
    let (rgba, dir, cell) = (rgba.clone(), sam_dir(&app)?, state.sam.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let mut g = cell.lock().unwrap();
        if g.is_none() {
            if !sam::installed(&dir) {
                return Err("The smart select model is not installed".into());
            }
            *g = Some(sam::Sam::load(&dir)?);
        }
        g.as_mut().map_or(Err("Smart select is not loaded".into()), |s| s.encode(&key, &rgba, w, h))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mask for a prompt on the last encoded image: raw bytes, `width * height`, 1 = inside. Points are in the pixels of
/// the encoded image; labels 1 figure, 0 background, 2/3 box corners, -1 padding.
#[tauri::command]
async fn sam_decode(state: State<'_, AppState>, points: Vec<[f32; 2]>, labels: Vec<f32>, width: usize, height: usize) -> Res<Response> {
    let cell = state.sam.clone();
    let mask = tauri::async_runtime::spawn_blocking(move || {
        cell.lock().unwrap().as_mut().ok_or("Smart select is not loaded".to_string())?.decode(&points, &labels, width, height)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(mask))
}

/// Frees the model memory (the mask editor closed).
#[tauri::command]
async fn sam_release(state: State<'_, AppState>) -> Res<()> {
    let s = state.sam.lock().unwrap().take();
    tauri::async_runtime::spawn_blocking(move || drop(s)).await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .user_agent(concat!("Talkerbox/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("HTTP client");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(avatar::main_window_event)
        .setup(|app| {
            updater::clean_installed(app.handle());
            Ok(())
        })
        .manage(AppState {
            http,
            ollama: Mutex::new(None),
            ollama_log: Arc::default(),
            tts: Mutex::default(),
            tts_life: tokio::sync::Mutex::new(()),
            cancels: Mutex::default(),
            model_caps: Mutex::default(),
            job: KillJob::new(),
            stt: Mutex::new(None),
            stt_life: tokio::sync::Mutex::new(()),
            stt_muted: Arc::default(),
            sam: Arc::default(),
        })
        .invoke_handler(tauri::generate_handler![
            faceanim::face_anim_list,
            faceanim::face_anim_add,
            faceanim::face_anim_remove,
            get_settings,
            save_settings,
            ollama_status,
            set_ollama_path,
            blend::blender_status,
            blend::set_blender_path,
            ollama_start,
            ollama_stop,
            ollama_log,
            ollama_log_clear,
            ollama_log_watch,
            list_models,
            model_capabilities,
            delete_model,
            chat,
            load_model,
            cancel,
            pull_model,
            import_gguf_url,
            tts_status,
            set_tts_model_dir,
            delete_tts_files,
            download_tts_file,
            set_tts_engine,
            set_tinyvoca_dir,
            delete_tinyvoca_files,
            download_tinyvoca,
            list_custom_voices,
            download_voice,
            delete_custom_voice,
            tts_link_info,
            list_packs,
            create_pack,
            add_pack_voice,
            delete_pack,
            list_featured,
            install_featured,
            tts_start,
            tts_stop,
            tts_voices,
            tts_synthesize,
            stt_status,
            stt_download,
            stt_devices,
            stt_start,
            stt_mute,
            stt_stop,
            stt_remove_model,
            sam_status,
            sam_download,
            sam_remove,
            sam_encode,
            sam_decode,
            sam_release,
            inpaint::inpaint_status,
            inpaint::inpaint_download,
            inpaint::inpaint_remove,
            inpaint::inpaint_run,
            face::face_status,
            face::face_download,
            face::face_remove,
            face::face_detect,
            emotion::emotion_status,
            emotion::emotion_download_encoder,
            emotion::emotion_remove_encoder,
            emotion::emotion_classify,
            avatar::puppet_open,
            avatar::puppet_retransparent,
            avatar::puppet_close,
            avatar::puppet_dock,
            avatar::puppet_set_on_top,
            avatar::puppet_on_top,
            avatar::puppet_set_opacity,
            avatar::puppet_set_voice,
            avatar::puppet_ready,
            background::avatar_background_import,
            background::avatar_background_remove,
            background::avatar_background,
            rig::avatar_list,
            rig::avatar_import_image,
            rig::avatar_import_model,
            rig::avatar_fbx_source,
            rig::avatar_fbx_finish,
            rig::avatar_model_info,
            rig::avatar_load,
            rig::avatar_save,
            rig::avatar_rename,
            rig::avatar_delete,
            rig::avatar_image,
            rig::avatar_fill,
            rig::avatar_model,
            rig::avatar_save_fill,
            rig::avatar_set_thumbnail,
            rig::avatar_export,
            rig::avatar_import_package,
            links::open_link,
            links::open_notices,
            updater::check_update,
            updater::install_update,
            ttsupdate::update_tts_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Talkerbox");
    app.run(|app, event| {
        // Only processes we spawned are tracked, so an externally started Ollama keeps running.
        // The job object covers crashes and forced termination; this handles the normal close path.
        // Closing the main window also closes the avatar window, so the app exits.
        let main_gone = matches!(&event, RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } if label == "main");
        if main_gone || matches!(event, RunEvent::Exit) {
            app.state::<AppState>().kill_children();
        }
        if main_gone {
            if let Some(w) = app.get_webview_window(avatar::LABEL) {
                let _ = w.destroy();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;
    use std::pin::{pin, Pin};

    struct Fake(Arc<AtomicBool>);

    fn stop_fake(f: Fake) {
        f.0.store(true, Ordering::SeqCst);
    }

    type FakeStart = Box<dyn FnOnce() -> Res<(Fake, ())> + Send>;

    /// A start (like loading Vosk) that reports when it runs, then blocks until released.
    fn gated_start(stopped: &Arc<AtomicBool>) -> (FakeStart, tokio::sync::oneshot::Receiver<()>, std::sync::mpsc::Sender<()>) {
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let s = stopped.clone();
        let start: FakeStart = Box::new(move || {
            let _ = started_tx.send(());
            let _ = release_rx.recv();
            Ok((Fake(s), ()))
        });
        (start, started_rx, release_tx)
    }

    /// Polls `f` once: Some(output) if it finished, None if it is waiting (e.g. for the lock).
    async fn poll_once<F: Future>(f: Pin<&mut F>) -> Option<F::Output> {
        tokio::select! {
            biased;
            r = f => Some(r),
            () = std::future::ready(()) => None,
        }
    }

    #[test]
    fn stt_stop_during_slow_start_stops_the_new_listener() {
        let (life, slot) = (tokio::sync::Mutex::new(()), Mutex::new(None));
        let stopped = Arc::new(AtomicBool::new(false));
        let (start, started, release) = gated_start(&stopped);
        tauri::async_runtime::block_on(async {
            // The stop is issued only once the start is running, and the start finishes only after that.
            let stopping = async {
                started.await.unwrap();
                let mut stop = pin!(stop_listener(&life, &slot, stop_fake));
                let done = poll_once(stop.as_mut()).await;
                release.send(()).unwrap();
                match done {
                    Some(r) => r,
                    None => stop.await,
                }
            };
            let (a, b) = tokio::join!(start_listener(&life, &slot, stop_fake, start), stopping);
            a.unwrap();
            b.unwrap();
        });
        assert!(slot.lock().unwrap().is_none(), "a listener survived stt_stop");
        assert!(stopped.load(Ordering::SeqCst), "the new listener was never stopped");
    }

    #[test]
    fn overlapping_stt_starts_stop_the_first_listener() {
        let (life, slot) = (tokio::sync::Mutex::new(()), Mutex::new(None));
        let (first, second) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let (start, started, release) = gated_start(&first);
        let s2 = second.clone();
        tauri::async_runtime::block_on(async {
            // The second start is issued only once the first is running.
            let overlapping = async {
                started.await.unwrap();
                let mut start2 = pin!(start_listener(&life, &slot, stop_fake, move || Ok((Fake(s2), ()))));
                let done = poll_once(start2.as_mut()).await;
                release.send(()).unwrap();
                match done {
                    Some(r) => r,
                    None => start2.await,
                }
            };
            let (a, b) = tokio::join!(start_listener(&life, &slot, stop_fake, start), overlapping);
            a.unwrap();
            b.unwrap();
        });
        // Exactly one listener is stopped and the slot holds the other: none is orphaned.
        let (f, s) = (first.load(Ordering::SeqCst), second.load(Ordering::SeqCst));
        assert!(f != s, "first stopped: {f}, second stopped: {s}");
        assert!(slot.lock().unwrap().as_ref().is_some_and(|l| !l.0.load(Ordering::SeqCst)));
        // With the lock the second start runs after the first stored its listener, so it is the first that stops.
        assert!(f, "the second start did not wait for the first");
    }
}
