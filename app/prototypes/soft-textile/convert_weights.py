"""Turns a NeDO checkpoint into the flat file the page loads.

    python -I convert_weights.py path/to/checkpoint.pt

Writes weights/nedo.bin next to this script: every tensor as little-endian float32, in the order of LAYERS in network.ts.
"""
import sys
from pathlib import Path

import torch

LAYERS = [
    ("input_encoder.0", 96, 9), ("input_encoder.2", 96, 96),
    ("blocks.0.norm1", 96, None), ("blocks.0.projection", 96, 96),
    ("blocks.0.norm2", 96, None), ("blocks.0.mlp.0", 384, 96), ("blocks.0.mlp.2", 96, 384),
    ("output_norm", 96, None),
    ("direction_head.0", 96, 96), ("direction_head.2", 3, 96),
    ("scale_head.0", 96, 96), ("scale_head.2", 3, 96),
]

if len(sys.argv) != 2:
    sys.exit(__doc__)
network = dict(torch.load(sys.argv[1], map_location="cpu", weights_only=True)["network"])
parts = []
for name, rows, columns in LAYERS:
    for key, shape in ((f"{name}.weight", (rows, columns) if columns else (rows,)), (f"{name}.bias", (rows,))):
        tensor = network.pop(key)
        if tuple(tensor.shape) != shape:
            sys.exit(f"{key} is {tuple(tensor.shape)}, expected {shape}: not the width 96, depth 1 network")
        if not tensor.isfinite().all():
            sys.exit(f"{key} holds values that are not finite")
        parts.append(tensor.float().numpy().astype("<f4").tobytes())
if network:
    sys.exit(f"unexpected tensors: {sorted(network)}")
out = Path(__file__).parent / "weights" / "nedo.bin"
out.parent.mkdir(exist_ok=True)
out.write_bytes(b"".join(parts))
print(f"weights/nedo.bin: {out.stat().st_size} bytes")
