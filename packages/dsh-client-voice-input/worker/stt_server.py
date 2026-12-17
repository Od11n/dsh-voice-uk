#!/usr/bin/env python3
"""Local Ukrainian-first faster-whisper HTTP worker for dsh-client-voice-input.

Runs only on 127.0.0.1 and exposes:
    GET  /health      -> {ok, loaded, device, model, compute, error, language, ...}
    POST /transcribe  -> raw WAV body, optional x-language header; returns JSON {text,...}

The worker uses models stored next to this file (worker/models/<name>).  On a CUDA
machine it prefers the graphics card and automatically falls back to CPU if CUDA
or the model cannot be loaded.  Ukrainian dictation is the default: the language
is forced to Ukrainian and a Ukrainian prompt steers spelling, punctuation and
common technical terms.  `x-language: auto` still requests automatic detection.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

MAX_BODY = 30 * 1024 * 1024  # 30 MiB, a bit above the Groq limit
HERE = Path(__file__).resolve().parent
DEFAULT_MODELS_DIR = HERE / "models"

# A general Ukrainian dictation prompt.  It biases the decoder toward Ukrainian
# orthography/punctuation and Latin technical terms without dictating content.
UK_PROMPT = (
    "Це українськомовний диктофонний запис. Пиши українською мовою, з правильною орфографією "
    "та розділовими знаками. Технічні слова: package.json, JSON, Whisper, faster-whisper, Python, GPU, CPU. "
    "Українські слова: ґудзик, їжак, Київ, Хрещатик, ще, є, Україна."
)

STATE: dict[str, Any] = {
    "model": None,
    "device": None,
    "model_name": None,
    "compute": None,
    "error": "",
    "loaded": False,
    "loading": False,
    "language": "uk",
    "last": None,
}
ARGS: argparse.Namespace
_DLL_HANDLES: list[Any] = []
_LOAD_LOCK = threading.Lock()


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def prepare_windows_dlls() -> None:
    """Register pip-installed NVIDIA CUDA/cuDNN DLL directories before CTranslate2 loads."""
    if os.name != "nt":
        return
    import site
    import sysconfig

    dirs: list[str] = []
    for base in {sysconfig.get_paths().get("purelib"), *site.getsitepackages()}:
        if not base:
            continue
        nvidia = Path(base) / "nvidia"
        if not nvidia.is_dir():
            continue
        for child in nvidia.iterdir():
            bindir = child / "bin"
            if bindir.is_dir() and str(bindir) not in dirs:
                dirs.append(str(bindir))
    for directory in dirs:
        try:
            _DLL_HANDLES.append(os.add_dll_directory(directory))
        except OSError:
            pass
    if dirs:
        os.environ["PATH"] = os.pathsep.join(dirs) + os.pathsep + os.environ.get("PATH", "")


def normalize_language(value: str | None) -> str | None:
    """Return a Whisper language code, or None for automatic detection."""
    text = (value or "").strip().lower()
    if text in ("", "auto", "detect", "none"):
        return None
    return text


def model_path_for(name: str) -> str:
    """Prefer a model directory shipped beside the worker; otherwise let Whisper resolve/download it."""
    candidate = Path(name)
    if candidate.is_absolute() or candidate.is_dir():
        return str(candidate)
    local = Path(ARGS.models_dir) / name
    if local.is_dir():
        return str(local)
    return name


def _device_attempts() -> list[tuple[str, str]]:
    """Ordered (device, compute_type) attempts, most useful first."""
    requested_device = (ARGS.device or "auto").lower()
    attempts: list[tuple[str, str]] = []
    if requested_device in ("auto", "cuda"):
        try:
            prepare_windows_dlls()
            import ctranslate2

            if ctranslate2.get_cuda_device_count() > 0:
                supported = list(ctranslate2.get_supported_compute_types("cuda"))
                if ARGS.compute_type:
                    candidates = [ARGS.compute_type]
                else:
                    # int8 keeps the bigger models inside 3 GB of VRAM on Pascal cards;
                    # float16/int8_float16 are used when the GPU supports them.
                    candidates = ["int8_float16", "int8_float32", "int8", "float16", "float32"]
                attempts.extend(("cuda", c) for c in candidates if c in supported)
            else:
                log("CUDA device not found; using CPU")
        except Exception as error:  # noqa: BLE001 - any CUDA probe failure means CPU fallback
            log(f"CUDA probe failed: {error}")
    if requested_device in ("auto", "cpu") or not attempts:
        if ARGS.compute_type and not attempts:
            cpu_candidates = [ARGS.compute_type]
        else:
            cpu_candidates = ["int8", "int8_float32", "float32"]
        for compute in cpu_candidates:
            if ("cpu", compute) not in attempts:
                attempts.append(("cpu", compute))
    return attempts


def load_model() -> Any:
    """Create the WhisperModel once; try CUDA first on auto and fall back to CPU."""
    if STATE["model"] is not None:
        return STATE["model"]
    with _LOAD_LOCK:
        if STATE["model"] is not None:
            return STATE["model"]
        STATE["loading"] = True
        STATE["error"] = ""
        from faster_whisper import WhisperModel

        model_path = model_path_for(ARGS.model)
        errors: list[str] = []
        for device, compute in _device_attempts():
            try:
                log(f"loading {ARGS.model} from {model_path} on {device}/{compute} ...")
                model = WhisperModel(
                    model_path,
                    device=device,
                    compute_type=compute,
                    cpu_threads=ARGS.threads,
                    num_workers=1,
                    download_root=str(ARGS.models_dir),
                )
                STATE.update(model=model, device=device, model_name=ARGS.model, compute=compute,
                             loaded=True, loading=False, error="")
                log(f"model ready: {ARGS.model} on {device} ({compute})")
                return model
            except Exception as error:  # noqa: BLE001 - report and try the next device
                detail = f"{device}/{compute}: {type(error).__name__}: {error}"
                errors.append(detail)
                log(f"model load failed: {detail}")
        STATE["loading"] = False
        STATE["error"] = " | ".join(errors) or "no usable device"
        raise RuntimeError(STATE["error"])


def decode_wav(data: bytes) -> Any:
    """Decode the composer's 16 kHz mono PCM WAV in memory (no temp files needed)."""
    import numpy as np

    with wave.open(io.BytesIO(data), "rb") as wav:
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        rate = wav.getframerate()
        frames = wav.readframes(wav.getnframes())
    if rate != 16000:
        raise ValueError(f"expected 16 kHz WAV, got {rate} Hz")
    if width == 2:
        samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 1:
        samples = (np.frombuffer(frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif width == 4:
        samples = np.frombuffer(frames, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 3:
        raw = np.frombuffer(frames, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        values = raw[:, 0] | (raw[:, 1] << 8) | (raw[:, 2] << 16)
        values = np.where(values & 0x800000, values | ~0xFFFFFF, values)
        samples = values.astype(np.float32) / 8388608.0
    else:
        raise ValueError(f"unsupported WAV sample width: {width} bytes")
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    if samples.size == 0:
        raise ValueError("empty audio")
    return np.ascontiguousarray(samples, dtype=np.float32)


def transcribe(audio: Any, language_header: str) -> dict[str, Any]:
    model = load_model()
    header = (language_header or "").strip().lower()
    if header in ("auto", "detect"):
        language = None
    elif header == "":
        language = normalize_language(ARGS.language)
    else:
        language = header
    prompt = ARGS.prompt if (ARGS.prompt and language == "uk") else None
    options: dict[str, Any] = dict(
        language=language,
        task="transcribe",
        beam_size=ARGS.beam_size,
        best_of=ARGS.beam_size,
        patience=1.0,
        vad_filter=True,
        condition_on_previous_text=ARGS.context,
        initial_prompt=prompt or None,
    )
    started = time.perf_counter()

    def run(opts: dict[str, Any]) -> tuple[str, Any, int]:
        segments, info = model.transcribe(audio, **opts)
        collected = list(segments)
        return "".join(segment.text for segment in collected).strip(), info, len(collected)

    text, info, segment_count = run(options)
    vad_used = True
    if not text:
        # Quiet microphones / a single short word can be filtered out by Silero VAD.
        # Retry once on the raw clip before telling the user that nothing was recognised.
        log("empty result with VAD; retrying without VAD")
        retry = dict(options)
        retry["vad_filter"] = False
        retry["condition_on_previous_text"] = False
        text, info, segment_count = run(retry)
        vad_used = False
    duration_after_vad = getattr(info, "duration_after_vad", None)
    STATE["last"] = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "audio_s": round(len(audio) / 16000.0, 2),
        "duration_after_vad": None if duration_after_vad is None else round(float(duration_after_vad), 2),
        "segments": segment_count,
        "text_length": len(text),
        "vad_used": vad_used,
        "elapsed_s": round(time.perf_counter() - started, 2),
        "error": None,
    }
    return {
        "ok": True,
        "text": text,
        "language": getattr(info, "language", language),
        "language_probability": getattr(info, "language_probability", None),
        "duration": getattr(info, "duration", None),
        "duration_after_vad": duration_after_vad,
        "device": STATE["device"],
        "model": STATE["model_name"],
        "compute": STATE["compute"],
        "vad_used": vad_used,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-voice-stt/3.0"

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003 - quiet per-request noise
        log("http: " + (fmt % args))

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.send_header("access-control-allow-origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802 - stdlib naming
        self.send_response(204)
        self.send_header("access-control-allow-origin", "*")
        self.send_header("access-control-allow-headers", "content-type,x-language")
        self.send_header("access-control-allow-methods", "GET,POST,OPTIONS")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] == "/health":
            self._send(200, {
                "ok": True,
                "loaded": STATE["loaded"],
                "loading": STATE["loading"],
                "device": STATE["device"],
                "model": STATE["model_name"],
                "compute": STATE["compute"],
                "error": STATE["error"],
                "language": ARGS.language,
                "condition_on_previous_text": ARGS.context,
                "beam_size": ARGS.beam_size,
                "last": STATE["last"],
            })
            return
        self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] != "/transcribe":
            self._send(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("content-length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            self._send(400, {"ok": False, "error": "empty body"})
            return
        if length > MAX_BODY:
            self._send(413, {"ok": False, "error": "audio too large"})
            return
        data = self.rfile.read(length)
        if not data:
            self._send(400, {"ok": False, "error": "empty body"})
            return
        language = (self.headers.get("x-language") or "").strip()
        try:
            try:
                audio = decode_wav(data)
            except Exception as error:  # noqa: BLE001 - report a clear client-side format error
                self._send(400, {"ok": False, "error": f"bad WAV: {error}"})
                return
            import numpy as np

            peak = float(np.max(np.abs(audio)))
            rms = float(np.sqrt(np.mean(np.square(audio))))
            peak_db = round(20.0 * math.log10(max(peak, 1e-12)), 1)
            rms_db = round(20.0 * math.log10(max(rms, 1e-12)), 1)
            if rms < 1e-5 or peak < 1e-4:
                STATE["last"] = {
                    "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                    "audio_s": round(len(audio) / 16000.0, 2),
                    "peak_db": peak_db,
                    "rms_db": rms_db,
                    "text_length": 0,
                    "elapsed_s": 0,
                    "error": "silent-input",
                }
                self._send(422, {
                    "ok": False,
                    "error": f"мікрофон передав тишу (пік {peak_db} дБ, середній рівень {rms_db} дБ). "
                             "Перевір у налаштуваннях голосового вводу, який мікрофон вибрано.",
                })
                return
            result = transcribe(audio, language)
            result["peak_db"] = peak_db
            result["rms_db"] = rms_db
            STATE["last"]["peak_db"] = peak_db
            STATE["last"]["rms_db"] = rms_db
            self._send(200, result)
        except Exception as error:  # noqa: BLE001 - report any model/decoder failure to the client
            STATE["error"] = str(error)
            log("transcribe failed: " + traceback.format_exc())
            self._send(500, {"ok": False, "error": str(error)})


def main() -> int:
    global ARGS
    parser = argparse.ArgumentParser(description="Local faster-whisper worker for DSH voice input")
    parser.add_argument("--port", type=int, default=int(os.environ.get("DSH_VOICE_STT_PORT", "8791")))
    parser.add_argument("--device", default=os.environ.get("DSH_STT_DEVICE", "auto"),
                        choices=["auto", "cuda", "cpu"])
    parser.add_argument("--model", default=os.environ.get("DSH_STT_MODEL", "large-v3-turbo"))
    parser.add_argument("--models-dir", default=os.environ.get("DSH_STT_MODELS_DIR", str(DEFAULT_MODELS_DIR)))
    parser.add_argument("--compute-type", default=os.environ.get("DSH_STT_COMPUTE", ""))
    parser.add_argument("--language", default=os.environ.get("DSH_STT_LANGUAGE", "uk"))
    parser.add_argument("--prompt", default=os.environ.get("DSH_STT_PROMPT", UK_PROMPT))
    parser.add_argument("--beam-size", type=int, default=int(os.environ.get("DSH_STT_BEAM_SIZE", "5")))
    parser.add_argument("--threads", type=int, default=int(os.environ.get("DSH_STT_THREADS", str(min(8, os.cpu_count() or 4)))))
    parser.add_argument("--context", dest="context", action="store_true", default=os.environ.get("DSH_STT_CONTEXT", "1") not in ("0", "false", "False"))
    parser.add_argument("--no-context", dest="context", action="store_false")
    parser.add_argument("--no-preload", dest="preload", action="store_false", default=os.environ.get("DSH_STT_PRELOAD", "1") not in ("0", "false", "False"))
    ARGS = parser.parse_args()
    ARGS.models_dir = str(Path(ARGS.models_dir).resolve())

    if ARGS.preload:
        try:
            load_model()
        except Exception as error:  # noqa: BLE001 - keep /health available to explain the failure
            log(f"preload failed: {error}")

    server = ThreadingHTTPServer(("127.0.0.1", ARGS.port), Handler)
    log(f"listening on 127.0.0.1:{ARGS.port} (device={ARGS.device}, model={ARGS.model}, language={ARGS.language})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
