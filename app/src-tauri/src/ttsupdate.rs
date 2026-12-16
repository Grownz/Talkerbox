//! Keeps the downloaded speech model files in step with this version of Talkerbox. Every default download is pinned to a
//! SHA-256 (`tts::pinned_sha256`, `tinyvoca::FILES`). When a Talkerbox update pins a different file (a newer model
//! export, a fixed data file), the installed copy no longer matches and is downloaded again from its pinned address.
//! Nothing newer is adopted from upstream on its own: an unpinned file could not be verified. Files in a folder the
//! user chose, and files that are not installed, are never touched.

use crate::{download, send, tinyvoca, tts, AppState, Progress, Res};
use std::path::PathBuf;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

struct Item {
    url: String,
    dest: PathBuf,
    sha256: &'static str,
    size: Option<u64>,
}

/// Installed default files of both engines with their pinned checksums (only the default folders).
fn installed_items(app: &AppHandle) -> Res<Vec<Item>> {
    let mut items = Vec::new();
    let (kokoro_dir, custom) = crate::tts_dir(app)?;
    if !custom {
        for url in [tts::KOKORO_MODEL_URL, tts::KOKORO_VOICES_URL] {
            let sha256 = tts::pinned_sha256(url).ok_or("Kokoro file is not pinned")?;
            let (_, name) = download::safe_file_name(url)?;
            items.push(Item { url: url.into(), dest: kokoro_dir.join(name), sha256, size: None });
        }
    }
    let (tv_dir, custom) = crate::tinyvoca_dir(app)?;
    if !custom && tinyvoca::ready(&tv_dir) {
        items.extend(tinyvoca::FILES.iter().map(|f| Item { url: f.url.into(), dest: tv_dir.join(f.name), sha256: f.sha256, size: Some(f.size) }));
    }
    Ok(items)
}

/// The items whose file exists and does not have the pinned checksum. A file that cannot be read is left alone.
fn outdated(items: Vec<Item>) -> Vec<Item> {
    items.into_iter().filter(|i| i.dest.is_file() && crate::sam::sha256_file(&i.dest).is_ok_and(|h| h != i.sha256)).collect()
}

/// Downloads every installed model file that no longer matches its pinned checksum (nothing to do = no network and no
/// progress). Ok(true) if cancelled. Skipped while the speech engine runs, because it holds the files open.
#[tauri::command]
pub async fn update_tts_files(app: AppHandle, state: State<'_, AppState>, id: String, on_progress: Channel<Progress>) -> Res<bool> {
    // Held until the end so the engine cannot start on a half-replaced file.
    let _life = state.tts_life.lock().await;
    if state.tts.lock().unwrap().port.is_some() {
        return Ok(false);
    }
    let items = installed_items(&app)?;
    let todo = tauri::async_runtime::spawn_blocking(move || outdated(items)).await.map_err(|e| e.to_string())?;
    let op = state.op(&id);
    for (n, i) in todo.iter().enumerate() {
        let (url, name) = download::safe_file_name(&i.url)?;
        let label = format!("Updating {name} ({}/{})", n + 1, todo.len());
        let on = |p: Progress| send(&on_progress, Progress { message: format!("{label}: {}", p.message), ..p });
        if download::download(&state.http, url, &i.dest, i.size, Some(i.sha256), &op.notify, on).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest;

    fn sha(b: &[u8]) -> &'static str {
        Box::leak(format!("{:x}", sha2::Sha256::digest(b)).into_boxed_str())
    }

    fn item(dir: &std::path::Path, name: &str, want: &'static str) -> Item {
        Item { url: format!("https://x/{name}"), dest: dir.join(name), sha256: want, size: None }
    }

    #[test]
    fn only_installed_files_with_another_checksum_are_outdated() {
        let d = std::env::temp_dir().join(format!("talkerbox-ttsupdate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("same.bin"), b"new").unwrap();
        std::fs::write(d.join("old.bin"), b"old").unwrap();
        std::fs::create_dir(d.join("folder.bin")).unwrap();
        let items = vec![
            item(&d, "same.bin", sha(b"new")),
            item(&d, "old.bin", sha(b"new")),
            item(&d, "missing.bin", sha(b"new")), // not installed: left to the download button
            item(&d, "folder.bin", sha(b"new")),
        ];
        let names: Vec<String> = outdated(items).iter().map(|i| i.dest.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["old.bin"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn pinned_defaults_are_downloadable_names() {
        for url in [tts::KOKORO_MODEL_URL, tts::KOKORO_VOICES_URL] {
            assert!(tts::pinned_sha256(url).is_some());
            assert!(download::safe_file_name(url).is_ok());
        }
    }
}
