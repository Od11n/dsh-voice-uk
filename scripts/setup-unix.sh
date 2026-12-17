#!/usr/bin/env bash
# Reproducible Linux/macOS setup for the local Ukrainian faster-whisper runtime.
# STATUS: review-level port of the Windows-tested steps; not executed on this Windows host.
# CUDA wheels are optional on Unix: install requirements-cuda.txt only if your pip CUDA setup needs it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export UV_PYTHON_INSTALL_DIR="$ROOT/.tools/uv-python"
export UV_CACHE_DIR="$ROOT/.tools/uv-cache"
export PYTHONUTF8=1
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$ROOT/.tools/uv-bin" sh
  export PATH="$ROOT/.tools/uv-bin:$PATH"
fi
uv python install 3.12
uv venv --python 3.12 --python-preference only-managed "$ROOT/.venv"
VPY="$ROOT/.venv/bin/python"
uv pip install --python "$VPY" -r "$ROOT/requirements.txt"
"$VPY" "$ROOT/scripts/download_model.py"
echo "Ready: $VPY"
echo "Run worker: $VPY $ROOT/packages/dsh-client-voice-input/worker/stt_server.py"
