"""Mood of a sentence for the talking avatar: multilingual-basic-emotions-base (Apache-2.0) as int8 ONNX.

The app downloads config.json, tokenizer.json and model_quantized.onnx into one folder and passes it as
--emotion-dir. The model loads on the first request (about 1 s, 700 MB of memory) and is unloaded again after a minute
without requests (or by a request after the files were deleted).
"""

import json
import os
import sys
import threading
import time
from pathlib import Path

import numpy as np

FILES = ("config.json", "tokenizer.json", "model_quantized.onnx")
LABELS = {"anger", "disgust", "fear", "joy", "neutral", "sadness", "surprise"}
MAX_TOKENS = 128  # a spoken sentence; longer text is cut
IDLE_S = 60  # unload the model after this long without a request (the next one reloads it)


class NotInstalled(Exception):
    pass


class Encoder:
    def __init__(self, directory, idle_s=IDLE_S):
        self.dir = Path(directory)
        self.lock = threading.Lock()  # own lock: classifying never waits for a synthesis
        self.model = None
        self.failed = None  # (model file signature, error): a broken file is not reloaded on every sentence
        self.idle_s = idle_s
        self.used = 0.0  # time.monotonic() of the last request
        self.timer = None

    def _arm(self, delay):
        self.timer = threading.Timer(delay, self._unload_if_idle)
        self.timer.daemon = True
        self.timer.start()

    def _unload_if_idle(self):
        with self.lock:
            if self.model is None:
                return
            left = self.idle_s - (time.monotonic() - self.used)
            if left > 0.001:  # a timer can fire a little early, or a request came in: wait for the rest
                self._arm(left)
                return
            self.model = None
            sys.stderr.write("info: unloaded the idle emotion model\n")

    def _load(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        cfg = json.loads((self.dir / "config.json").read_text(encoding="utf-8"))
        id2label = cfg.get("id2label")
        labels = [id2label.get(str(i)) for i in range(len(id2label))] if isinstance(id2label, dict) else []
        if set(labels) != LABELS or len(labels) != len(LABELS):
            raise ValueError(f"unexpected labels {labels}")
        tok = Tokenizer.from_file(str(self.dir / "tokenizer.json"))
        tok.enable_truncation(MAX_TOKENS)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2  # leaves the other cores to the speech synthesis running at the same time
        sess = ort.InferenceSession(str(self.dir / "model_quantized.onnx"), opts, providers=["CPUExecutionProvider"])
        sys.stderr.write("info: loaded the emotion model\n")
        return labels, tok, sess, {i.name for i in sess.get_inputs()}

    def classify(self, text):
        """{label: probability} for one text. Raises NotInstalled when the files are missing."""
        with self.lock:
            self.used = time.monotonic()
            if self.timer is not None:
                self.timer.cancel()
            self._arm(self.idle_s)
            paths = [self.dir / f for f in FILES]
            if not all(p.is_file() for p in paths):
                self.model = None
                raise NotInstalled("the emotion model is not installed")
            st = os.stat(paths[2])
            sig = (st.st_size, st.st_mtime_ns)
            if self.model is None:
                if self.failed and self.failed[0] == sig:
                    raise RuntimeError(f"the emotion model failed to load earlier: {self.failed[1]}")
                try:
                    self.model = self._load()
                except Exception as e:
                    self.failed = (sig, e)
                    raise
                self.failed = None
            labels, tok, sess, inputs = self.model
            enc = tok.encode(text)
            feed = {"input_ids": np.array([enc.ids], np.int64), "attention_mask": np.array([enc.attention_mask], np.int64)}
            if "token_type_ids" in inputs:
                feed["token_type_ids"] = np.zeros_like(feed["input_ids"])
            logits = sess.run(None, feed)[0][0].astype(np.float64)
        p = np.exp(logits - logits.max())
        p /= p.sum()
        return {label: round(float(x), 4) for label, x in zip(labels, p)}
