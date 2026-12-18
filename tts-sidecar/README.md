# tts-sidecar

Local text-to-speech server for Talkerbox with two engines: [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx)
(default) and [Kartoffel TinyVoca](https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1) (German).
It ships as one Windows exe and the Tauri app starts it as a sidecar. One process serves one engine.

## Contract

```
tts-sidecar.exe --port <int> [--engine kokoro] --model <kokoro-v1.0.onnx> --voices <voices-v1.0.bin> [--voices-dir <dir>] [--packs-dir <dir>] [--emotion-dir <dir>]
tts-sidecar.exe --port <int> --engine tinyvoca --tinyvoca-dir <dir> [--emotion-dir <dir>]
```

`--engine` defaults to `kokoro`, so the Kokoro call is unchanged. Each engine needs its own arguments; a missing one
is a usage error (exit code 2). The HTTP contract below is the same for both engines.

### Kokoro

`--voices-dir` is optional. It loads extra voices from the given directory, in addition to the built-in voices:
- `*.npy`: one voice, a float array of shape (N, 1, 256). The voice id is the file stem.
- `*.npz` / `*.bin`: a bundle in the same format as `voices-v1.0.bin`. The voice ids are its keys.
- `*.pt`: one voice in the format of `hexgrad/Kokoro-82M/voices/*.pt`, the zip that `torch.save` writes. The voice id is the file stem.
  It is decoded by a whitelisting unpickler that accepts only a contiguous float32 tensor. torch is not
  used, and a malicious file cannot run code.

Voice ids must match `[A-Za-z0-9_-]{1,64}`. These size limits apply:
- A voice may have at most 1024 rows. Real voices have 510.
- Each voice array or zip member may be at most 8 MB.
- A whole bundle may be at most 64 MB.

The sizes are checked from the headers before anything is read, which also blocks zip bombs.
An invalid file, or a directory that does not exist, causes a
one-line `warning:` on stderr and is skipped. Startup never fails because of it.

`--packs-dir` is optional. It loads language packs, which are Kokoro fine-tunes with their own ONNX model.
Each subfolder of the directory holds one pack and must contain a `pack.json`:

```json
{"id": "de-martin", "name": "German (Martin)", "language": "de",
 "model": "model.onnx", "vocab": "vocab.json", "voices": ["martin.npy"]}
```

- Paths are relative to the pack folder and must stay inside it.
- `vocab` is optional. It points to a JSON file with a `{"vocab": {...}}` object, which is passed to
  kokoro-onnx as `vocab_config`.
- `voices` lists files in any of the formats above, loaded with the same safe loaders.
- `language` must be an espeak-ng code from phonemizer's `EspeakBackend.supported_languages()`. The bundled
  espeak-ng supports 140 codes, for example `de`, `fr-fr`, `pt-br` or `cmn`. kokoro-onnx passes the code
  unchanged to `phonemizer.phonemize`, and an unknown code would fail there with
  `RuntimeError: language "xx" is not supported by the espeak backend`. That is why packs are
  checked at startup instead.
- The pack id must match `[A-Za-z0-9_-]{1,64}` and must not be `base`.
- When does the model load? The metadata and voices are read at startup, so `/voices` lists them right away.
  The pack's ONNX model is loaded on the first synthesis that uses it and logs
  `info: loading pack model <id>` on stderr. At most one pack model stays in memory besides the base
  model. Switching to another pack unloads the previous one first (`info: unloading pack model <id>`).
- A bad voice file in a pack is skipped with a one-line warning, and the pack keeps its other voices.
- A broken pack is skipped with a one-line warning, and none of its voices are listed. A pack is broken if
  its JSON is bad, its language is unknown, its model or vocab file is missing, invalid or outside the
  folder, or none of its voices loads.

If several sources define the same voice id, the first one in this order wins, with a stderr warning:
built-in voices, then `--voices-dir`, then packs in alphabetical order of pack id.

The **language** of a voice:
- Built-in voices and `--voices-dir` voices: the first letter of the id picks the espeak-ng language
  (`a` en-us, `b` en-gb, `e` es, `f` fr-fr, `h` hi, `i` it, `j` ja, `p` pt-br, `z` cmn).
- Pack voices: the pack's `language`.
- A `--voices-dir` voice whose first letter is none of these, such as `xx_test`, is a **fallback** voice.
  It is synthesized with the base model and en-us phonemes, and is flagged so the app can warn the user.

### Kartoffel TinyVoca

`--tinyvoca-dir` is a folder with these files (`tinyvoca.FILES`):

| File | Source |
|---|---|
| `acoustic_encoder.onnx`, `acoustic_decoder.onnx` | exported from the model's `model.safetensors` (fp32, opset 17) |
| `vocoder.onnx` | the model's `onnx/vocoder.onnx` with its sine-phase `CumSum` computed in float64 (the float32 original drifts on input longer than a few seconds) |
| `lexicon.tsv`, `case_lexicon.tsv`, `g2p.npz`, `g2p.json` | `src/dizione/built/` of the model repository, unchanged |

The app downloads the three ONNX files from the `tinyvoca-onnx-1` release of the Talkerbox repository and the
other four from the model repository at revision `a7ba7dc2`, each pinned by size and SHA-256 (`app/src-tauri/src/tinyvoca.rs`).

- The German text front-end is the vendored [`dizione/`](dizione) package (pure Python and NumPy, no espeak), a
  subset of the model repository's `src/dizione`; see [`dizione/NOTICE.md`](dizione/NOTICE.md). Its `data/*.txt`
  tables are bundled into the exe; the large built data comes from `--tinyvoca-dir`.
- Inference (`tinyvoca.py`): dizione -> `acoustic_encoder` -> length regulator in NumPy (durations divided by `speed`)
  -> `acoustic_decoder` -> `vocoder`, 24 kHz, peak-normalised. No torch.
- The model accepts at most 512 tokens (about 580 characters) and 3000 frames (about 32 s) per utterance. The sidecar
  splits longer text into chunks, preferably after sentence ends, with fewer tokens per chunk at slower speeds, and
  joins them with 0.12 s of silence. Each chunk is phonemised in context first, so numbers and abbreviations are
  expanded as in the full sentence.
- `/voices` lists 74 voices (`f01`...`f32`, `m02`...`m32`, `s01`...`s23`: the model's own labels, which do not match the voices heard; the app assigns kinds itself), all with language
  `de`, no pack and no fallback. `X-TTS-Model` is `tinyvoca`.
- Text with nothing to pronounce (only punctuation, emoji) gets a 422.
- Load takes about 0.5 s and 270 MB (mostly the lexicon). While speaking, memory grows by about 10 MB per second of
  audio in the chunk.
- Weak spots are model limits: English words are read with German rules, accented loanwords lose letters, and some
  abbreviations (`Hauptstr.`) and mixed tokens (`GPT-4o`, `3x`) are read wrongly.

### Both engines

- Listens on `127.0.0.1:<port>` only. `--port 0` lets the OS choose a free port.
- Requests of every kind, `/health` included, must carry a `Host` header of exactly `127.0.0.1:<port>`
  or `localhost:<port>`, where `<port>` is the port actually bound. Any other Host gets a 403. This
  guards against DNS rebinding.
- `POST /synthesize` requires `Content-Type: application/json`, optionally with `; charset=...`.
  Any other type gets a 415. A browser page cannot send that type cross-origin without a CORS
  preflight, and the sidecar never answers one.
- Prints exactly one stdout line, `READY port=<port>`, once it is serving. Logs go to stderr.
- Exits with code 0 when its stdin closes. The parent must give it a stdin **pipe**: if stdin is
  null or `NUL`, it exits right away.
- Missing or broken model files: prints an `error: ...` message on stderr and exits non-zero.

| Endpoint | Response |
|---|---|
| `GET /health` | `{"status":"ok"}` |
| `GET /voices` | `{"voices":["af_alloy", ...], "details":[{"id":str,"pack":null\|"<pack id>","language":"<espeak code>","fallback":bool}, ...]}` |
| `POST /emotion` `{"text":str}` | `{"probs":{"anger":float,"disgust":float,"fear":float,"joy":float,"neutral":float,"sadness":float,"surprise":float}}`, see below |
| `POST /synthesize` `{"text":str,"voice":str,"speed":float}` | `audio/wav`, 16-bit PCM, mono, 24 kHz, with headers `X-TTS-Model: base\|<pack id>\|tinyvoca` and `X-TTS-Fallback: 1` (fallback voices only) |

Errors are JSON `{"error": "..."}`:
- 400: body missing or not valid JSON
- 403: wrong Host header
- 413: body larger than 64 KB
- 415: Content-Type is not application/json
- 422: validation failed (empty text, more than 2000 characters, unknown voice, speed outside 0.5-2.0), or (TinyVoca)
  nothing to pronounce
- 500: synthesis failed
- 404: unknown path

Inference calls, and loading a pack model, run one at a time behind a single global lock.

### Mood encoder (`POST /emotion`, both engines)

`--emotion-dir` is optional and names a folder with `config.json`, `tokenizer.json` and `model_quantized.onnx` of
[multilingual-basic-emotions-base](https://huggingface.co/Horizon-Labs/multilingual-basic-emotions-base)
(Apache-2.0; the app downloads them, pinned by SHA-256). The model loads on the first request (about 1-2 s, about
700 MB), classifies one text of at most 2000 characters (cut at 128 tokens) in about 20 ms on the CPU with two
threads, and has its own lock, so it runs while a synthesis is in progress. Errors: 422 for a missing, empty or too
long `text`; 503 when started without `--emotion-dir` or while a file is missing (a loaded model is dropped then);
500 when the model fails to load (not retried until the model file changes). The labels are those of the model;
mapping them to the avatar's moods is the app's job. With `TALKERBOX_EMOTION_DIR` set to such a folder,
`test_real_emotion_model` checks four sentences against the real model.

## Development

You need Python 3.10 or newer.

```powershell
py -3 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
# model files (about 350 MB, ignored by git)
mkdir models
$b = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
curl.exe -L -o models\kokoro-v1.0.onnx "$b/kokoro-v1.0.onnx"
curl.exe -L -o models\voices-v1.0.bin  "$b/voices-v1.0.bin"
# optional: a real HF .pt voice, which the tests also load when it is present
curl.exe -L -o models\hf_af_heart.pt https://huggingface.co/hexgrad/Kokoro-82M/resolve/main/voices/af_heart.pt
# optional: a real German fine-tune (Apache-2.0, about 325 MB). test_real_german_pack uses it when it is present.
mkdir models\packs\de-martin
$h = "https://huggingface.co/Godelaune/Kokoro-82M-ONNX-German-Martin/resolve/main"
curl.exe -L -o models\packs\de-martin\kokoro-martin.onnx "$h/kokoro-martin.onnx"
curl.exe -L -o models\packs\de-martin\voices-martin.npz "$h/voices-martin.npz"
'{"id":"de-martin","name":"German (Martin)","language":"de","model":"kokoro-martin.onnx","voices":["voices-martin.npz"]}' | Set-Content models\packs\de-martin\pack.json

# optional: the Kartoffel TinyVoca files (about 60 MB, see above) in any folder; test_real_tinyvoca uses them
$env:TALKERBOX_TINYVOCA_DIR = "<folder with the 7 files>"

.venv\Scripts\python -m pytest -s test_sidecar.py            # tests the Python source
$env:SIDECAR_EXE = "dist\tts-sidecar.exe"; .venv\Scripts\python -m pytest -s test_sidecar.py   # tests the exe
```

## Build

```powershell
.\build.ps1
```

`build.ps1` installs `requirements-lock.txt` with `--no-deps`: the file lists every package, and tokenizers'
huggingface-hub dependency (only for downloading tokenizers) is not needed. This builds `dist\tts-sidecar.exe` (one file, about 41 MB) and a copy named
`dist\tts-sidecar-x86_64-pc-windows-msvc.exe`, the name Tauri's `externalBin` expects.
The model files are not bundled. The app passes their paths at startup. The vendored `dizione` package is bundled
(its code through the import in `tinyvoca.py`, its `data\*.txt` through `--add-data`).
espeak-ng comes bundled through `espeakng_loader`, so it does not need to be installed on the system.
