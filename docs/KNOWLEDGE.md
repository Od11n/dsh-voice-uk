# Knowledge base: making local Ukrainian voice input actually work

This document is the transferable engineering knowledge from building and debugging
`dsh-client-voice-input` for Ukrainian on a modest gaming-class PC. It is written for other
engineers/agents who may have different hardware. **Evidence levels are marked:** [measured] on the
reference machine, [known constraint] from dependency/API behavior, [hypothesis] for suggested next
steps that were not validated here.

---

## 1. What "better recognition" means here

Four layers independently affect perceived quality. Fixing only the model is not enough.

1. **Audio capture** — which physical microphone the browser opens, gain, noise suppression, silence.
   If Chrome records a muted line-in, the best model in the world returns an empty string.
2. **Language / decoding** — Whisper must decode Ukrainian (`language="uk"`) and be biased toward
   Ukrainian orthography, punctuation and technical Latin tokens. Letting it auto-detect on a 3-second
   command wastes accuracy and time.
3. **Model / hardware fit** — large models improve Ukrainian but must fit VRAM/RAM and the latency
   budget. On 3 GB VRAM the pragmatic optimum was `large-v3-turbo` quantized int8 with CUDA.
4. **Runtime plumbing** — pinned compatible wheels, DLL discovery, local model path, no reliance on
   unavailable temp dirs, fallback when VAD produces nothing, informative errors instead of "".

---

## 2. Reference machine [measured]

| Component | Value |
|---|---|
| CPU | Intel Xeon X5570 @ 2.93 GHz, 4 cores / 8 threads (old Nehalem) |
| RAM | 12 GB total, often only ~3.3–3.7 GB available to this process |
| GPU | NVIDIA GeForce GTX 1060 3GB, compute capability 6.1 (Pascal), driver 576.88 |
| GPU memory | 3072 MiB total; other running apps routinely used 1.1–1.4 GB, leaving ~1.5–1.8 GB free |
| OS / app | Windows x64, DSH Web 0.3.0-rc.3 (Electron/browser UI; Chrome was the GUI window) |
| Runtime | Python 3.12.16, faster-whisper 1.2.1, CTranslate2 4.9.3, PyAV 16.1.0, NumPy 2.5.5, huggingface-hub 2.7.0, onnxruntime 1.32.0 |
| CUDA wheels | cublas-cu12 12.9.2.10, cudnn-cu12 9.29.0.40, cuda-runtime-cu12 12.9.79, nvrtc-cu12 12.9.86 |

The machine is GPU-memory constrained and CPU-old. Always record these facts with a WER/latency
result; "works on my machine" without compute type and memory is not reproducible.

---

## 3. Model selection

### Chosen: `large-v3-turbo` CTranslate2 `int8`

- Hugging Face repo: `mobiuslabsgmbh/faster-whisper-large-v3-turbo`
- Revision: `0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf`
- `model.bin`: 1,617,884,929 bytes; SHA-256
  `e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da`
- faster-whisper maps `large-v3-turbo`/`turbo` to this repository (1.2.1).
- On this Pascal GPU `ctranslate2.get_supported_compute_types("cuda")` returned
  `{'int8_float32', 'float32', 'int8'}` — **no `float16`/`int8_float16`**. Worker therefore picks
  `int8_float32` first for CUDA when available; our accuracy benchmark was run with explicit `int8`.
  Both loaded and produced the included measurements. `int8_float32` is the production default.
- Model weights ~1.55 GB, loaded on GPU in ~19–27 s (first cold run slower; CPU contention matters).
- After warm-up warm transcription of 3.6–12.5 s clips was ~1.2–1.75 s each; a physical-mic request
  logged by the worker (23.16 s audio) took 2.19 s. First request after fresh load can be ~8 s
  (kernel/warm-up). See §6 for what that telemetry does and does not prove.
- Quality: strong Ukrainian for its size; remaining mistakes in our fixtures were mostly morphology
  (`допоможи→допоможе`) and `ґ→г`; numbers were normalized to digits. See §7.

### Rejected / not default on this hardware

- **CPU path:** turbo CPU `int8` with 8 threads was so slow under paging (only ~3–4 GB free RAM) that a
  four-variant benchmark did not finish in >10 minutes and was cancelled. Keep CPU `int8` only as a
  fallback for small requests/other machines. Do not promise real-time on old 4-core CPUs.
- **Full `large-v3` int8** from community CT2 repo `monun/faster-whisper-large-v3-int8-float16`
  (~1.55 GB, 355 INT8 tensors derived from OpenAI large-v3): on this 3 GB GTX 1060 forcing
  `int8_float32` filled VRAM to ~2.77 GB / 3.07 GB and a 3.6 s clip did not finish in >5 minutes;
  cancelled. This does not prove full large-v3 is slow on adequate GPUs (≥6–8 GB VRAM), only that it
  was unusable on this constrained Pascal card with available compute types. [hypothesis] On ≥8 GB
  VRAM or newer GPU with float16, full `large-v3` should be benchmarked next for higher Ukrainian
  accuracy, expecting ~3 GB weights and slower decoding than turbo.
- Distil English-only models are obviously inappropriate for Ukrainian.
- Community fine-tuned Ukrainian Whisper repos exist (e.g. turbo variants fine-tuned on Ukrainian
  speech), but were not downloaded/validated here. Treat unknown weights as untrusted code/data;
  inspect provenance, license, checksums and benchmark on your own accented/noisy audio. A 3% data
  fine-tune can overfit or regress general speech; never assume "fine-tuned for Ukrainian" is better.
- Model weights are never committed to this repo; only pinned metadata/checksum/scripts are.

---

## 4. Dependency and runtime pitfalls [known constraint + measured fixes]

### 4.1 PyAV version incompatibility

`faster-whisper==1.2.1` calls `av.open(..., metadata_errors="ignore")`. Latest
`av==19.1.0` (installed by resolver in Dec 2026) removed that argument →
`TypeError: open() got an unexpected keyword argument 'metadata_errors'` during every audio decode.
**Fix: pin `av==16.1.0`** (wheel cp312 win_amd64 exists, 30 MB). We also avoid relying on decoder for
WAV in the worker by decoding PCM with stdlib `wave`+NumPy (below), but benchmark/fixture scripts
still use `faster_whisper.audio.decode_audio` and need the pin.

### 4.2 CUDA libraries on Windows

Pure `faster-whisper` pip install succeeded but GPU needs cuBLAS/cuDNN DLLs. We installed pip wheels
`nvidia-cublas-cu12`, `nvidia-cudnn-cu12==9.*`, `nvidia-cuda-runtime-cu12` into venv. They land under
`site-packages/nvidia/{cublas,cudnn,cuda_runtime,cuda_nvrtc}/bin`. Add these directories to
`os.add_dll_directory` and `PATH` **before importing CTranslate2**; keep the returned handles alive.
`sysconfig.get_paths()['purelib']` found venv site-packages reliably.
`ctranslate2.get_cuda_device_count()` returned 1 even before libs were discoverable; do not treat that
as proof GPU inference works. Load a tiny model or inspect supported types after registration.

### 4.3 Old GPU / compute types

Do not hardcode `float16` for CUDA. Query `get_supported_compute_types("cuda")` and choose from
supported candidates. On Pascal only int8/float32 listed. Keep CPU fallback candidates too.

### 4.4 System temp may be unusable from a spawned worker

Original worker wrote uploaded WAV to `tempfile.NamedTemporaryFile`. Worker spawned by DSH host could
not find a usable temp dir (TEMP pointed into an inaccessible ephemeral path; sandbox/permissions),
returning 500. **Fix: decode WAV entirely in memory.** The client always sends 16 kHz mono 16-bit PCM.
`wave.open(io.BytesIO(data))` → NumPy float32 in [-1,1]; stereo averaged; 8/16/24/32-bit supported;
non-16 kHz rejected with 400 for this client (it resamples to 16 kHz before upload). Also avoids
leaving voice data on disk.

### 4.5 Python discovery by the host plugin

Windows Store alias `…\WindowsApps\python.exe` was a 0-byte stub exiting 9009. Host must prefer a
known venv interpreter: env `DSH_VOICE_PYTHON`, then relative `.venv` or `tools/voice-venv` beside
the installed bundle, then PATH `python/py/python3`. Python packaging via uv managed runtime avoids
admin/system install. `python.cmd` shim worked for command line but Node child_process `.cmd`
resolution was not reliable for the host `spawn`; explicit absolute venv `python.exe` is robust.

### 4.6 Memory / caching hygiene

Hugging Face snapshot download may take ~1.2 MB/s single stream; `hf-xet` multi-worker download took
minutes. After moving downloaded model into `worker/models/large-v3-turbo`, caches can be deleted.
Do not keep unused candidate models or full large-v3 on a tight disk. The runtime venv with NVIDIA
wheels is ~2.2 GB, Python runtime ~125 MB, model ~1.55 GB.

### 4.7 Setup script repeatability and optional dev extras

`scripts/setup-windows.ps1` creates `.tools/` and `.venv/`. A first clean-clone run was audited
successfully. An earlier version failed on a repeat run because `uv venv` refuses an existing
destination. Current script probes `.venv\Scripts\python.exe` and reuses it when it reports Python
3.12; a broken/wrong-version directory is recreated with `uv venv --clear`. `uv pip install` is then
idempotent. `-WithDevTools` adds `edge-tts` + `psutil` needed by `lab/make_samples.py` and
`lab/bench.py`; runtime-only setup (no flag) intentionally omits them. Re-run with `-WithDevTools`
later to add them without recreating the venv. `-SkipModel` skips the weight download/verification for
install-script tests; `-CpuOnly` skips NVIDIA wheels. Quick starts that run the lab MUST show
`-WithDevTools`.

---

## 5. Decoder tuning for Ukrainian

### 5.1 What the worker does

```python
options = dict(
    language="uk",              # None only when caller sends x-language: auto
    task="transcribe",
    beam_size=5,
    best_of=5,
    patience=1.0,
    vad_filter=True,
    condition_on_previous_text=True,
    initial_prompt=UK_PROMPT,   # only when language == "uk"
)
```

Normalization: empty header → `DSH_STT_LANGUAGE` default `uk`; `auto`/`detect` → `None`. Original
code passed literal `"auto"` through to Whisper, which is not a valid Whisper language code; fixed.
Client default changed from `auto` to `uk`; saved user setting `localStorage.dshVoiceLang` respected.

### 5.2 Production Ukrainian prompt

```text
Це українськомовний диктофонний запис. Пиши українською мовою, з правильною орфографією
та розділовими знаками. Технічні слова: package.json, JSON, Whisper, faster-whisper, Python, GPU, CPU.
Українські слова: ґудзик, їжак, Київ, Хрещатик, ще, є, Україна.
```

Why it helps: Whisper's decoder is sensitive to preceding token style/spelling. The prompt biases
Ukrainian spelling, punctuation, code-switching to Latin technical terms and common proper names.
Keep it natural, mostly Ukrainian, modest length. Prompt does not force content on clean speech in our
tests, but any prompt can increase hallucination risk on near-silence; worker's RMS guard + VAD retry
mitigate. On silence/noise monitor for leakage.

### 5.3 Measured effect (synthetic, not universal)

Six clean uk-UA TTS clips, mixed female/male, total 41.4 s. Metric: lowercased word error rate (WER)
and character error rate (CER) ignoring punctuation/case, Levenshtein distance. References are the
exact texts given to TTS. Because TTS was told spelled-out numbers but Whisper writes digits, sample3
is penalized despite being semantically correct (`двадцяте→20`, `шістнадцятій тридцять→16.30`).

| Variant | GPU compute type used in bench | mean WER | mean CER | Warm mean RTF |
|---|---|---:|---:|---:|
| baseline plugin: uk, no prompt, condition False | `int8` | 0.091 | 0.097 | 0.38 (includes 7.8 s warm-up) |
| prompt v1 (short general Ukrainian) | `int8` | 0.083 | 0.088 | 0.21 |
| prompt v1 + condition True | `int8` | 0.083 | 0.088 | 0.20 |
| auto detection, no prompt | `int8` | 0.091 | 0.097 | 0.33 |
| **prompt v2 (`condition=False`, benchmark)** | `int8` | **0.068** | **0.071** | 0.37 incl warm-up; later ~0.20 |
| production worker (`condition=True`, prompt v2) | `int8_float32` | not separately recorded | not separately recorded | independent audit on same six WAVs produced identical texts to prompt v2 |
| prompt v1 + hotwords ("package.json, JSON, Whisper, ґудзик, Київ, Хрещатик") | `int8` | 0.068 | 0.071 | 0.21 |
| prompt v2 + beam_size 10 + context | `int8` | 0.068 | 0.071 | 0.28 |

`cmd_text` output examples:

- sample1: `допоможи→допоможе` (morphological error persists; 10% WER on that clip).
- sample2: baseline `пекедж JSON`; prompt v1 `пекедж .json`; **prompt v2 exact `package.json`**.
- sample3: `Зустріч призначено на 20 грудня о пів на четверту, або о 16.30.` semantically fine.
- sample4: `ґудзик→гудзик` (letter ґ is lost; capitalized in baseline).
- sample5: exact.
- sample6: baseline wrote `Уіспер`; prompt variants correctly wrote `Whisper` and full sentence exact.

Conclusions: prompt v2 improved mean WER 9.07→6.79% (25.1% relative reduction) and CER 9.68→7.13%
(26.3% relative reduction from unrounded JSON; ≈26.8% if using rounded 9.7→7.1) on these fixtures.
The benchmark `prompt2` ran with `condition_on_previous_text=False`; production sets it `True`.
`lab/bench.py` now defines a `production` variant with the exact worker settings. Reference JSON was
not separately rerun for that variant, but an independent audit replayed the six WAVs through the live
worker and obtained the same texts. Hotwords and larger beam gave no additional gain. Auto detection
was slightly worse and slower; force `uk` for Ukrainian defaults. For spelling of specific names,
consider `hotwords` or prompt additions, but evaluate on real speech; do not overfit the TTS set.
Beam_size 5 is sufficient.

### 5.4 VAD, silence and empty results

- Two real attempts originally returned empty string: cause was silent Line-In, not model. Generic
  "nothing recognised" was misleading. Worker now computes input peak/RMS; if RMS < −100 dBFS
  (rms<1e-5) or peak < −80 dBFS (peak<1e-4), responds HTTP 422 with specific Ukrainian guidance.
- Real wrong input measured: ambient decoded peak ≈ −92 dBFS, RMS ≈ −120 dBFS. Real Logitech C270
  ambient: peak ≈ −41 dBFS, RMS ≈ −55 dBFS. Fix user recording: peak −2.8 dBFS, RMS −24.8 dBFS.
- If VAD returns zero segments/text on non-silent audio, retry once with `vad_filter=False`,
  `condition_on_previous_text=False`. Useful for short/quiet single words; logged in `last.vad_used=false`.
- `/health.last` returns only diagnostics: timestamp, audio seconds, duration_after_vad, segments,
  text_length, elapsed, peak_db/rms_db, error/silent-input. No audio bytes or transcript stored.

---

## 6. Microphone selection — the highest-impact real-user fix

Browser `getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}})` on the reference Chrome
opened **`Line-In (SB Audigy)`**, despite `enumerateDevices()` listing a default Logitech webcam mic.
The recorded blob was valid WebM, conversion to WAV succeeded, only the samples were digital silence.

Measured 1.3–2.5 s ambient clips with same constraints:

| Input device | peak dBFS | RMS dBFS | verdict |
|---|---:|---:|---|
| Line-In (SB Audigy) | −96 … −92 | −135 … −120 | silent → never auto-select |
| Microphone (SB Audigy) | −54 | −76 | very low noise floor, not preferred |
| S/PDIF-In (SB Audigy) | ≈ −674 (zero) | ≈ −674 | digital silence |
| Steam Streaming Microphone | ≈ −674 | ≈ −674 | virtual silence |
| **Logitech C270 HD WebCam mic** | **−41** | **−55** | **live microphone, auto-selected** |

Algorithm shipped in `lib/client.js`:

1. `enumerateDevices()` audio inputs; drop `default`, `communications`; drop labels matching
   `line-in|spdif|s/pdif|stereo mix|what u hear|steam streaming|virtual|loopback|wave out`.
2. Saved explicit `localStorage.dshVoiceDevice` wins if still present (manual dropdown).
3. Otherwise prefer labels matching real mic (`microphone|мікрофон|микрофон|mic|webcam|headset`),
   score bonuses: webcam/USB/Logitech/Yeti/Rode/Blue +20, headset/gaming +12, generic mic +5,
   Sound Blaster/Audigy/Realtek −3. Highest wins.
4. Request `getUserMedia({audio:{deviceId:{exact}, echoCancellation:true, noiseSuppression:true,
   autoGainControl:true}})`.
5. First-run labels may be blank before permission: generic request obtains permission; if resulting
   track label is virtual/silent, stop it and immediately reopen best enumerated real mic.
6. Persist manual choice; show active mic label in settings after recording. `window.__dshVoice.microphone`
   set to actual track label on start for diagnostics.

After this fix the worker diagnostics recorded a physical-microphone request of 23.16 s:
`peak_db=-2.8, rms_db=-24.8, duration_after_vad=22.63, segments=1, text_length=213, elapsed_s=2.19,
vad_used=true, error=null`, device `cuda`, model `large-v3-turbo`, compute `int8_float32`.

Evidence limit: this is aggregate worker telemetry, not a stored transcript or matched audio sample
(the worker deliberately keeps neither). The subsequently sent conversation message contained 307
characters, not 213, so manual typing/editing or an existing draft cannot be excluded. The
microphone→worker→recognised-text path is supported; exact insertion of those 213 characters into the
composer and their identity with the final message were not independently proven end-to-end.

---

## 7. DSH integration architecture

- Package is both a bundle and a client plugin: `package.json` has `dsh.client.platform:"web"`,
  exports `.` (host ESM), `./client` (browser file registering `window.__ModuleLoader__.load({id,
  factory})`), `./package.json`; plus `dsh.bundle.patch:"./cordis.patch.yml"` inserting row
  `{id: voice-input, name: dsh-client-voice-input}`. The original downloaded archive only had patch
  outside package; we added bundle metadata + copied patch inside package so Plugin Manager accepts it.
- Browser `lib/client.js`: slot `conversation.input.left`. Records `MediaRecorder`, decodes with
  `AudioContext.decodeAudioData`, renders via `OfflineAudioContext(1, frames, 16000)`, writes PCM16
  WAV, appends base64 JSON POST `/dsh-voice/transcribe?engine=local` with `x-groq-key` only for Groq.
  Whole clip max 2 min, Groq max 24 MB. Uses `inputActions.setDraft`.
- Host `lib/index.js`: registers prefix `/dsh-voice` via `ctx.webServer.register({kind:"prefix",path,
  handler})` under `inject=["webServer"]`; routes `/status`, `/local/start`, `/local/stop`,
  `/check-key`, `/transcribe`. `detectGpu` uses `nvidia-smi` cached 60 s; `findPython` probes cached
  candidates; starts `python worker/stt_server.py --port <port>`; cleanup kills worker on unload;
  proxies Groq via FormData/fetch, local via loopback HTTP. API key never stored host-side.
- GPU worker is preloaded before it binds HTTP, so `/local/start` blocks until ready (~20–26 s warm;
  UI "Увімкнути"). If already loaded plugin auto-starts on first recording in local mode.
- HMR: editing installed linked `lib/client.js` updated open page automatically in our tests.
  Changing host `lib/index.js` needs recomposition (`plugin_manager set_plugin enabled true`) or host
  restart. Worker script process must be restarted to pick new code.
- Worker currently running in reference install was left alive after setup; model and venv live in
  linked workspace, not in git repo. Other agents installing from repo get their own copy via setup.

---

## 8. Reproduction and next experiments

```powershell
# exact reference-like verification on another Windows machine
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -WithDevTools
.\.venv\Scripts\python.exe .\packages\dsh-client-voice-input\worker\stt_server.py --port 8791
# terminal B
.\.venv\Scripts\python.exe .\lab\make_samples.py
.\.venv\Scripts\python.exe .\lab\make_wavs.py
.\.venv\Scripts\python.exe .\lab\call_worker.py --health
.\.venv\Scripts\python.exe .\lab\call_worker.py --language uk
.\.venv\Scripts\python.exe .\lab\bench.py --model packages\dsh-client-voice-input\worker\models\large-v3-turbo --name reproduce-gpu --device cuda --compute-type int8 --threads 2 --variants baseline,prompt2
```

Reference synthetic results: baseline mean WER 0.091 / CER 0.097; prompt2 mean WER 0.068 /
CER 0.071. Latency may vary with GPU contention. `turbo-gpu-int8.json` and
`turbo-gpu-int8-tuning.json` contain full per-sample text/timing.

Suggested next work (not done here):

- collect real Ukrainian speech with consent: diverse ages/accents, microphone/noise conditions,
  medical/technical/code-switching terms; measure WER/CER on held-out real recordings, not only TTS;
- on ≥8 GB VRAM try full `large-v3` (float16 or int8_float16) and compare accuracy/latency;
- test quantized community Ukrainian fine-tunes with checksum/provenance verification;
- raise `large-v3-turbo` accuracy further with domain hotwords evaluated against a dev set;
- optional streaming/partial transcripts for long dictation; speaker/mic calibration UI; GPU memory
  guard so worker can refuse CUDA gracefully when another app occupies VRAM;
- port setup-unix.sh testing to a real Linux machine; audio device selection semantics differ by OS
  (CoreAudio/PulseAudio/PipeWire).

---

## 9. Privacy and safety

- Processed audio stays local: browser → localhost host → loopback worker → GPU. Only optional Groq
  mode sends audio to Groq, and only with user's own key.
- Worker never logs audio/transcript contents. Health diagnostics are aggregate numbers.
- Repository contains no user recordings, screenshots, credentials, hostnames, usernames or tokens.
  TTS fixtures regenerated locally are gitignored. The physical-microphone request is reported as
  metrics only and is not claimed to equal the later edited/sent message.
- Worker binds loopback only, but is unauthenticated by design like original; do not expose port.
