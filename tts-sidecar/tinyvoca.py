"""Kartoffel-TinyVoca-v0.1 German TTS on onnxruntime + numpy (no torch).

Model: https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1 by SebastianBodza, CC-BY-4.0. The three ONNX files
are Talkerbox's conversion of its weights: acoustic_encoder.onnx and acoustic_decoder.onnx were exported from
model.safetensors, and vocoder.onnx is the repository's onnx/vocoder.onnx with the sine-phase CumSum computed in
float64 (the float32 original drifts on long input). Text front-end: the vendored `dizione` package (see its NOTICE.md).

Pipeline: dizione (text -> token ids + stress) -> acoustic_encoder -> numpy length regulator (durations / speed)
-> acoustic_decoder (mel, f0, voicing) -> vocoder -> 24 kHz wave, peak-normalised to 0.92.
"""

import math
from pathlib import Path

import numpy as np

import dizione
from dizione import symbols

SAMPLE_RATE = 24000
MAX_TOKENS, MAX_FRAMES = 512, 3000  # the model rejects longer input (config.json of the model)
# Observed: about 7 frames per token at speed 1. The margin keeps a chunk under MAX_FRAMES; a chunk that still
# overflows is split again (see TinyVoca._speak).
FRAMES_PER_TOKEN = 10
GAP_SECONDS = 0.12  # silence between chunks of one request

# Every file the engine needs, all in one folder: the three ONNX graphs and dizione's built data.
FILES = ("acoustic_encoder.onnx", "acoustic_decoder.onnx", "vocoder.onnx",
         "lexicon.tsv", "case_lexicon.tsv", "g2p.npz", "g2p.json")

# Speaker ids are the indices into this list (from the model's config). The f/m/s letters are the model's own labels and
# do not match what is heard; the app shows kinds assigned by listening (TINYVOCA_TRAITS in app/src/lib/voices.ts).
VOICES = (tuple(f"f{n:02d}" for n in (1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 24, 25, 26, 27, 28,
                                       29, 30, 31, 32))
          + tuple(f"m{n:02d}" for n in (2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 21, 22, 24, 25, 26, 27,
                                         29, 30, 32))
          + tuple(f"s{n:02d}" for n in range(1, 24)))
SENTENCE_END = frozenset(".?!…")


class TextError(ValueError):
    """The text cannot be spoken (e.g. nothing pronounceable): a client error, not a synthesis failure."""


class FramesError(ValueError):
    """An utterance is longer than MAX_FRAMES; the caller splits it further."""


def cost(pieces):
    """Upper bound of the tokens dizione's tokenize() makes from pieces (without BOS/EOS): punctuation is one token,
    each word its phones plus one separator."""
    return sum(1 if punct else sum(len(w) + 1 for w in value) for punct, value in pieces)


def split_words(words, budget):
    """Word list -> word lists that each cost at most budget; a single overlong word is cut into phone slices."""
    out, cur, size = [], [], 0
    for word in words:
        for part in (word[i:i + budget - 1] for i in range(0, len(word), budget - 1)):
            if cur and size + len(part) + 1 > budget:
                out.append(cur)
                cur, size = [], 0
            cur.append(part)
            size += len(part) + 1
    if cur:
        out.append(cur)
    return out


def chunk_pieces(pieces, budget):
    """Group dizione pieces [(is_punctuation, value), ...] into chunks of at most `budget` tokens (BOS/EOS included).

    Chunks break after a sentence end where possible, else after any punctuation, else between words. Chunks
    without anything to pronounce are dropped.
    """
    room = budget - 2  # BOS + EOS
    sentences, cur = [], []
    for p in pieces:
        cur.append(p)
        if p[0] and p[1] in SENTENCE_END:
            sentences.append(cur)
            cur = []
    if cur:
        sentences.append(cur)
    units = []
    for s in sentences:
        if cost(s) <= room:
            units.append(s)
            continue
        for punct, value in s:  # too long: clause by clause (the greedy merge below re-joins small ones)
            if punct or cost([(punct, value)]) <= room:
                units.append([(punct, value)])
            else:
                units.extend([(False, words)] for words in split_words(value, room))
    chunks, cur, size = [], [], 0
    for u in units:
        c = cost(u)
        if cur and size + c > room:
            chunks.append(cur)
            cur, size = [], 0
        cur.extend(u)
        size += c
    if cur:
        chunks.append(cur)
    return [c for c in chunks if any(not punct for punct, _ in c)]


def token_budget(speed):
    """Tokens per chunk so that its frames (which grow as speed drops) stay under MAX_FRAMES."""
    return max(32, min(MAX_TOKENS, int(MAX_FRAMES * speed / FRAMES_PER_TOKEN)))


class TinyVoca:
    """Loads the engine from one folder holding FILES. Not thread-safe: the sidecar serialises calls."""

    def __init__(self, directory, threads=0):
        import onnxruntime as ort

        d = Path(directory)
        missing = [f for f in FILES if not (d / f).is_file()]
        if missing:
            raise FileNotFoundError(f"missing in {d}: {', '.join(missing)}")
        self.phonemizer = dizione.Phonemizer(directory=d)  # parses lexicon.tsv (~700k words, ~0.4 s, ~180 MB)
        self.phone_mask = np.array([s in symbols.PHONE_SET or s == symbols.UNK for s in symbols.SYMBOLS])
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads  # 0 = onnxruntime's default (all cores)
        so.inter_op_num_threads = 1

        def load(name):
            return ort.InferenceSession(str(d / name), so, providers=["CPUExecutionProvider"])

        self.enc, self.dec, self.voc = load("acoustic_encoder.onnx"), load("acoustic_decoder.onnx"), load("vocoder.onnx")

    def _utterance(self, ph, speaker, speed, rng):
        """One token sequence -> wave (the upstream wrapper's synthesize path)."""
        tokens = np.array([ph.ids], dtype=np.int64)
        stress = np.array([ph.stress], dtype=np.int64)
        hidden, logits = self.enc.run(None, {"tokens": tokens, "stress": stress, "speaker": speaker})
        frames = np.maximum(np.round(np.expm1(np.clip(logits[0, :, 0], 0, math.log1p(400))) / speed).astype(np.int64), 1)
        dur = np.where(self.phone_mask[tokens[0]] | (logits[0, :, 1] > 0), frames, 0)
        ends = np.cumsum(dur)
        if ends[-1] > MAX_FRAMES:
            raise FramesError(f"utterance has {int(ends[-1])} frames (limit {MAX_FRAMES})")
        if ends[-1] < 1:
            raise TextError("the text has nothing to pronounce")
        frame = np.arange(int(ends[-1]))
        index = np.minimum(np.searchsorted(ends, frame, side="right"), len(dur) - 1)
        owned = np.maximum(dur[index], 1).astype(np.float32)
        rel = ((frame - (ends[index] - dur[index])).astype(np.float32) + 0.5) / owned
        feats = np.stack([rel, 1 - rel, np.log1p(owned) / 4], -1)[None].astype(np.float32)
        z = rng.standard_normal((1, 8, len(frame)), dtype=np.float32)  # postnet noise
        mel, f0, uv = self.dec.run(None, {"expanded": hidden[:, index], "features": feats, "speaker": speaker, "z": z})
        wav = self.voc.run(None, {"mel": mel, "f0": f0, "uv": uv})[0][0]
        peak = float(np.abs(wav).max())
        return wav * (0.92 / peak) if peak > 1e-6 else wav

    def _speak(self, pieces, speaker, speed, rng, budget):
        out = []
        for chunk in chunk_pieces(pieces, budget):
            ph = symbols.tokenize(chunk)
            if len(ph.ids) > MAX_TOKENS:  # cost() is an upper bound, so this cannot happen
                raise RuntimeError(f"chunk of {len(ph.ids)} tokens exceeds {MAX_TOKENS}")
            try:
                out.append(self._utterance(ph, speaker, speed, rng))
            except FramesError:
                if budget <= 32:
                    raise
                out.extend(self._speak(chunk, speaker, speed, rng, budget // 2))
        return out

    def synthesize(self, text, speaker, speed=1.0, seed=None):
        """German text -> (float32 samples, SAMPLE_RATE). Long text is split into chunks the model accepts."""
        parts = self._speak(self.phonemizer.pieces(text), np.array([speaker], dtype=np.int64), speed,
                            np.random.default_rng(seed), token_budget(speed))
        if not parts:
            raise TextError("the text has nothing to pronounce")
        gap = np.zeros(int(SAMPLE_RATE * GAP_SECONDS), np.float32)
        joined = [p for part in parts for p in (gap, part)][1:]
        return np.concatenate(joined).astype(np.float32), SAMPLE_RATE
