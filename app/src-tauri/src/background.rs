//! The avatar's background image: one PNG, JPEG or WebP for all characters, copied to `background\` in the app data dir.
//! `Settings::avatar_bg_image` names the file; where it lies is stored per character (`rig::Background`).

use std::path::{Path, PathBuf};
use tauri::ipc::Response;
use tauri::AppHandle;

/// One import or removal at a time, so a clean-up never takes the file another import has just written.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `background-<epoch ms>.<ext>`, as made by `store`: no separators, so no traversal.
pub fn valid_file(name: &str) -> bool {
    let stem = [".png", ".jpg", ".webp"].iter().find_map(|e| name.strip_suffix(e));
    stem.and_then(|s| s.strip_prefix("background-")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Copies the image `src` (same checks as a character image) under a new name, so every view notices the change.
fn store(dir: &Path, src: &Path) -> Result<String, String> {
    let (bytes, ext, _, _) = crate::rig::read_image(src)?;
    let name = (crate::rig::now_ms()..).map(|t| format!("background-{t}.{ext}")).find(|n| !dir.join(n).exists()).expect("unbounded range");
    crate::config::write_atomic(&dir.join(&name), &bytes)?;
    Ok(name)
}

/// Deletes every stored image but `keep`.
fn clean(dir: &Path, keep: Option<&str>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_name().to_str().is_some_and(|n| valid_file(n) && Some(n) != keep) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

fn read(dir: &Path, name: Option<&str>) -> Result<Vec<u8>, String> {
    let name = name.filter(|n| valid_file(n)).ok_or("There is no background image")?;
    std::fs::read(dir.join(name)).map_err(|e| format!("Cannot read the background image: {e}"))
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("background"))
}

/// Stores `src` (None: no image) as the background image; the old file goes once the settings name the new one.
fn replace(app: &AppHandle, src: Option<&Path>) -> Result<Option<String>, String> {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let dir = dir(app)?;
    let name = src.map(|s| store(&dir, s)).transpose()?;
    crate::config::update(app, |s| s.avatar_bg_image = name.clone())?;
    clean(&dir, name.as_deref());
    Ok(name)
}

/// `path` is the file the user picked in the open dialog; only its bytes are used. Returns the new `avatarBgImage`.
#[tauri::command]
pub async fn avatar_background_import(app: AppHandle, path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || replace(&app, Some(Path::new(&path)))).await.map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn avatar_background_remove(app: AppHandle) -> Result<(), String> {
    replace(&app, None).map(|_| ())
}

/// Raw bytes of the background image (shown as a blob URL in the main and the avatar window).
#[tauri::command]
pub async fn avatar_background(app: AppHandle) -> Result<Response, String> {
    let read = move || read(&dir(&app)?, crate::config::load(&app).avatar_bg_image.as_deref());
    tauri::async_runtime::spawn_blocking(read).await.map_err(|e| e.to_string())?.map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_reads_and_replaces() {
        let root = std::env::temp_dir().join(format!("talkerbox-background-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (dir, src) = (root.join("background"), root.join("..odd name.jpeg"));
        // The content decides, not the extension.
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x08\0\0\0\x04\x08\x06\0\0\0";
        std::fs::write(&src, png).unwrap();
        let a = store(&dir, &src).unwrap();
        assert!(valid_file(&a) && a.ends_with(".png"), "{a}");
        assert_eq!(read(&dir, Some(&a)).unwrap(), png);
        let b = store(&dir, &src).unwrap();
        assert_ne!(a, b);
        std::fs::write(dir.join("other.txt"), b"x").unwrap();
        clean(&dir, Some(&b));
        assert!(!dir.join(&a).exists() && dir.join(&b).exists() && dir.join("other.txt").exists());
        clean(&dir, None);
        assert!(read(&dir, Some(&b)).is_err());
        assert!(read(&dir, None).is_err());
        // Not an image, too many pixels, too large.
        std::fs::write(&src, b"<svg/>").unwrap();
        assert!(store(&dir, &src).is_err());
        std::fs::write(&src, b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\x20\x01\0\0\0\x04\x08\x06\0\0\0").unwrap();
        assert!(store(&dir, &src).unwrap_err().contains("8192"));
        std::fs::File::create(&src).unwrap().set_len(crate::rig::MAX_IMAGE_BYTES + 1).unwrap();
        assert!(store(&dir, &src).unwrap_err().contains("larger"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn only_own_file_names_are_read() {
        for bad in ["", "background-.png", "background-1.svg", "../background-1.png", "background-1/../../x.png", r"C:\x.png", "background-1.png.exe"] {
            assert!(!valid_file(bad), "{bad}");
        }
        assert!(valid_file("background-1.webp"));
    }
}
