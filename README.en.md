# DSH Ukrainian voice input — local Whisper knowledge base

A reproducible fork of the DSH Web `dsh-client-voice-input` plugin, tuned for **Ukrainian dictation on
modest local hardware**, plus the agent-readable engineering notes and benchmark harness behind it.

Українською: [README.md](README.md). Agent quick-start: [AGENTS.md](AGENTS.md). Full knowledge:
[docs/KNOWLEDGE.md](docs/KNOWLEDGE.md).

## What is in the box

- `packages/dsh-client-voice-input/` — complete DSH bundle (browser half, host half, local worker).
- `scripts/setup-windows.ps1` — pinned setup tested on a clean clone, including a repeat run on the
  existing `.venv`: uv → managed CPython 3.12 → `.venv` → `faster-whisper`, CUDA 12 wheels → pinned
  `large-v3-turbo` download with SHA-256 verification. Re-running reuses a valid Python 3.12 `.venv`;
  an incomplete or wrong-version `.venv` is recreated with `--clear`.
- `scripts/setup-unix.sh` — Linux/macOS port of the same steps (reviewed, not executed on the
  reference Windows host).
- `lab/` — synthetic Ukrainian TTS fixtures generator, benchmark harness, loopback test clients and
  measured result JSON.
- `docs/KNOWLEDGE.md` — the transferable lessons: model choice, decoder settings, microphone traps,
  Windows/CUDA/PyAV pitfalls, benchmark interpretation and limits.

## Reference profile (what was actually measured)

| | |
|---|---|
| GPU | NVIDIA GeForce GTX 1060 3GB, compute capability 6.1, driver 576.88 |
| CPU / RAM | Intel Xeon X5570 (4C/8T), 12 GB RAM, low free VRAM/RAM in practice |
| OS | Windows, DSH Web `0.3.0-rc.3` |
| Runtime | Python 3.12.16, faster-whisper 1.2.1, CTranslate2 4.9.3, PyAV 16.1.0 |
| Production model/config | `large-v3-turbo` (mobiuslabsgmbh CT2), CUDA `int8_float32`, `uk`, beam 5, VAD, Ukrainian prompt |

### Accuracy and speed measured on six Ukrainian Edge-TTS clips (41.4 s)

| Config | mean WER | mean CER | note |
|---|---:|---:|---|
| original behaviour: `uk`, no prompt, no cross-segment context | 9.1% | 9.7% | baseline |
| `uk` + short prompt v1 | 8.3% | 8.8% | fixed Latin `Whisper` |
| `auto` detection, no prompt | 9.1% | 9.7% | slower, slightly worse for short commands |
| **`uk` + prompt v2 (benchmark, `condition_on_previous_text=False`)** | **6.8%** | **7.1%** | fixed `package.json` and `Whisper` |
| + `hotwords` | 6.8% | 7.1% | no gain over prompt |
| + `beam_size=10` | 6.8% | 7.1% | no gain, slower |

The shipped worker differs from the benchmark's `prompt2` only by `condition_on_previous_text=True`
(a `production` variant is defined in `lab/bench.py`). An independent audit replayed the six WAVs
through the live worker and obtained the same texts. The reference JSON files were not separately
rerun for that variant.

GPU inference after warm-up: roughly 1.2–1.8 s for 3.6–12.5 s synthetic speech. A real Ukrainian
microphone request logged by the worker was 23.16 s (`peak −2.8 dBFS`, `RMS −24.8 dBFS`), returned
213 characters in **2.19 s** on `cuda/large-v3-turbo/int8_float32`. This is worker telemetry only:
it was not matched against the final conversation message (307 characters), so manual editing or an
additional draft before/after dictation cannot be excluded; it is not an independent proof of the
exact browser-to-composer text. The physical microphone path was not re-recorded by the auditor.

These numbers are a **relative, synthetic, clean-speech sanity benchmark**, not a claim of SOTA
real-world Ukrainian WER. Hidden accents, noise, domain jargon and microphone quality dominate in
practice. Report your own hardware and fixtures when sharing new numbers.

## 60-second quick start (Windows)

```powershell
git clone https://github.com/Od11n/dsh-voice-uk.git dsh-voice-uk
cd dsh-voice-uk
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -WithDevTools
.\.venv\Scripts\python.exe .\packages\dsh-client-voice-input\worker\stt_server.py
# second terminal:
.\.venv\Scripts\python.exe .\lab\call_worker.py --health
.\.venv\Scripts\python.exe .\lab\make_samples.py
.\.venv\Scripts\python.exe .\lab\make_wavs.py
.\.venv\Scripts\python.exe .\lab\call_worker.py --language uk
```

`-WithDevTools` adds `edge-tts` and `psutil`, which are required by `lab/make_samples.py` and
`lab/bench.py`. For runtime only omit that flag and skip the fixture/benchmark commands; you can add
the dev extras later by re-running the same script with `-WithDevTools` — the existing `.venv` is
reused. No microphone is needed for the synthetic benchmark. The model (~1.55 GB) is not in git; the
setup script downloads the pinned Hugging Face revision into
`packages/dsh-client-voice-input/worker/models`.

## Install into DSH

The package is a normal local DSH bundle: `dsh.bundle.patch` points to `cordis.patch.yml`, and
`dsh.client.platform=web` with `exports["./client"]` loads the browser half. Install its absolute
directory through DSH `plugin_manager.install_bundle` (or the Plugins UI). The host half locates
Python via `DSH_VOICE_PYTHON`, or the repo `.venv` at `../../../.venv`, or an installed venv at
`../../../tools/voice-venv`, then falls back to `python`/`py`/`python3`.

## The three pitfalls that mattered most

1. **The wrong microphone is silent.** Chromium's implicit default was `Line-In (SB Audigy)` at
   −120 dBFS; a Logitech C270 webcam mic had real signal around −55 dBFS ambient. Auto-pick only
   real microphones (exclude line-in/SPDIF/stereo mix/virtual), prefer USB/webcam/headset, and show a
   persisted manual dropdown. Generic `getUserMedia` is not guaranteed to pick a usable mic.
2. **No prompt and wrong/missing language code cost real accuracy.** Force `language="uk"` and an
   `initial_prompt` containing correct Ukrainian orthography, punctuation and technical Latin terms.
   `"auto"` must be converted to `language=None`; passing literal `"auto"` to faster-whisper is invalid.
3. **Dependency/hardware mismatch breaks the happy path.** Pin `av==16.1.0` with faster-whisper 1.2.1
   (PyAV 19 removed `metadata_errors`, crashing audio decoding). On Pascal register pip NVIDIA DLL
   directories before importing CTranslate2. Full `large-v3` int8 overwhelmed 3 GB VRAM; turbo at
   `int8_float32` is the usable accuracy/latency compromise.

Read [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md) before changing the model or decoder settings.

## Privacy

The worker listens on loopback only, does not log or save audio/transcripts, and returns only
aggregate audio statistics in `/health.last`. No audio files or real voice data are committed.
Synthetic fixtures are generated locally from text by `lab/make_samples.py` and git-ignored.

## License

MIT for this repository; original plugin declared MIT; model and dependencies retain their licenses.
