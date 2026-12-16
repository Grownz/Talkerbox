//! Kartoffel TinyVoca (German TTS engine of the sidecar): its files, pinned downloads and sidecar arguments.
//! The three ONNX files are Talkerbox's conversion of the model (CC-BY-4.0), published as release assets of this
//! repository; the front-end data comes unchanged from the model repository at a fixed revision.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

// Release assets of this repository (tag `tinyvoca-onnx-1`) and the model repository at a fixed revision.
macro_rules! pinned {
    (release $name:literal, $sha:literal, $size:literal) => {
        ModelFile { name: $name, url: concat!("https://github.com/Grownz/Talkerbox/releases/download/tinyvoca-onnx-1/", $name), sha256: $sha, size: $size }
    };
    (hf $name:literal, $sha:literal, $size:literal) => {
        ModelFile { name: $name, url: concat!("https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1/resolve/a7ba7dc2417b00ec6d0aea0f24835e9b35635ef9/src/dizione/built/", $name), sha256: $sha, size: $size }
    };
}

/// Every file the engine needs, all in one folder (the sidecar's `tinyvoca.FILES`).
pub const FILES: [ModelFile; 7] = [
    pinned!(release "acoustic_encoder.onnx", "d738b638cda193ec4c6c687a9e247b3abe9ddfc067d1a1cf7d047e2d43dd61a4", 7_068_273),
    pinned!(release "acoustic_decoder.onnx", "a04de7c33b80cf57687af59fd839e2bb87bbf6241e7353797404bf3cd5c9ea86", 12_209_998),
    pinned!(release "vocoder.onnx", "6b94ab7e685d46b574d196c70a9e427b770c5ba45996b3d9a381439e59d732e6", 8_204_554),
    pinned!(hf "lexicon.tsv", "66a6bca927baf11a6e88f973e447406c472e682c4f10c8cc3a76eba644a56fc0", 29_939_937),
    pinned!(hf "case_lexicon.tsv", "f22b2e1f2524b3c899ebef9b3dcb055a8c81e2cf7cca17ec4770d50f512efdf4", 259),
    pinned!(hf "g2p.npz", "77d482b39199a2a1197904c073c9d62292c6f65a337183627e14dd77db09714b", 2_355_356),
    pinned!(hf "g2p.json", "07498dbe956ae70111cf2addaa48ec1f111dffb577cd62f6b6e6a2e28a5a606b", 1_535),
];

pub fn total_size() -> u64 {
    FILES.iter().map(|f| f.size).sum()
}

/// Size floor that rejects placeholders and truncated files; a user's own folder may hold other versions.
fn min_size(f: &ModelFile) -> u64 {
    f.size / 2
}

/// Path and size of each engine file in `dir` (None = missing or too small).
pub fn present(dir: &Path) -> Vec<Option<(PathBuf, u64)>> {
    FILES
        .iter()
        .map(|f| {
            let p = dir.join(f.name);
            std::fs::metadata(&p).ok().filter(|m| m.is_file() && m.len() >= min_size(f)).map(|m| (p, m.len()))
        })
        .collect()
}

pub fn ready(dir: &Path) -> bool {
    present(dir).iter().all(Option::is_some)
}

/// A downloaded file is complete only with exactly the pinned size (the download also checks its SHA-256).
pub fn needs_download(dir: &Path, f: &ModelFile) -> bool {
    std::fs::metadata(dir.join(f.name)).map_or(true, |m| m.len() != f.size)
}

/// Sidecar arguments after `--port`.
pub fn args(dir: &Path) -> Vec<OsString> {
    vec!["--engine".into(), "tinyvoca".into(), "--tinyvoca-dir".into(), dir.into()]
}

#[cfg(test)]
mod tests {
    use super::*;

    const RELEASE: &str = "https://github.com/Grownz/Talkerbox/releases/download/tinyvoca-onnx-1/";
    const HF: &str = "https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1/resolve/a7ba7dc2417b00ec6d0aea0f24835e9b35635ef9/src/dizione/built/";

    #[test]
    fn pinned_files() {
        let names: Vec<&str> = FILES.iter().map(|f| f.name).collect();
        assert_eq!(names, ["acoustic_encoder.onnx", "acoustic_decoder.onnx", "vocoder.onnx", "lexicon.tsv", "case_lexicon.tsv", "g2p.npz", "g2p.json"]);
        for f in &FILES {
            assert!(f.sha256.len() == 64 && f.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}", f.name);
            assert!(f.url.ends_with(&format!("/{}", f.name)), "{}", f.url);
            assert!(f.url.starts_with(RELEASE) || f.url.starts_with(HF), "{}", f.url);
            // The stored name is what the download derives from the URL.
            assert_eq!(crate::download::safe_file_name(f.url).unwrap().1, f.name);
        }
        assert_eq!(FILES.iter().filter(|f| f.url.starts_with(RELEASE)).count(), 3);
        assert_eq!(total_size(), 59_779_912);
    }

    #[test]
    fn readiness_and_size_floors() {
        let d = std::env::temp_dir().join(format!("talkerbox-tinyvoca-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(!ready(&d) && present(&d).iter().all(Option::is_none));
        for f in &FILES {
            std::fs::write(d.join(f.name), vec![0u8; min_size(f) as usize]).unwrap();
        }
        assert!(ready(&d));
        assert!(FILES.iter().all(|f| needs_download(&d, f)), "only the exact pinned size counts as downloaded");
        std::fs::write(d.join("g2p.json"), vec![0u8; 1535]).unwrap();
        assert!(!needs_download(&d, &FILES[6]));
        std::fs::write(d.join("vocoder.onnx"), b"placeholder").unwrap();
        assert!(!ready(&d) && present(&d)[2].is_none());
        std::fs::remove_file(d.join("lexicon.tsv")).unwrap();
        std::fs::create_dir(d.join("lexicon.tsv")).unwrap(); // a folder is not a file
        assert!(present(&d)[3].is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sidecar_args() {
        let a = args(Path::new("C:/data/tv"));
        assert_eq!(a, ["--engine", "tinyvoca", "--tinyvoca-dir", "C:/data/tv"].map(OsString::from));
    }
}
