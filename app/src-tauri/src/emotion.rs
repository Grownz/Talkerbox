//! Optional mood detectors for the avatar's facial expression (the setting `avatar_emotion`; the word list in
//! `src/lib/emotion.ts` is the default and the fallback whenever these cannot answer in time):
//! - Gemma 4 (`gemma4:e4b`, Apache-2.0) through the running Ollama, one sentence per `/api/chat` call (the window sends
//!   them one at a time; kept loaded only briefly so the chat model need not be reloaded after a reply);
//! - multilingual-basic-emotions-base (Apache-2.0), an int8 ONNX encoder run by the speech sidecar (`POST /emotion`).
//!   Its three files are downloaded on demand into `emotion\<model>\`, pinned to one commit, size and SHA-256.

use crate::config::EmotionDetector;
use crate::sam::{self, Asset};
use crate::{net_err, ollama, AppState, Progress, Res};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

pub const GEMMA: &str = "gemma4:e4b";

macro_rules! pinned {
    ($file:literal, $path:literal, $sha:literal, $size:literal) => {
        Asset {
            url: concat!("https://huggingface.co/Horizon-Labs/multilingual-basic-emotions-base/resolve/5d4d61a2179c6190140a01cbefd7fde1492345cb/", $path),
            file: $file,
            size: $size,
            sha256: $sha,
        }
    };
}

/// The files the sidecar loads (`emotion.FILES` there), all in one folder.
pub const ENCODER: [Asset; 3] = [
    pinned!("config.json", "config.json", "5ea50805734a9ce87c72f2a509a509def089f1cffa63a9e89fc9d798838dfdef", 2_208),
    pinned!("tokenizer.json", "tokenizer.json", "4379fe7f4a7af10b1ac15ffc8ae90f446f92082393699e9dd54b8c3b5ec0abad", 34_363_286),
    pinned!("model_quantized.onnx", "onnx/model_quantized.onnx", "1a5d85f0addca99bca2d187b3e88216e52227a62e74763199675c450e2321d17", 641_141_294),
];

pub fn encoder_dir(app: &AppHandle) -> Res<PathBuf> {
    Ok(crate::data_dir(app)?.join("emotion").join("multilingual-basic-emotions-base"))
}

fn encoder_installed(dir: &std::path::Path) -> bool {
    ENCODER.iter().all(|a| std::fs::metadata(dir.join(a.file)).is_ok_and(|m| m.len() == a.size))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Emotion {
    pub kind: &'static str,
    pub strength: f32,
}

const NEUTRAL: Emotion = Emotion { kind: "neutral", strength: 0.0 };
/// Detectors are never fully sure; the face keeps some room below its strongest look.
const MAX_STRENGTH: f32 = 0.9;
/// Below this probability the encoder's best guess is not trusted.
const MIN_PROB: f32 = 0.35;

// The prompt that labelled 79 of 80 test sentences right (German and English, one sentence per call).
const GEMMA_SYSTEM: &str = "You label the emotion the speaker shows in each sentence, so a talking avatar can make a matching face. Sentences are German or English.
Codes: n=neutral (facts, instructions, polite or routine talk), j=joy, s=sadness (also regret, sympathy, disappointment), a=anger (also frustration, annoyance, sarcastic complaints), u=surprise (astonishment, disbelief), t=thinking (pondering, hesitation, uncertainty).
Judge the meaning, not single words: watch for sarcasm, irony and negation. Strength 0-9 says how strongly it shows.
Answer with exactly one line per sentence in the form <number>:<code><strength> and nothing else.
Example input:
1. Der Drucker steht im zweiten Stock.
2. I can't believe you remembered my favourite cake, thank you so much!
3. Ugh, the bus is late again, typical.
4. Hm, ich bin mir nicht sicher, ob das klappt.
Example output:
1:n0
2:j8
3:a5
4:t4";

/// Longest sentence sent to a detector (a spoken sentence is far shorter; the rest is cut).
const MAX_CHARS: usize = 600;

/// Gemma's answer for sentence 1 (`1:j8`, also `**1**: j`, a bare `j8`); None if it is not in that form.
pub fn parse_gemma(content: &str) -> Option<Emotion> {
    let line = content.trim().lines().next()?.trim().replace('*', "");
    let rest = match line.split_once([':', '.', ')', '-']) {
        Some((n, r)) if n.trim() == "1" => r,
        Some((n, _)) if n.trim().chars().all(|c| c.is_ascii_digit()) && !n.trim().is_empty() => return None,
        _ => &line,
    };
    let mut chars = rest.trim_start().chars();
    let code = chars.next()?.to_ascii_lowercase();
    let next = chars.next();
    if next.is_some_and(char::is_alphabetic) {
        return None; // a word such as "sure", not a code
    }
    let kind = match code {
        'n' => return Some(NEUTRAL),
        'j' => "joy",
        's' => "sadness",
        'a' => "anger",
        'u' => "surprise",
        't' => "thinking",
        _ => return None,
    };
    let strength = next.and_then(|c| c.to_digit(10)).map_or(0.5, |d| (d as f32 / 9.0).clamp(0.2, MAX_STRENGTH));
    Some(Emotion { kind, strength })
}

/// The encoder's class probabilities as a mood. Disgust shows as anger (both are rejecting frowns; there is no disgust
/// face) and fear as surprise (in short chat text mostly alarmed astonishment; both show wide eyes). None for labels
/// this model does not have.
pub fn from_probs(probs: &HashMap<String, f32>) -> Option<Emotion> {
    let (label, &p) = probs.iter().filter(|(_, p)| p.is_finite()).max_by(|a, b| a.1.total_cmp(b.1))?;
    let kind = match label.as_str() {
        "neutral" => return Some(NEUTRAL),
        "joy" => "joy",
        "sadness" => "sadness",
        "anger" | "disgust" => "anger",
        "surprise" | "fear" => "surprise",
        _ => return None,
    };
    Some(if p < MIN_PROB { NEUTRAL } else { Emotion { kind, strength: p.min(MAX_STRENGTH) } })
}

async fn ask_gemma(http: &reqwest::Client, text: &str) -> Res<Emotion> {
    let body = json!({
        "model": GEMMA, "stream": false, "think": false, "keep_alive": "60s",
        "options": { "temperature": 0, "num_predict": 8, "num_ctx": 2048 },
        "messages": [{ "role": "system", "content": GEMMA_SYSTEM }, { "role": "user", "content": format!("1. {text}") }],
    });
    // Generous: the first call loads the model (seconds). Speech never waits for it; a late answer is just unused.
    let req = http.post(format!("{}/api/chat", ollama::BASE)).json(&body).timeout(Duration::from_secs(30));
    let resp = ollama::check(req.send().await.map_err(net_err)?).await?;
    let v: Value = resp.json().await.map_err(net_err)?;
    parse_gemma(v["message"]["content"].as_str().unwrap_or_default()).ok_or_else(|| "Gemma gave no mood code".into())
}

async fn ask_encoder(http: &reqwest::Client, port: u16, text: &str) -> Res<Emotion> {
    let req = http.post(format!("http://127.0.0.1:{port}/emotion")).json(&json!({ "text": text })).timeout(Duration::from_secs(10));
    let resp = req.send().await.map_err(net_err)?;
    if !resp.status().is_success() {
        return Err(format!("Emotion model: HTTP {}", resp.status()));
    }
    #[derive(serde::Deserialize)]
    struct Answer {
        probs: HashMap<String, f32>,
    }
    from_probs(&resp.json::<Answer>().await.map_err(net_err)?.probs).ok_or_else(|| "Unexpected emotion labels".into())
}

/// The mood of one sentence by `detector`. Any error means: use the word list.
#[tauri::command]
pub async fn emotion_classify(state: State<'_, AppState>, detector: EmotionDetector, text: String) -> Res<Emotion> {
    let text: String = text.chars().take(MAX_CHARS).collect();
    match detector {
        EmotionDetector::Lexicon => Err("The word list runs in the window".into()),
        EmotionDetector::Gemma => ask_gemma(&state.http, &text).await,
        EmotionDetector::Encoder => ask_encoder(&state.http, crate::tts_port(&state)?, &text).await,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmotionStatus {
    ollama: bool,
    gemma: bool,
    encoder_installed: bool,
    /// Bytes in the encoder folder (files and partial downloads).
    encoder_bytes: u64,
    encoder_size: u64,
}

#[tauri::command]
pub async fn emotion_status(app: AppHandle, state: State<'_, AppState>) -> Res<EmotionStatus> {
    let tags = ollama::tags(&state.http).await;
    let dir = encoder_dir(&app)?;
    Ok(EmotionStatus {
        ollama: tags.is_ok(),
        gemma: tags.is_ok_and(|t| t.iter().any(|m| m.name == GEMMA)),
        encoder_installed: encoder_installed(&dir),
        encoder_bytes: sam::disk_size(&dir),
        encoder_size: ENCODER.iter().map(|a| a.size).sum(),
    })
}

/// Downloads the encoder files (resumable; each must match its pinned size and SHA-256). Ok(true) if cancelled.
#[tauri::command]
pub async fn emotion_download_encoder(app: AppHandle, state: State<'_, AppState>, id: String, on_progress: Channel<Progress>) -> Res<bool> {
    let dir = encoder_dir(&app)?;
    let op = state.op(&id);
    for a in &ENCODER {
        if sam::fetch_pinned(&state.http, &op.notify, &dir, a, a.file, &on_progress).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Deletes the encoder files (a sidecar that has the model loaded drops it at its next request).
#[tauri::command]
pub async fn emotion_remove_encoder(app: AppHandle) -> Res<()> {
    let dir = encoder_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || sam::remove(&dir)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(s: &str) -> Option<(&'static str, f32)> {
        parse_gemma(s).map(|e| (e.kind, e.strength))
    }

    #[test]
    fn gemma_lines_are_parsed_leniently_and_garbage_is_refused() {
        assert_eq!(kind("1:j8"), Some(("joy", 8.0 / 9.0)));
        assert_eq!(kind(" **1**: a9\n"), Some(("anger", 0.9)), "capped");
        assert_eq!(kind("1. t"), Some(("thinking", 0.5)), "no strength digit");
        assert_eq!(kind("1:s0"), Some(("sadness", 0.2)), "a mood keeps a visible minimum");
        assert_eq!(kind("u7"), Some(("surprise", 7.0 / 9.0)), "bare code");
        assert_eq!(kind("1:n5"), Some(("neutral", 0.0)));
        assert_eq!(kind("1:N0\n2:j8"), Some(("neutral", 0.0)), "only the first line counts");
        for bad in ["", "Sure!", "1: sure, joy", "2:j8", "1:x5", "joy", "neutral"] {
            assert_eq!(kind(bad), None, "{bad:?}");
        }
    }

    fn probs(pairs: &[(&str, f32)]) -> HashMap<String, f32> {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }

    #[test]
    fn encoder_labels_map_to_moods() {
        let e = |p: &[(&str, f32)]| from_probs(&probs(p)).map(|e| (e.kind, e.strength));
        assert_eq!(e(&[("joy", 0.97), ("neutral", 0.03)]), Some(("joy", 0.9)));
        assert_eq!(e(&[("disgust", 0.6), ("anger", 0.3)]), Some(("anger", 0.6)));
        assert_eq!(e(&[("fear", 0.5), ("sadness", 0.4)]), Some(("surprise", 0.5)));
        assert_eq!(e(&[("sadness", 0.3), ("joy", 0.25), ("neutral", 0.2)]), Some(("neutral", 0.0)), "too unsure");
        assert_eq!(e(&[("neutral", 0.9), ("joy", 0.1)]), Some(("neutral", 0.0)));
        assert_eq!(e(&[("love", 0.9)]), None);
        assert_eq!(e(&[]), None);
        assert_eq!(e(&[("joy", f32::NAN), ("anger", 0.5)]), Some(("anger", 0.5)));
    }

    #[test]
    fn encoder_files_are_pinned_to_one_commit() {
        for a in &ENCODER {
            assert!(a.sha256.len() == 64 && a.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}", a.file);
            assert!(a.url.starts_with("https://huggingface.co/Horizon-Labs/multilingual-basic-emotions-base/resolve/5d4d61a2"), "{}", a.url);
            assert!(a.url.ends_with(&format!("/{}", a.file)));
        }
        let d = std::env::temp_dir().join(format!("talkerbox-emotion-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(!encoder_installed(&d));
        std::fs::write(d.join("config.json"), vec![0u8; 2_208]).unwrap();
        assert!(!encoder_installed(&d), "only with every file at its exact size");
        let _ = std::fs::remove_dir_all(&d);
    }

    const SAMPLES: [(&str, &str); 12] = [
        ("Der Zug fährt um 14:32 Uhr von Gleis 7 ab.", "neutral"),
        ("Achtung: Der Befehl muss mit Administratorrechten ausgeführt werden!", "neutral"),
        ("Ich freue mich riesig, dass du heute vorbeikommst.", "joy"),
        ("Was für ein herrlicher Tag, die Sonne scheint und alle sind gut gelaunt 😊", "joy"),
        ("Seit sie weggezogen ist, fühlt sich die Wohnung so leer an.", "sadness"),
        ("Ich hatte mich so auf den Urlaub gefreut, und jetzt fällt er ins Wasser.", "sadness"),
        ("Na toll, schon wieder ist der Server abgestürzt.", "anger"),
        ("Hör endlich auf, mich ständig zu unterbrechen!", "anger"),
        ("Wow, damit hätte ich wirklich nicht gerechnet!", "surprise"),
        ("Echt jetzt? Der Laden hat nach vierzig Jahren zugemacht?", "surprise"),
        ("Das könnte an der Zeitzone liegen, oder vielleicht am Cache …", "thinking"),
        ("Moment, ich muss mal überlegen, wo ich den Schlüssel zuletzt hatte.", "thinking"),
    ];

    /// Prints kind, strength and latency per sentence; returns how many match (the encoder has no thinking class).
    fn score<F: std::future::Future<Output = Res<Emotion>>>(ask: impl Fn(&'static str) -> F) -> usize {
        let mut ok = 0;
        for (text, want) in SAMPLES {
            let t = std::time::Instant::now();
            let got = tauri::async_runtime::block_on(ask(text)).unwrap();
            println!("{:>8} {:.2} {:>5} ms  {text}", got.kind, got.strength, t.elapsed().as_millis());
            ok += usize::from(got.kind == want);
        }
        ok
    }

    /// Needs Ollama on 127.0.0.1:11434 with gemma4:e4b: `cargo test gemma_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn gemma_real() {
        let http = reqwest::Client::new();
        tauri::async_runtime::block_on(ask_gemma(&http, "Warm-up.")).unwrap(); // loads the model
        let ok = score(|t| ask_gemma(&http, t));
        assert!(ok >= 10, "{ok} of 12");
    }

    /// Needs a sidecar started with `--emotion-dir` on port TALKERBOX_SIDECAR_PORT.
    #[test]
    #[ignore]
    fn encoder_real() {
        let port: u16 = std::env::var("TALKERBOX_SIDECAR_PORT").expect("TALKERBOX_SIDECAR_PORT").parse().unwrap();
        let http = reqwest::Client::new();
        tauri::async_runtime::block_on(ask_encoder(&http, port, "Warm-up.")).unwrap();
        let ok = score(|t| ask_encoder(&http, port, t));
        assert!(ok >= 8, "{ok} of 12");
    }
}
