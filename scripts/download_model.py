#!/usr/bin/env python3
"""Download the pinned CTranslate2 Whisper model used by the local worker.

The model is public on Hugging Face and is NOT stored in this repository.
Default destination: packages/dsh-client-voice-input/worker/models/large-v3-turbo
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

DEFAULT_REPO = "mobiuslabsgmbh/faster-whisper-large-v3-turbo"
DEFAULT_REVISION = "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf"
MODEL_BIN_SHA256 = "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-id", default=DEFAULT_REPO)
    parser.add_argument("--revision", default=DEFAULT_REVISION)
    parser.add_argument("--dest", type=Path,
                        default=root / "packages" / "dsh-client-voice-input" / "worker" / "models" / "large-v3-turbo")
    parser.add_argument("--verify-only", action="store_true", help="only verify existing files")
    args = parser.parse_args()

    dest = args.dest.expanduser().resolve()
    if not args.verify_only:
        try:
            from huggingface_hub import snapshot_download
        except ImportError:
            print("huggingface_hub is missing. Install requirements.txt first.", file=sys.stderr)
            return 2
        dest.mkdir(parents=True, exist_ok=True)
        snapshot_download(repo_id=args.repo_id, revision=args.revision, local_dir=str(dest), max_workers=8)

    model_bin = dest / "model.bin"
    if not model_bin.is_file():
        print(f"missing {model_bin}", file=sys.stderr)
        return 1
    actual = sha256(model_bin)
    ok = actual == MODEL_BIN_SHA256
    print(f"model.bin {model_bin.stat().st_size} bytes sha256={actual} match={ok}")
    return 0 if ok else 3


if __name__ == "__main__":
    raise SystemExit(main())
