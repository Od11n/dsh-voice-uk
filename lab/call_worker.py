#!/usr/bin/env python3
"""Send 16 kHz PCM WAV files to a running local worker and print recognised text.

Examples:
  python lab/call_worker.py --health
  python lab/call_worker.py --wav-dir lab/wav --language uk
  python lab/call_worker.py --url http://127.0.0.1:8791 --wav my-voice.wav --language auto
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def request_json(url: str, data: bytes | None = None, headers: dict[str, str] | None = None, timeout: int = 120) -> tuple[int, dict]:
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8", "replace"))


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://127.0.0.1:8791")
    parser.add_argument("--health", action="store_true", help="print /health and exit")
    parser.add_argument("--wav-dir", type=Path, default=ROOT / "lab" / "wav")
    parser.add_argument("--wav", type=Path, action="append", help="one WAV file (repeatable); default: all in --wav-dir")
    parser.add_argument("--language", default="uk", help="uk, en, ru, or auto")
    args = parser.parse_args()
    base = args.url.rstrip("/")
    code, health = request_json(base + "/health", timeout=5)
    print("HEALTH", code, json.dumps(health, ensure_ascii=False))
    if args.health:
        return 0
    files = args.wav or sorted(args.wav_dir.glob("*.wav"))
    if not files:
        print(f"no WAV files in {args.wav_dir}; run lab/make_samples.py then lab/make_wavs.py", file=sys.stderr)
        return 2
    failures = 0
    for path in files:
        started = time.perf_counter()
        code, result = request_json(base + "/transcribe", data=path.read_bytes(),
                                    headers={"content-type": "audio/wav", "x-language": args.language})
        wall = time.perf_counter() - started
        if code == 200 and result.get("ok"):
            print(f"{path.name} wall={wall:.2f}s dur={result.get('duration')} lang={result.get('language')} "
                  f"device={result.get('device')} model={result.get('model')}/{result.get('compute')} "
                  f"vad={result.get('vad_used')} text={result.get('text')}")
        else:
            failures += 1
            print(f"{path.name} wall={wall:.2f}s HTTP {code} {json.dumps(result, ensure_ascii=False)}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
