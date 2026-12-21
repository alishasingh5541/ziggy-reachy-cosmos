"""Pinned public weights; no private media or prompts are sent to the Hub."""
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ.setdefault("HF_HOME", str(ROOT / "models" / "huggingface"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
SPECS = json.loads((ROOT / "models.json").read_text())


def ensure_model(key="live", offline=False):
    from huggingface_hub import snapshot_download
    spec = SPECS[key]
    # Reuse the pinned benchmark download; never duplicate several GB of weights.
    local = ROOT / spec.get("local_path", "__no_local_model__")
    index = local / "model.safetensors.index.json"
    # MLX conversions may retain the upstream index after consolidating and
    # renaming tensors. Validate the actual safetensors container in that case.
    consolidated = local / "model.safetensors"
    if consolidated.is_file() and (local / "config.json").is_file():
        from safetensors import safe_open
        with safe_open(consolidated, framework="numpy") as weights:
            names = weights.keys()
            if any(n.startswith("language_model.") for n in names) and any(n.startswith("vision_tower.") for n in names):
                return str(local)
    if index.is_file() and (local / "config.json").is_file():
        shards = set(json.loads(index.read_text())["weight_map"].values())
        if shards and all((local / name).is_file() for name in shards):
            return str(local)
    # No downloaded Python or pickle code; use the installed MLX implementation.
    return snapshot_download(
        spec["repo"], revision=spec["revision"], local_files_only=offline,
        allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model", "*.jinja", "*.tiktoken"],
        max_workers=3,
    )


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("model", choices=SPECS, nargs="?", default="live")
    args = parser.parse_args()
    print(ensure_model(args.model))
