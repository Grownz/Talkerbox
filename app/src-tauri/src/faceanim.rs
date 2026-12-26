//! Face animations the user adds to the built-in ones (src/lib/faceClips.ts): JSON files of the capture tool, kept as
//! they are in `<data dir>/animations`.

use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 200;
const EMOTIONS: [&str; 6] = ["joy", "sadness", "anger", "surprise", "thinking", "idle"];

#[derive(serde::Serialize)]
pub struct FaceAnim {
    name: String,
    data: String,
}

/// The text of `path` if it is one animation or `{"clips": [animation, ...]}`; the frames are checked by the player.
fn read(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut text = String::new();
    std::io::Read::read_to_string(&mut std::io::Read::take(file, MAX_BYTES + 1), &mut text).map_err(|e| e.to_string())?;
    if text.len() as u64 > MAX_BYTES {
        return Err("The file is larger than 8 MB.".into());
    }
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("Not a JSON file: {e}"))?;
    let one = [json.clone()];
    let clips = json.get("clips").and_then(|c| c.as_array()).map(Vec::as_slice).unwrap_or(&one);
    let animation = |c: &serde_json::Value| {
        c["emotion"].as_str().is_some_and(|e| EMOTIONS.contains(&e)) && c["channels"].is_array() && c["frames"].as_array().is_some_and(|f| !f.is_empty())
    };
    if clips.is_empty() || !clips.iter().all(animation) {
        return Err("Not a face animation: it needs an emotion (joy, sadness, anger, surprise, thinking or idle), channels and frames.".into());
    }
    Ok(text)
}

/// Where the file `name` is kept; only a plain `.json` file name.
fn file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let plain = Path::new(name).file_name().is_some_and(|f| f == name) && name.to_ascii_lowercase().ends_with(".json");
    plain.then(|| dir.join(name)).ok_or_else(|| "Not an animation file name.".into())
}

fn list(dir: &Path) -> Vec<FaceAnim> {
    let mut out: Vec<FaceAnim> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let data = read(&file(dir, &name).ok()?).ok()?;
            Some(FaceAnim { name, data })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Copies the animation at `source` in; a file of the same name is replaced.
fn add(dir: &Path, source: &Path) -> Result<(), String> {
    let name = source.file_name().and_then(|f| f.to_str()).ok_or("Not an animation file name.")?;
    let target = file(dir, name)?;
    let text = read(source)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if !target.exists() && list(dir).len() >= MAX_FILES {
        return Err(format!("There are {MAX_FILES} animation files already; remove some first."));
    }
    std::fs::write(target, text).map_err(|e| e.to_string())
}

fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("animations"))
}

#[tauri::command]
pub async fn face_anim_list(app: tauri::AppHandle) -> Result<Vec<FaceAnim>, String> {
    let dir = dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || list(&dir)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn face_anim_add(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || add(&dir, Path::new(&path))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn face_anim_remove(app: tauri::AppHandle, name: String) -> Result<(), String> {
    std::fs::remove_file(file(&dir(&app)?, &name)?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_only_animations_and_only_plain_names() {
        let tmp = std::env::temp_dir().join(format!("tb-faceanim-{}", std::process::id()));
        let dir = tmp.join("animations");
        std::fs::create_dir_all(&tmp).unwrap();
        let write = |name: &str, text: &str| {
            let p = tmp.join(name);
            std::fs::write(&p, text).unwrap();
            p
        };
        let one = r#"{"emotion":"idle","channels":["a"],"frames":[[0]]}"#;
        add(&dir, &write("one.json", one)).unwrap();
        add(&dir, &write("pack.json", &format!(r#"{{"clips":[{one}]}}"#))).unwrap();
        for bad in [r#"{"emotion":"fear","channels":[],"frames":[[0]]}"#, r#"{"clips":[]}"#, "[", r#"{"frames":[]}"#] {
            assert!(add(&dir, &write("bad.json", bad)).is_err(), "{bad}");
        }
        assert!(add(&dir, &write("one.txt", one)).is_err());
        assert_eq!(list(&dir).iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["one.json", "pack.json"]);
        for bad in ["..", "../one.json", "a/b.json", "one"] {
            assert!(file(&dir, bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
