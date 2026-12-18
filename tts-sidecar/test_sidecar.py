"""End-to-end test: starts the sidecar and talks HTTP to it.

Runs the Python source by default; set SIDECAR_EXE=dist\\tts-sidecar.exe to test the built exe.
Needs models/kokoro-v1.0.onnx and models/voices-v1.0.bin (see README).
"""

import collections
import io
import json
import os
import pickle
import shutil
import socket
import subprocess
import sys
import threading
import time
import types
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
import pytest

import tts_sidecar

HERE = Path(__file__).parent
MODEL = HERE / "models" / "kokoro-v1.0.onnx"
VOICES = HERE / "models" / "voices-v1.0.bin"


def command(*args):
    exe = os.environ.get("SIDECAR_EXE")
    return ([exe] if exe else [sys.executable, str(HERE / "tts_sidecar.py")]) + list(args)


HF_PT = HERE / "models" / "hf_af_heart.pt"  # optional: a real hexgrad/Kokoro-82M voice, see README


def fake_torch_save(path, arr, prefix="archive", byteorder=b"little"):
    """Write arr the way torch.save does (zip + pickle protocol 2), without torch installed."""
    torch, utils = types.ModuleType("torch"), types.ModuleType("torch._utils")

    class FloatStorage:
        pass

    def _rebuild_tensor_v2(*args):
        pass

    FloatStorage.__module__, FloatStorage.__qualname__ = "torch", "FloatStorage"
    _rebuild_tensor_v2.__module__, _rebuild_tensor_v2.__qualname__ = "torch._utils", "_rebuild_tensor_v2"
    torch.FloatStorage, torch._utils, utils._rebuild_tensor_v2 = FloatStorage, utils, _rebuild_tensor_v2

    class Tensor:
        def __reduce__(self):
            stride = tuple(int(np.prod(arr.shape[i + 1:])) for i in range(arr.ndim))
            return _rebuild_tensor_v2, (STORAGE, 0, arr.shape, stride, False, collections.OrderedDict())

    STORAGE = object()

    class Pickler(pickle.Pickler):
        def persistent_id(self, obj):
            return ("storage", FloatStorage, "0", "cpu", arr.size) if obj is STORAGE else None

    saved = {k: sys.modules.get(k) for k in ("torch", "torch._utils")}
    sys.modules.update({"torch": torch, "torch._utils": utils})
    try:
        buf = io.BytesIO()
        Pickler(buf, protocol=2).dump(Tensor())
    finally:
        for k, v in saved.items():
            sys.modules.pop(k) if v is None else sys.modules.__setitem__(k, v)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(f"{prefix}/data.pkl", buf.getvalue())
        z.writestr(f"{prefix}/byteorder", byteorder)
        z.writestr(f"{prefix}/data/0", arr.astype("<f4").tobytes())
        z.writestr(f"{prefix}/version", "3\n")


class Evil:
    def __init__(self, marker):
        self.marker = marker

    def __reduce__(self):
        return os.system, (f'echo pwned > "{self.marker}"',)


def write_evil_pt(path, marker):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("evil/data.pkl", pickle.dumps(Evil(marker), protocol=2))
        z.writestr("evil/byteorder", "little")


def write_oversized_voices(d):
    """Files that must be rejected without allocating their (claimed) size. Returns their stems."""
    liar = io.BytesIO()  # header claims an 8 GB array, body is 1 KB
    np.lib.format.write_array_header_1_0(liar, {"descr": "<f4", "fortran_order": False, "shape": (8_000_000, 1, 256)})
    liar.write(bytes(1024))
    (d / "liar_npy.npy").write_bytes(liar.getvalue())
    big = io.BytesIO()  # 20 MB of zeros, about 20 KB once deflated
    np.save(big, np.zeros((20_000, 1, 256), np.float32))
    with zipfile.ZipFile(d / "bomb.npz", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("bomb_a.npy", big.getvalue())
    with zipfile.ZipFile(d / "liar.bin", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("liar_b.npy", liar.getvalue())
    np.save(d / "too_many_rows.npy", np.zeros((2000, 1, 256), np.float32))  # 2 MB, but > 1024 rows
    return ["liar_npy", "bomb", "bomb_a", "liar_b", "too_many_rows"]


@pytest.fixture(scope="module")
def voices_dir(tmp_path_factory):
    if not VOICES.is_file():
        pytest.skip("model files missing in models/")
    d = tmp_path_factory.mktemp("voices")
    with np.load(VOICES) as z:
        heart, emma = z["af_heart"], z["bf_emma"]
    np.save(d / "af_custom.npy", heart * 0.9 + emma * 0.1)
    np.savez(d / "bundle.npz", bm_extra=emma, af_heart=np.zeros_like(heart))  # af_heart clash: built-in wins
    fake_torch_save(d / "xm_fake.pt", emma * 1.01, prefix="xm_fake")  # unknown letter x -> en-us
    write_evil_pt(d / "evil.pt", d / "PWNED.txt")
    np.save(d / "bad_shape.npy", np.zeros((3, 4), np.float32))
    (d / "garbage.bin").write_bytes(b"not a voice")
    if HF_PT.is_file():
        shutil.copy(HF_PT, d / "zf_real.pt")
    np.save(d / "xx_test.npy", heart * 0.95)  # unknown first letter, no pack -> fallback
    np.save(d / "shared.npy", heart)  # clashes with pack voices: --voices-dir wins
    write_oversized_voices(d)
    return d


def write_pack(folder, meta, voices):
    folder.mkdir()
    (folder / "pack.json").write_text(json.dumps(meta), encoding="utf-8")
    for name, arr in voices.items():
        np.save(folder / name, arr)


@pytest.fixture(scope="module")
def packs_dir(tmp_path_factory):
    if not (MODEL.is_file() and VOICES.is_file()):
        pytest.skip("model files missing in models/")
    d = tmp_path_factory.mktemp("packs")
    with np.load(VOICES) as z:
        heart, emma = z["af_heart"], z["bf_emma"]
    # A fake German pack: the base model under another id, which tests the mechanics, not German quality.
    write_pack(d / "de-test", {"id": "de-test", "name": "German (test)", "language": "de",
                               "model": "model.onnx",
                               "voices": ["thorsten.npy", "both.npy", "shared.npy", "martin-v1.1.npy", "page.pt"]},
               {"thorsten.npy": heart * 0.9 + emma * 0.1, "both.npy": emma, "shared.npy": emma,
                "martin-v1.1.npy": emma})  # invalid id (dot): skipped, the rest of the pack stays
    (d / "de-test" / "page.pt").write_text("<!DOCTYPE html><html>Not found</html>")
    shutil.copy(MODEL, d / "de-test" / "model.onnx")
    write_pack(d / "aa-first", {"id": "aa-first", "name": "First", "language": "en-us", "model": "m.onnx",
                                "vocab": "vocab.json", "voices": ["both.npy", "af_heart.npy"]},
               {"both.npy": heart, "af_heart.npy": emma})
    try:
        os.link(d / "de-test" / "model.onnx", d / "aa-first" / "m.onnx")
    except OSError:
        shutil.copy(MODEL, d / "aa-first" / "m.onnx")
    import kokoro_onnx.config
    (d / "aa-first" / "vocab.json").write_text(json.dumps({"vocab": kokoro_onnx.config.DEFAULT_VOCAB}), encoding="utf-8")
    # Broken packs: all must be skipped and their voices not listed.
    write_pack(d / "bad-lang", {"id": "bad-lang", "name": "x", "language": "xx", "model": "m.onnx",
                                "voices": ["broken_a.npy"]}, {"broken_a.npy": heart})
    (d / "bad-lang" / "m.onnx").write_bytes(b"x")
    write_pack(d / "bad-model", {"id": "bad-model", "name": "x", "language": "de", "model": "missing.onnx",
                                 "voices": ["broken_b.npy"]}, {"broken_b.npy": heart})
    write_pack(d / "bad-escape", {"id": "bad-escape", "name": "x", "language": "de", "model": "../de-test/model.onnx",
                                  "voices": ["broken_c.npy"]}, {"broken_c.npy": heart})
    write_pack(d / "bad-voices", {"id": "bad-voices", "name": "x", "language": "de", "model": "m.onnx",
                                  "voices": ["missing.npy", "bad.id.npy"]}, {"bad.id.npy": heart})
    (d / "bad-voices" / "m.onnx").write_bytes(b"x")
    write_pack(d / "bad-json", {}, {"broken_d.npy": heart})
    (d / "bad-json" / "pack.json").write_text("{not json", encoding="utf-8")
    (d / "no-pack-json").mkdir()
    return d


def start_server(*extra, stderr=None):
    # Port 0 lets the OS pick a free port; READY reports the real one.
    proc = subprocess.Popen(command("--port", "0", "--model", str(MODEL), "--voices", str(VOICES), *extra),
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, text=True)
    line = proc.stdout.readline().strip()
    assert line.startswith("READY port="), f"unexpected startup line: {line!r}"
    return proc, f"http://127.0.0.1:{line.split('=')[1]}"


def stop_server(proc):
    proc.stdin.close()  # contract: closing stdin makes the sidecar exit
    assert proc.wait(timeout=15) == 0


@pytest.fixture(scope="module")
def server(voices_dir, packs_dir, tmp_path_factory):
    log = tmp_path_factory.mktemp("log") / "stderr.txt"
    with open(log, "w") as f:
        proc, url = start_server("--voices-dir", str(voices_dir), "--packs-dir", str(packs_dir), stderr=f)
        yield url, log
        stop_server(proc)


@pytest.fixture(scope="module")
def base_url(server):
    return server[0]


def request(url, body=None, want_headers=False, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, headers, body = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        status, headers, body = e.code, e.headers, e.read()
    return (status, headers, body) if want_headers else (status, headers.get("Content-Type"), body)


def synth(base_url, voice, text="Hello there."):
    return request(base_url + "/synthesize", {"text": text, "voice": voice, "speed": 1.0}, want_headers=True)


def test_health(base_url):
    status, _, body = request(base_url + "/health")
    assert status == 200 and json.loads(body) == {"status": "ok"}


def test_voices(base_url):
    status, _, body = request(base_url + "/voices")
    assert status == 200 and "af_heart" in json.loads(body)["voices"]


def test_synthesize(base_url):
    t = time.perf_counter()
    status, ctype, body = request(base_url + "/synthesize",
                                  {"text": "Hello from Talkerbox.", "voice": "af_heart", "speed": 1.0})
    print(f"synth latency: {time.perf_counter() - t:.2f}s, {len(body)} bytes")
    assert status == 200 and ctype == "audio/wav"
    assert body[:4] == b"RIFF" and body[8:12] == b"WAVE"
    assert int.from_bytes(body[22:24], "little") == 1   # mono
    assert int.from_bytes(body[34:36], "little") == 16  # 16-bit
    assert len(body) > 10_000


@pytest.mark.parametrize("payload", [
    {"text": "", "voice": "af_heart", "speed": 1.0},
    {"text": "hi", "voice": "nope", "speed": 1.0},
    {"text": "hi", "voice": "af_heart", "speed": 5},
    {"text": "x" * 2001, "voice": "af_heart", "speed": 1.0},
    ["not", "an", "object"],
])
def test_rejects_bad_request(base_url, payload):
    status, ctype, body = request(base_url + "/synthesize", payload)
    assert status == 422 and ctype == "application/json" and "error" in json.loads(body)


def test_extra_voices_listed(base_url, voices_dir):
    voices = json.loads(request(base_url + "/voices")[2])["voices"]
    assert {"af_custom", "bm_extra", "xm_fake", "af_heart"} <= set(voices)
    assert voices.count("af_heart") == 1
    assert not {"evil", "bad_shape", "garbage", "liar_npy", "bomb_a", "liar_b", "too_many_rows"} & set(voices)
    assert ("zf_real" in voices) == HF_PT.is_file()
    assert not (voices_dir / "PWNED.txt").exists()


@pytest.mark.parametrize("voice", ["af_custom", "bm_extra", "xm_fake"] + (["zf_real"] if HF_PT.is_file() else []))
def test_synthesize_extra_voice(base_url, voice):
    status, ctype, body = request(base_url + "/synthesize", {"text": "Custom voice test.", "voice": voice, "speed": 1.0})
    assert status == 200 and body[:4] == b"RIFF" and len(body) > 10_000


def test_builtin_wins_on_clash(base_url):
    # The bundle's af_heart is all zeros; the real one must still produce audible speech.
    body = request(base_url + "/synthesize", {"text": "Hello there.", "voice": "af_heart", "speed": 1.0})[2]
    assert np.abs(np.frombuffer(body[44:], "<i2")).max() > 1000


def test_oversized_voice_files_rejected_fast(tmp_path):
    for stem in write_oversized_voices(tmp_path)[:1] + ["bomb", "liar", "too_many_rows"]:
        path = next(tmp_path.glob(stem + ".*"))
        t = time.perf_counter()
        with pytest.raises(ValueError, match="too large|expected shape"):
            tts_sidecar.load_voice_file(path)
        assert time.perf_counter() - t < 1.0, path.name
    huge_pt = np.zeros((3000, 1, 256), np.float32)  # 3 MB tensor with > 1024 rows
    fake_torch_save(tmp_path / "huge.pt", huge_pt)
    with pytest.raises(ValueError, match="expected shape"):
        tts_sidecar.load_voice_file(tmp_path / "huge.pt")
    np.save(tmp_path / "ok.npy", np.ones((510, 1, 256), np.float32))
    np.savez_compressed(tmp_path / "ok.npz", ok_a=np.ones((510, 1, 256), np.float32))
    assert tts_sidecar.load_voice_file(tmp_path / "ok.npy")["ok"].shape == (510, 1, 256)
    assert list(tts_sidecar.load_voice_file(tmp_path / "ok.npz")) == ["ok_a"]


def test_read_pt_roundtrip_and_rejects_malicious(tmp_path):
    arr = np.random.default_rng(0).standard_normal((510, 1, 256)).astype(np.float32)
    fake_torch_save(tmp_path / "v.pt", arr)
    assert np.array_equal(tts_sidecar.read_pt(tmp_path / "v.pt"), arr)
    write_evil_pt(tmp_path / "evil.pt", tmp_path / "PWNED.txt")
    with pytest.raises(pickle.UnpicklingError, match="forbidden global"):
        tts_sidecar.read_pt(tmp_path / "evil.pt")
    assert not (tmp_path / "PWNED.txt").exists()
    # Sanity check that the fixture is really malicious: plain pickle would run the (harmless) payload.
    pickle.loads(zipfile.ZipFile(tmp_path / "evil.pt").read("evil/data.pkl"))
    assert (tmp_path / "PWNED.txt").exists()
    if HF_PT.is_file():
        assert tts_sidecar.read_pt(HF_PT).shape == (510, 1, 256)


def test_read_pt_rejects_huge_byteorder(tmp_path):
    # 1 MB of padding that .strip() would reduce to b"little": only the size gate can reject it.
    fake_torch_save(tmp_path / "v.pt", np.ones((510, 1, 256), np.float32), byteorder=b"little" + b" " * (1 << 20))
    with pytest.raises(ValueError, match="byteorder"):
        tts_sidecar.load_voice_file(tmp_path / "v.pt")


def rewrite_zip(path, drop=(), add=None):
    with zipfile.ZipFile(path) as z:
        items = {n: z.read(n) for n in z.namelist() if n not in drop}
    items.update(add or {})
    with zipfile.ZipFile(path, "w") as z:
        for name, data in items.items():
            z.writestr(name, data)


@pytest.mark.parametrize("mutate,error,match", [
    (lambda p: p.write_bytes(b"<!DOCTYPE html>"), zipfile.BadZipFile, None),
    (lambda p: rewrite_zip(p, drop=["archive/data.pkl"]), ValueError, "not a torch zip"),
    (lambda p: rewrite_zip(p, add={"other/data.pkl": b"x"}), ValueError, "not a torch zip"),
    (lambda p: rewrite_zip(p, add={"archive/data.pkl": b"x" * (65 * 1024)}), ValueError, "data.pkl too large"),
    (lambda p: rewrite_zip(p, add={"archive/byteorder": b"big"}), ValueError, "little-endian"),
    (lambda p: rewrite_zip(p, drop=["archive/data/0"]), ValueError, "missing or wrong size"),
    (lambda p: rewrite_zip(p, add={"archive/data/0": b"\0" * 100}), ValueError, "missing or wrong size"),
], ids=["not-zip", "no-pkl", "two-pkl", "huge-pkl", "big-endian", "no-data", "short-data"])
def test_read_pt_rejects_bad_zips(tmp_path, mutate, error, match):
    path = tmp_path / "v.pt"
    fake_torch_save(path, np.ones((510, 1, 256), np.float32))
    mutate(path)
    with pytest.raises(error, match=match):
        tts_sidecar.read_pt(path)


class StubKokoro:
    def create(self, text, voice, speed, lang):
        return np.zeros(2400, np.float32), 24000


@pytest.fixture
def stub_server(tmp_path, monkeypatch):
    """In-process sidecar with a stub base model and a pack whose model never loads; needs no model files."""
    import kokoro_onnx
    loads = []

    def broken_kokoro(model, voices, vocab_config=None):
        loads.append(model)
        raise RuntimeError("truncated model")

    monkeypatch.setattr(kokoro_onnx, "Kokoro", broken_kokoro)
    style = np.ones((510, 1, 256), np.float32)
    model = tmp_path / "half.onnx"
    model.write_bytes(b"half")
    voices = {"af_base": tts_sidecar.Voice(style, None, "en-us", False, "test"),
              "pk_voice": tts_sidecar.Voice(style, "pk", "de", False, "test")}
    handler = tts_sidecar.make_handler(voices, tts_sidecar.kokoro_synth(StubKokoro(), {"pk": {"model": model, "vocab": None}}, "unused"))
    httpd = tts_sidecar.Server(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}", loads, model
    httpd.shutdown()
    httpd.server_close()


def test_broken_pack_model_is_not_retried_until_it_changes(stub_server):
    url, loads, model = stub_server
    for _ in range(3):
        assert synth(url, "pk_voice")[0] == 500
    assert len(loads) == 1
    assert synth(url, "af_base")[0] == 200  # default voices keep working
    model.write_bytes(b"now the complete file")  # e.g. the pack was downloaded again
    assert synth(url, "pk_voice")[0] == 500
    assert len(loads) == 2


def raw_status(url, request):
    port = int(url.rsplit(":", 1)[1])
    with socket.create_connection(("127.0.0.1", port), timeout=10) as s:
        s.sendall(request.replace(b"PORT", str(port).encode()))
        return int(s.recv(65536).split(b" ", 2)[1])


POST = b"POST /synthesize HTTP/1.1\r\nHost: 127.0.0.1:PORT\r\nContent-Type: application/json\r\n"


@pytest.mark.parametrize("request_bytes,status", [
    (POST + b"Content-Length: 70000\r\n\r\n", 413),
    (POST + b"Content-Length: abc\r\n\r\n", 400),
    (POST + b"Content-Length: -5\r\n\r\n", 400),
    (POST + b"\r\n", 400),
    (b"GET /health HTTP/1.0\r\n\r\n", 403),  # no Host header
    (b"POST /synthesize HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}", 403),
], ids=["too-large", "bad-length", "negative-length", "no-length", "get-no-host", "post-no-host"])
def test_http_edge_cases(stub_server, request_bytes, status):
    assert raw_status(stub_server[0], request_bytes) == status


def test_port_is_exclusive_and_reads_time_out(stub_server):
    port = int(stub_server[0].rsplit(":", 1)[1])
    s = socket.socket()
    try:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        with pytest.raises(OSError):
            s.bind(("127.0.0.1", port))
    finally:
        s.close()
    assert tts_sidecar.make_handler({}, None).timeout == 30


def test_pack_model_loads_lazily_once(server):
    url, log = server
    assert "loading pack model" not in log.read_text()  # listed at startup, but no pack model loaded yet
    for _ in range(2):
        status, headers, body = synth(url, "thorsten", "Guten Tag, wie geht es dir?")
        assert status == 200 and body[:4] == b"RIFF" and headers["X-TTS-Model"] == "de-test"
        assert headers.get("X-TTS-Fallback") is None
    assert log.read_text().count("loading pack model de-test") == 1


def test_voice_details_and_precedence(server):
    url, log = server
    data = json.loads(request(url + "/voices")[2])
    details = {d["id"]: d for d in data["details"]}
    assert data["voices"] == sorted(details)
    assert details["af_heart"] == {"id": "af_heart", "pack": None, "language": "en-us", "fallback": False}
    assert details["bf_emma"]["language"] == "en-gb"
    assert details["thorsten"] == {"id": "thorsten", "pack": "de-test", "language": "de", "fallback": False}
    assert details["shared"]["pack"] is None  # --voices-dir beats packs
    assert details["both"]["pack"] == "aa-first"  # packs: alphabetical by pack id
    assert details["xx_test"] == {"id": "xx_test", "pack": None, "language": "en-us", "fallback": True}
    assert details["af_custom"]["fallback"] is False
    assert not {"broken_a", "broken_b", "broken_c", "broken_d"} & set(details)
    text = log.read_text()
    for pack in ("bad-lang", "bad-model", "bad-escape", "bad-json", "no-pack-json", "bad-voices"):
        assert f"warning: skipping pack {pack}:" in text
    assert "warning: skipping voice file martin-v1.1.npy in pack de-test:" in text
    assert "warning: skipping voice file page.pt in pack de-test:" in text
    assert "martin-v1.1" not in details and "page" not in details
    assert "voice 'both' from pack de-test ignored" in text


def test_synth_headers_for_precedence_and_fallback(server):
    url, _ = server
    _, h, _ = synth(url, "both")  # also exercises a pack with its own vocab.json
    assert h["X-TTS-Model"] == "aa-first"
    _, h, _ = synth(url, "shared")
    assert h["X-TTS-Model"] == "base" and h["X-TTS-Fallback"] == "1"  # 's' is no base language letter
    _, h, _ = synth(url, "af_custom")
    assert h["X-TTS-Model"] == "base" and h.get("X-TTS-Fallback") is None
    status, h, body = synth(url, "xx_test")
    assert status == 200 and body[:4] == b"RIFF"
    assert h["X-TTS-Model"] == "base" and h["X-TTS-Fallback"] == "1"


def test_only_one_pack_model_cached(server):
    url, log = server
    before = log.read_text()
    for voice in ("thorsten", "both", "thorsten"):
        assert synth(url, voice)[0] == 200
    new = log.read_text()[len(before):]
    info = [ln for ln in new.splitlines() if "pack model" in ln]
    # Each switch unloads the previous pack model before loading the next one.
    assert len(info) == 6 and all("unloading" in a and "loading pack model" in b for a, b in zip(info[::2], info[1::2]))


BODY = {"text": "Hi.", "voice": "af_heart", "speed": 1.0}


@pytest.mark.parametrize("ctype", ["text/plain", "application/x-www-form-urlencoded", ""])
def test_rejects_wrong_content_type(base_url, ctype):
    assert request(base_url + "/synthesize", BODY, headers={"Content-Type": ctype})[0] == 415


def test_accepts_json_with_charset(base_url):
    status, ctype, body = request(base_url + "/synthesize", BODY, headers={"Content-Type": "application/json; charset=utf-8"})
    assert status == 200 and body[:4] == b"RIFF"


@pytest.mark.parametrize("path,body", [("/health", None), ("/voices", None), ("/synthesize", BODY)])
def test_rejects_foreign_host(base_url, path, body):
    port = base_url.rsplit(":", 1)[1]
    for host in ("evil.example:" + port, "127.0.0.1:1", "localhost"):
        assert request(base_url + path, body, headers={"Host": host})[0] == 403
    assert request(base_url + path, body, headers={"Host": "localhost:" + port})[0] == 200


REAL_PACKS = HERE / "models" / "packs"  # optional real fine-tunes, see README


@pytest.mark.skipif(not (REAL_PACKS / "de-martin" / "pack.json").is_file(), reason="no real German pack")
def test_real_german_pack():
    proc, url = start_server("--packs-dir", str(REAL_PACKS))
    try:
        t = time.perf_counter()
        status, h, body = synth(url, "martin", "Guten Tag! Das ist ein Test der deutschen Stimme.")
        print(f"de-martin first synth incl. model load: {time.perf_counter() - t:.2f}s")
        assert status == 200 and body[:4] == b"RIFF" and h["X-TTS-Model"] == "de-martin"
        assert len(body) > 24000 * 2 and np.abs(np.frombuffer(body[44:], "<i2")).max() > 1000  # >1 s, audible
        (HERE / "models" / "de-martin-sample.wav").write_bytes(body)
    finally:
        stop_server(proc)


def test_missing_model_exits_nonzero():
    r = subprocess.run(command("--port", "0", "--model", "nope.onnx", "--voices", "nope.bin"),
                       capture_output=True, text=True, timeout=60)
    assert r.returncode != 0 and "not found" in r.stderr


# ---------- Kartoffel TinyVoca engine ----------

import tinyvoca  # noqa: E402
from dizione import symbols  # noqa: E402


def test_long_digit_runs_are_read_digit_by_digit_and_fast():
    from dizione import normalize

    n = normalize.Normalizer(lambda w: True)
    t = time.perf_counter()
    out = n.normalize("Nummer " + "9" * 1900)
    assert time.perf_counter() - t < 0.5 and out.count("neun") == 1900
    assert n.normalize("1234567890123456") == " ".join(n.normalize(d) for d in "1234567890123456")  # 16 digits
    assert n.normalize("Am 3. Mai") == "Am dritten Mai"  # ordinary numbers are unchanged


def test_list_numbers_become_adverbs():
    from dizione import normalize

    n = normalize.Normalizer(lambda w: True)
    assert n.normalize("1) Öffne die Datei.") == "Erstens, Öffne die Datei."
    assert n.normalize("  10) Fertig.") == "Zehntens, Fertig."
    assert n.normalize("12) Weiter.") == "zwölf, Weiter."  # beyond ten: the plain number
    assert n.normalize("Punkt 1) ist wichtig.") == "Punkt eins) ist wichtig."  # only at the start of the text


def test_engine_args():
    legacy = tts_sidecar.parse_args(["--port", "0", "--model", "m.onnx", "--voices", "v.bin"])
    assert legacy.engine == "kokoro" and legacy.model == "m.onnx"
    tv = tts_sidecar.parse_args(["--port", "0", "--engine", "tinyvoca", "--tinyvoca-dir", "d"])
    assert tv.engine == "tinyvoca" and tv.tinyvoca_dir == "d"
    for bad in (["--port", "0"], ["--port", "0", "--model", "m.onnx"], ["--port", "0", "--engine", "tinyvoca"],
                ["--port", "0", "--engine", "piper", "--model", "m", "--voices", "v"]):
        with pytest.raises(SystemExit):
            tts_sidecar.parse_args(bad)


def word(n, phone="a"):
    return [(phone, 0)] * n


def flat_words(chunks):
    return [w for c in chunks for punct, value in c if not punct for w in value]


def test_chunks_break_at_sentences_and_fit_the_budget():
    sentence = [(False, [word(5), word(6)]), (True, ","), (False, [word(4)]), (True, ".")]
    pieces = sentence * 40 + [(True, "!")]
    chunks = tinyvoca.chunk_pieces(pieces, 60)
    assert len(chunks) > 1
    for c in chunks:
        assert len(symbols.tokenize(c).ids) <= 60
        assert c[-1] in ((True, "."), (True, "!"))  # every break is at a sentence end
    assert flat_words(chunks) == flat_words([pieces])


def test_overlong_sentence_and_word_are_split():
    long_clause = [(False, [word(7)] * 30)]  # one clause of 240 tokens, no punctuation
    giant = [(False, [word(500, "t")])]  # one "word" longer than any chunk
    for pieces in (long_clause, giant, long_clause + [(True, ";")] + giant):
        chunks = tinyvoca.chunk_pieces(pieces, 64)
        assert all(len(symbols.tokenize(c).ids) <= 64 for c in chunks)
        phones = sum(len(w) for w in flat_words(chunks))
        assert phones == sum(len(w) for w in flat_words([pieces]))


def test_punctuation_only_gives_no_chunks():
    assert tinyvoca.chunk_pieces([(True, "."), (True, "!")], 300) == []
    assert tinyvoca.chunk_pieces([], 300) == []


def test_token_budget_follows_speed():
    assert tinyvoca.token_budget(1.0) == 300
    assert tinyvoca.token_budget(0.5) == 150 and tinyvoca.token_budget(2.0) == tinyvoca.MAX_TOKENS


def test_voice_list():
    assert len(tinyvoca.VOICES) == 74 and len(set(tinyvoca.VOICES)) == 74
    assert tinyvoca.VOICES.index("f32") == 25 and tinyvoca.VOICES.index("m10") == 33
    assert tinyvoca.VOICES[26] == "m02" and tinyvoca.VOICES[51] == "s01" and tinyvoca.VOICES[-1] == "s23"


def test_nothing_to_pronounce_is_a_text_error():
    tv = object.__new__(tinyvoca.TinyVoca)  # no model files: phonemizer stub that finds no words
    tv.phonemizer = types.SimpleNamespace(pieces=lambda text: [(True, "."), (True, "?")])
    with pytest.raises(tinyvoca.TextError):
        tv.synthesize("...?", 33)


@pytest.fixture
def stub_tinyvoca_server():
    def synth(text, v, speed):
        if not any(c.isalnum() for c in text):
            raise tinyvoca.TextError("the text has nothing to pronounce")
        return np.zeros(2400, np.float32), 24000, "tinyvoca"

    voices = {vid: tts_sidecar.Voice(i, None, "de", False, "tinyvoca") for i, vid in enumerate(tinyvoca.VOICES)}
    httpd = tts_sidecar.Server(("127.0.0.1", 0), tts_sidecar.make_handler(voices, synth))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()
    httpd.server_close()


def test_tinyvoca_http_contract(stub_tinyvoca_server):
    url = stub_tinyvoca_server
    data = json.loads(request(url + "/voices")[2])
    assert data["voices"] == sorted(tinyvoca.VOICES)
    assert data["details"][0] == {"id": "f01", "pack": None, "language": "de", "fallback": False}
    status, h, body = synth(url, "m10", "Guten Tag.")
    assert status == 200 and body[:4] == b"RIFF" and h["X-TTS-Model"] == "tinyvoca" and h.get("X-TTS-Fallback") is None
    assert synth(url, "m10", "... !")[0] == 422
    assert synth(url, "af_heart")[0] == 422  # not a TinyVoca voice
    assert synth(url, "m10", "x" * 2001)[0] == 422
    assert request(url + "/synthesize", {"text": "Hallo", "voice": "m10", "speed": 3})[0] == 422


def test_tinyvoca_missing_files_exits_nonzero(tmp_path):
    (tmp_path / "vocoder.onnx").write_bytes(b"x")
    r = subprocess.run(command("--port", "0", "--engine", "tinyvoca", "--tinyvoca-dir", str(tmp_path)),
                       capture_output=True, text=True, timeout=60)
    assert r.returncode != 0 and "missing" in r.stderr and "lexicon.tsv" in r.stderr


TINYVOCA_DIR = os.environ.get("TALKERBOX_TINYVOCA_DIR")  # folder with tinyvoca.FILES, see README


@pytest.mark.skipif(not TINYVOCA_DIR, reason="TALKERBOX_TINYVOCA_DIR not set")
def test_real_tinyvoca():
    proc = subprocess.Popen(command("--port", "0", "--engine", "tinyvoca", "--tinyvoca-dir", TINYVOCA_DIR),
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    line = proc.stdout.readline().strip()
    assert line.startswith("READY port="), f"unexpected startup line: {line!r}"
    url = f"http://127.0.0.1:{line.split('=')[1]}"
    try:
        assert len(json.loads(request(url + "/voices")[2])["voices"]) == 74
        t = time.perf_counter()
        status, h, body = synth(url, "m10", "Guten Tag! Das ist ein Test der deutschen Stimme.")
        print(f"tinyvoca first synth: {time.perf_counter() - t:.2f}s")
        assert status == 200 and body[:4] == b"RIFF" and h["X-TTS-Model"] == "tinyvoca"
        assert int.from_bytes(body[24:28], "little") == 24000
        pcm = np.frombuffer(body[44:], "<i2")
        assert len(pcm) > 24000 and np.abs(pcm).max() > 1000  # > 1 s, audible
        assert synth(url, "m10", " ... ?! ")[0] == 422
        # Far over the model's 512-token / 3000-frame limits: split into chunks, at the slowest speed too.
        long = "Am 3. Oktober 2024 um 14:30 Uhr kostete das Buch 12,50 €, also ca. 15 % weniger. " * 22
        status, _, body = request(url + "/synthesize", {"text": long[:2000], "voice": "f01", "speed": 0.5})
        assert status == 200 and len(body) > 24000 * 2 * 60  # well over a minute of audio
    finally:
        stop_server(proc)


@pytest.fixture
def emotion_server(tmp_path):
    """In-process sidecar whose /emotion uses an Encoder on an empty folder, then on fake files."""
    import emotion

    enc = emotion.Encoder(tmp_path)
    httpd = tts_sidecar.Server(("127.0.0.1", 0), tts_sidecar.make_handler({}, None, enc))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}/emotion", enc
    httpd.shutdown()
    httpd.server_close()


def test_emotion_http_contract(emotion_server, monkeypatch):
    url, enc = emotion_server
    assert request(url, {"text": "Hallo"})[0] == 503  # files not downloaded (yet)
    for bad in ({}, {"text": ""}, {"text": 5}, {"text": "x" * 2001}, ["Hallo"]):
        assert request(url, bad)[0] == 422, bad
    for f in ("config.json", "tokenizer.json", "model_quantized.onnx"):
        (enc.dir / f).write_text("{}")
    loads = []

    def broken():
        loads.append(1)
        raise ValueError("unexpected labels []")

    monkeypatch.setattr(enc, "_load", broken)
    assert request(url, {"text": "Hallo"})[0] == 500
    assert request(url, {"text": "Hallo"})[0] == 500
    assert len(loads) == 1, "a broken file is not reloaded until it changes"

    class Tok:
        def encode(self, text):
            return types.SimpleNamespace(ids=[1, 2, 3], attention_mask=[1, 1, 1])

    class Sess:
        def run(self, _, feed):
            assert feed["input_ids"].shape == (1, 3) and "token_type_ids" not in feed
            return [np.array([[0.0, 0.0, 0.0, 5.0, 0.0, 0.0, 0.0]], np.float32)]

    labels = ["anger", "disgust", "fear", "joy", "neutral", "sadness", "surprise"]
    monkeypatch.setattr(enc, "_load", lambda: (labels, Tok(), Sess(), {"input_ids", "attention_mask"}))
    (enc.dir / "model_quantized.onnx").write_text("{ }")  # downloaded again: loads anew
    status, _, body = request(url, {"text": "Das ist schön!"})
    probs = json.loads(body)["probs"]
    assert status == 200 and set(probs) == set(labels) and max(probs, key=probs.get) == "joy"
    assert abs(sum(probs.values()) - 1) < 1e-3
    (enc.dir / "tokenizer.json").unlink()  # removed in the app: unloaded, not installed
    assert request(url, {"text": "Hallo"})[0] == 503 and enc.model is None


def test_emotion_model_is_unloaded_when_idle(tmp_path, monkeypatch):
    import emotion

    enc = emotion.Encoder(tmp_path, idle_s=0.6)
    for f in emotion.FILES:
        (tmp_path / f).write_text("{}")

    class Tok:
        def encode(self, text):
            return types.SimpleNamespace(ids=[1], attention_mask=[1])

    class Sess:
        def run(self, _, feed):
            return [np.zeros((1, 7), np.float32)]

    loads = []
    labels = sorted(emotion.LABELS)
    monkeypatch.setattr(enc, "_load", lambda: loads.append(1) or (labels, Tok(), Sess(), {"input_ids"}))
    enc.classify("a")
    time.sleep(0.25)
    enc.classify("b")  # used again: the idle time starts anew
    time.sleep(0.25)
    assert enc.model is not None and len(loads) == 1
    time.sleep(1.0)
    assert enc.model is None, "unloaded after the idle time"
    enc.classify("c")
    assert len(loads) == 2, "the next request loads it again"
    enc.timer.cancel()


def test_emotion_needs_an_encoder_and_is_optional():
    a = tts_sidecar.parse_args(["--port", "0", "--engine", "tinyvoca", "--tinyvoca-dir", "d", "--emotion-dir", "e"])
    assert a.emotion_dir == "e"
    assert tts_sidecar.parse_args(["--port", "0", "--model", "m", "--voices", "v"]).emotion_dir is None


EMOTION_DIR = os.environ.get("TALKERBOX_EMOTION_DIR")  # folder with emotion.FILES, see README


@pytest.mark.skipif(not EMOTION_DIR, reason="TALKERBOX_EMOTION_DIR not set")
def test_real_emotion_model():
    proc, url = start_server("--emotion-dir", EMOTION_DIR)
    try:
        cases = {"Ich freue mich riesig, dass du da bist!": "joy", "Das macht mich so wütend, immer dasselbe!": "anger",
                 "Leider ist mein Hund gestern gestorben.": "sadness", "Der Zug fährt um acht Uhr.": "neutral"}
        for text, want in cases.items():
            t = time.perf_counter()
            status, _, body = request(url + "/emotion", {"text": text})
            probs = json.loads(body)["probs"]
            print(f"{max(probs, key=probs.get)} {max(probs.values()):.2f} {(time.perf_counter() - t) * 1000:.0f} ms  {text}")
            assert status == 200 and max(probs, key=probs.get) == want
    finally:
        stop_server(proc)
