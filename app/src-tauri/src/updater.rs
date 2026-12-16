//! Self-update from this repository's GitHub releases. The app asks the GitHub API for the latest release, compares
//! its version with its own, and on request downloads the installer and starts it (passive, then it restarts the app).
//!
//! Trust: the installer is not code-signed and the release has no signature file. The only integrity check is the
//! SHA-256 that GitHub itself reports for the asset (`digest`), so it catches a corrupt or swapped download but not a
//! compromised GitHub account. The webview never supplies a URL or path: both come from the release this module
//! fetched, and the download URL must be this repository's own release download path for this exact installer name.

use crate::{data_dir, net_err, send, AppState, Progress, Res};
use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

const API_URL: &str = "https://api.github.com/repos/Grownz/Talkerbox/releases/latest";
const DOWNLOAD_PREFIX: &str = "https://github.com/Grownz/Talkerbox/releases/download/";
/// Safety cap for the installer (the real one is about 50 MB).
const MAX_INSTALLER: u64 = 500 * 1024 * 1024;
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    /// `sha256:<hex>`; GitHub computes it for every uploaded asset.
    digest: Option<String>,
}

/// What the UI shows about a newer release.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    /// The release page (opened in the browser for the release notes).
    pub page_url: String,
    pub size: u64,
}

/// A newer release with a verified installer reference.
#[derive(Debug, PartialEq)]
struct Found {
    info: UpdateInfo,
    url: String,
    name: String,
    sha256: String,
}

/// `1.2.3` or `v1.2.3`; anything else (pre-release or build suffixes, missing parts) is not a release version.
fn parse_version(s: &str) -> Option<[u64; 3]> {
    let mut it = s.strip_prefix('v').unwrap_or(s).split('.').map(|p| if p.bytes().all(|b| b.is_ascii_digit()) { p.parse().ok() } else { None });
    let v = [it.next()??, it.next()??, it.next()??];
    it.next().is_none().then_some(v)
}

/// The newer release's installer, `None` when the release is not newer (or a draft or pre-release).
fn pick(r: Release, current: &str) -> Res<Option<Found>> {
    let (Some(new), Some(cur)) = (parse_version(&r.tag_name), parse_version(current)) else {
        return Err(format!("Unexpected version numbers: release {}, app {current}", r.tag_name));
    };
    if r.draft || r.prerelease || new <= cur {
        return Ok(None);
    }
    let version = r.tag_name.trim_start_matches('v').to_string();
    let name = format!("Talkerbox_{version}_x64-setup.exe");
    let a = r.assets.into_iter().find(|a| a.name == name).ok_or_else(|| format!("Release {version} has no installer ({name})"))?;
    let url = format!("{DOWNLOAD_PREFIX}{}/{name}", r.tag_name);
    if a.browser_download_url != url {
        return Err(format!("Unexpected download address for {name}"));
    }
    let sha256 = a
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
        .ok_or("GitHub reports no checksum for the installer, so it cannot be verified")?;
    if a.size == 0 || a.size > MAX_INSTALLER {
        return Err(format!("Unexpected installer size ({} bytes)", a.size));
    }
    let page_url = r.html_url;
    if !page_url.starts_with("https://github.com/Grownz/Talkerbox/") {
        return Err("Unexpected release page address".into());
    }
    Ok(Some(Found { info: UpdateInfo { version, page_url, size: a.size }, url, name, sha256 }))
}

async fn latest(state: &AppState) -> Res<Option<Found>> {
    let resp = state
        .http
        .get(API_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(net_err)?;
    if !resp.status().is_success() {
        return Err(format!("GitHub answered HTTP {}", resp.status()));
    }
    pick(resp.json::<Release>().await.map_err(net_err)?, env!("CARGO_PKG_VERSION"))
}

/// The newer release, or None when this version is the latest.
#[tauri::command]
pub async fn check_update(state: State<'_, AppState>) -> Res<Option<UpdateInfo>> {
    Ok(latest(&state).await?.map(|f| f.info))
}

/// An installer file (or its partial download) from `updates` whose version is not newer than `current`: the update it
/// carried is installed, so the file is no longer needed. Other names and newer versions are left alone.
fn is_installed_update(file_name: &str, current: &str) -> bool {
    let version = file_name.strip_prefix("Talkerbox_").and_then(|r| r.split_once("_x64-setup.exe")).map(|(v, _)| v);
    matches!((version.and_then(parse_version), parse_version(current)), (Some(v), Some(c)) if v <= c)
}

/// At startup: removes the downloaded installers of versions that are installed by now (about 50 MB each).
pub fn clean_installed(app: &AppHandle) {
    let Ok(dir) = data_dir(app).map(|d| d.join("updates")) else { return };
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        if is_installed_update(&e.file_name().to_string_lossy(), env!("CARGO_PKG_VERSION")) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Deletes installers (and partial downloads) of other versions from `dir`.
fn clean_updates(dir: &Path, keep: &str) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if !e.file_name().to_string_lossy().starts_with(keep) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Downloads the newest installer (SHA-256 checked), starts it and quits, so it can replace the app and restart it.
/// Ok(true) if cancelled; the partial download is kept for the next try.
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>, id: String, on_progress: Channel<Progress>) -> Res<bool> {
    let f = latest(&state).await?.ok_or("Talkerbox is up to date")?;
    let dir = data_dir(&app)?.join("updates");
    let dest = dir.join(&f.name);
    let op = state.op(&id);
    let (url, _) = crate::download::safe_file_name(&f.url)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    clean_updates(&dir, &f.name);
    if crate::download::download(&state.http, url, &dest, Some(f.info.size), Some(&f.sha256), &op.notify, |p| send(&on_progress, p)).await? {
        return Ok(true);
    }
    // /P progress window only, /R restart the app afterwards, /UPDATE keep the user's data (Tauri's NSIS template).
    // Detached, so the installer outlives this process.
    Command::new(&dest)
        .args(["/P", "/R", "/UPDATE"])
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map_err(|e| format!("Could not start the installer {}: {e}", dest.display()))?;
    app.exit(0);
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "d738b638cda193ec4c6c687a9e247b3abe9ddfc067d1a1cf7d047e2d43dd61a4";

    fn release(tag: &str) -> Release {
        let name = format!("Talkerbox_{}_x64-setup.exe", tag.trim_start_matches('v'));
        Release {
            tag_name: tag.into(),
            html_url: format!("https://github.com/Grownz/Talkerbox/releases/tag/{tag}"),
            draft: false,
            prerelease: false,
            assets: vec![
                ReleaseAsset { name: "notes.txt".into(), browser_download_url: "https://x/notes.txt".into(), size: 5, digest: None },
                ReleaseAsset { browser_download_url: format!("{DOWNLOAD_PREFIX}{tag}/{name}"), name, size: 50_000_000, digest: Some(format!("sha256:{SHA}")) },
            ],
        }
    }

    #[test]
    fn versions() {
        assert_eq!(parse_version("v0.7.1"), Some([0, 7, 1]));
        assert_eq!(parse_version("12.0.30"), Some([12, 0, 30]));
        for bad in ["", "v1", "1.2", "1.2.3.4", "1.2.3-rc1", "v1.2.x", "1..3", "+1.2.3"] {
            assert_eq!(parse_version(bad), None, "{bad}");
        }
        assert!(parse_version("0.10.0") > parse_version("0.9.9"), "numeric, not textual, order");
    }

    #[test]
    fn newer_release_is_found() {
        let f = pick(release("v0.7.2"), "0.7.1").unwrap().unwrap();
        assert_eq!(f.info, UpdateInfo { version: "0.7.2".into(), page_url: "https://github.com/Grownz/Talkerbox/releases/tag/v0.7.2".into(), size: 50_000_000 });
        assert_eq!((f.name.as_str(), f.sha256.as_str()), ("Talkerbox_0.7.2_x64-setup.exe", SHA));
        assert_eq!(f.url, "https://github.com/Grownz/Talkerbox/releases/download/v0.7.2/Talkerbox_0.7.2_x64-setup.exe");
        assert!(pick(release("v0.10.0"), "0.9.9").unwrap().is_some());
    }

    #[test]
    fn same_older_draft_and_prerelease_are_not_updates() {
        assert_eq!(pick(release("v0.7.1"), "0.7.1").unwrap(), None);
        assert_eq!(pick(release("v0.7.0"), "0.7.1").unwrap(), None);
        let mut r = release("v0.8.0");
        r.prerelease = true;
        assert_eq!(pick(r, "0.7.1").unwrap(), None);
        let mut r = release("v0.8.0");
        r.draft = true;
        assert_eq!(pick(r, "0.7.1").unwrap(), None);
    }

    #[test]
    fn an_unverifiable_installer_is_refused() {
        let broken = |f: fn(&mut ReleaseAsset)| {
            let mut r = release("v0.8.0");
            f(&mut r.assets[1]);
            pick(r, "0.7.1")
        };
        assert!(broken(|a| a.digest = None).is_err());
        assert!(broken(|a| a.digest = Some("sha1:abc".into())).is_err());
        assert!(broken(|a| a.digest = Some("sha256:zz".into())).is_err());
        assert!(broken(|a| a.browser_download_url = "https://evil.example/Talkerbox_0.8.0_x64-setup.exe".into()).is_err());
        assert!(broken(|a| a.browser_download_url = format!("{DOWNLOAD_PREFIX}other/Talkerbox_0.8.0_x64-setup.exe")).is_err());
        assert!(broken(|a| a.size = 0).is_err());
        assert!(broken(|a| a.size = MAX_INSTALLER + 1).is_err());
        let mut r = release("v0.8.0");
        r.assets.remove(1);
        assert!(pick(r, "0.7.1").is_err(), "no installer asset");
        let mut r = release("v0.8.0");
        r.html_url = "https://evil.example/".into();
        assert!(pick(r, "0.7.1").is_err());
        assert!(pick(release("nightly"), "0.7.1").is_err());
    }

    #[test]
    fn uppercase_digest_is_normalised() {
        let mut r = release("v0.8.0");
        r.assets[1].digest = Some(format!("sha256:{}", SHA.to_uppercase()));
        assert_eq!(pick(r, "0.7.1").unwrap().unwrap().sha256, SHA);
    }

    #[test]
    fn installed_updates_are_recognised() {
        let old = |n: &str| is_installed_update(n, "0.8.1");
        assert!(old("Talkerbox_0.8.1_x64-setup.exe") && old("Talkerbox_0.8.0_x64-setup.exe"));
        assert!(old("Talkerbox_0.8.1_x64-setup.exe.0123456789abcdef.part"), "its partial download too");
        assert!(!old("Talkerbox_0.8.2_x64-setup.exe") && !old("Talkerbox_0.9.0_x64-setup.exe.aa.part"), "newer stays (resume)");
        assert!(!old("Talkerbox_0.10.0_x64-setup.exe"), "numeric, not textual, order");
        for other in ["notes.txt", "Talkerbox_x_x64-setup.exe", "Talkerbox_0.8.0.exe", "talkerbox_0.8.0_x64-setup.exe"] {
            assert!(!old(other), "{other}");
        }
    }

    #[test]
    fn old_installers_are_cleaned() {
        let d = std::env::temp_dir().join(format!("talkerbox-updates-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for n in ["Talkerbox_0.7.0_x64-setup.exe", "Talkerbox_0.8.0_x64-setup.exe", "Talkerbox_0.8.0_x64-setup.exe.0123456789abcdef.part", "Talkerbox_0.7.9_x64-setup.exe.aa.part"] {
            std::fs::write(d.join(n), b"x").unwrap();
        }
        clean_updates(&d, "Talkerbox_0.8.0_x64-setup.exe");
        let mut left: Vec<String> = std::fs::read_dir(&d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["Talkerbox_0.8.0_x64-setup.exe", "Talkerbox_0.8.0_x64-setup.exe.0123456789abcdef.part"]);
        let _ = std::fs::remove_dir_all(&d);
    }
}
