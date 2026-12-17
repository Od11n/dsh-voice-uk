# AGENTS.md — quick context for AI agents

You are in a public knowledge repository for **local Ukrainian speech-to-text in DSH Web**
(`dsh-client-voice-input` + faster-whisper). A human may ask you to install it on another PC, port it,
compare models, or diagnose an empty/garbled transcription. Read this first; read
[`docs/KNOWLEDGE.md`](docs/KNOWLEDGE.md) before changing models/decoder settings.

## TL;DR facts

- Task: Ukrainian dictation, offline after model download; target modest NVIDIA hardware.
- Working configuration: `faster-whisper==1.2.1`, `ctranslate2==4.9.3`, **`av==16.1.0`**, Python 3.12,
  model `large-v3-turbo` (CTranslate2, 1.55 GB), device `cuda` with `int8_float32` on GTX 1060 3GB,
  CPU `int8` fallback. Never pass `compute_type="float16"` blindly on Pascal; query supported types.
- Decoder: `language="uk"` forced, `task="transcribe"`, `beam_size=5`, `best_of=5`, `patience=1.0`,
  `vad_filter=True`, `condition_on_previous_text=True`, Ukrainian `initial_prompt` from
  `worker/stt_server.py` (`UK_PROMPT`). If text is empty after VAD, retry once with `vad_filter=False`.
- `x-language: auto` must become `language=None`. Missing/empty header uses worker default `uk`.
- Recorded benchmark (6 synthetic uk-UA Edge TTS clips, 41.4 s, GPU): baseline WER 9.1%/CER 9.7% →
  prompt v2 **WER 6.8%/CER 7.1%**. Tiny hand-written benchmark, not a universal WER claim.
  Real mic telemetry: worker logged a 23.16 s physical-mic request returning 213 chars in 2.19 s on
  CUDA, RMS −24.8 dBFS. This is aggregate diagnostics only; the final sent message was 307 chars,
  so manual editing/additional draft cannot be excluded and exact end-to-end text is not proven.
- Most common real-world failure: browser records from a silent **Line-In / virtual input**. Auto-pick
  a real microphone (exclude `line-in|spdif|stereo mix|what u hear|steam streaming|virtual|loopback`),
  prefer webcam/USB/headset, expose manual picker. Check `window.__dshVoice.microphone` and worker
  `/health.last.rms_db` (speech is typically much louder than −70 dBFS RMS; silence here was −120).
- Worker must decode WAV **in memory** (`wave` + numpy float32, 16 kHz). Do not rely on system `TEMP`:
  sandboxed host environments may make it unusable. Silent threshold RMS < 1e-5 or peak < 1e-4 → 422.
- Host half must launch the venv interpreter explicitly (`DSH_VOICE_PYTHON` or relative `.venv` /
  `tools/voice-venv`); on Windows a Store `python.exe` stub may shadow real Python on PATH.

## Reproduce

```powershell
# Windows, from repo root; internet needed; writes only inside repo.
# -WithDevTools installs edge-tts + psutil needed by make_samples.py / bench.py.
# The script is idempotent: repeat runs reuse a valid Python 3.12 .venv (recreate if broken).
# Add -CpuOnly to skip CUDA wheels; -SkipModel only for install-script tests without weights.
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -WithDevTools
.\.venv\Scripts\python.exe .\packages\dsh-client-voice-input\worker\stt_server.py   # terminal A
.\.venv\Scripts\python.exe .\lab\make_samples.py; .\.venv\Scripts\python.exe .\lab\make_wavs.py
.\.venv\Scripts\python.exe .\lab\call_worker.py --language uk                      # terminal B
.\.venv\Scripts\python.exe .\lab\bench.py --model packages\dsh-client-voice-input\worker\models\large-v3-turbo --name my-run --device cuda --compute-type int8 --variants baseline,prompt2,production
```

If setup already ran in this checkout, `.venv` exists. `lab/audio`, `lab/wav`, `.venv`, `.tools`,
model weights are gitignored.

Runtime-only setup (no `-WithDevTools`) is enough for the worker and `lab/call_worker.py`, but
`lab/make_samples.py` (edge-tts) and `lab/bench.py` (psutil) will fail with ModuleNotFoundError.
Re-run setup with `-WithDevTools` later to add them without recreating the venv.

## Where things live

| Need | File |
|---|---|
| Full engineering knowledge / pitfalls / tuning log | `docs/KNOWLEDGE.md` |
| Worker implementation (prompt, devices, fallback, diagnostics) | `packages/dsh-client-voice-input/worker/stt_server.py` |
| Browser mic picker / WAV encoding / UI | `packages/dsh-client-voice-input/lib/client.js` |
| Host routes / Python discovery / worker lifecycle | `packages/dsh-client-voice-input/lib/index.js` |
| Benchmark definitions and reference outputs | `lab/bench.py`, `lab/results/*.json` |
| Model revision + expected SHA-256 | `scripts/download_model.py` |

## Rules when modifying or porting

1. Do not commit model weights, generated TTS audio, `.venv`, `.tools`, logs, API keys, or voice data.
2. Keep the worker bound to `127.0.0.1`; it is an unauthenticated local helper.
3. Do not claim improvements without the same fixtures and a baseline run. Report model revision,
   compute type, device, VRAM RAM, GPU/CPU and whether audio was synthetic or real.
4. Preserve the two-pass empty-VAD fallback and silence detection; they are intentional for quiet mics.
5. If changing the prompt, keep it mostly Ukrainian natural text; benchmark both WER and CER and look
   for hallucinated prompt leakage on silence/noise.
6. On ≥8 GB VRAM or stronger GPU, full `large-v3` is a reasonable candidate to test next; on 3 GB
   Pascal it exhausted VRAM and was unusable. `large-v3-turbo` is the validated default here.
7. Longer-term improvements worth testing: real noisy/accented Ukrainian corpora, LoRA/fine-tuned CT2
   Ukrainian models, hotwords for domain names, GPU with ≥8 GB for large-v3, streaming/partial decode.
8. This repo is not official DSH. Reference host was Windows + DSH Web 0.3.0-rc.3; `setup-unix.sh`
   is a reviewed port, not executed on the reference host.
