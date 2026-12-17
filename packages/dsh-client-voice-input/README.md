# dsh-client-voice-input (Ukrainian-tuned fork)

DSH Web bundle: microphone button in `conversation.input.left`, settings gear, Groq cloud proxy
(optional) and local `faster-whisper` worker.

## Changes over the original v2.0.0 plugin

- default dictation language is `uk`; `auto` is normalized to real Whisper language detection;
- Ukrainian `initial_prompt` with punctuation/technical terms is applied only when language is `uk`;
- local worker prefers GPU (`int8_float16` → `int8_float32` → `int8` → … → CPU `int8`), preloads the
  model, registers pip-installed NVIDIA DLL directories, and uses in-memory PCM decoding (no temp files);
- silent input is rejected with a clear message instead of an empty transcription; an empty VAD pass
  is retried once without Silero VAD;
- microphone selection: ignores virtual/silent inputs, prefers webcam/USB/headset microphones, and
  offers a persisted manual device dropdown (`localStorage.dshVoiceDevice`);
- host half locates the Python runtime via `DSH_VOICE_PYTHON`, adjacent repo/installed venv paths,
  then system `python`/`py`/`python3`.

## Files

| File | Role |
|---|---|
| `package.json`, `cordis.patch.yml` | DSH bundle manifest and registration row. |
| `lib/index.js` | Host: `/dsh-voice/*` routes, Groq proxy, worker lifetime, GPU probe. |
| `lib/client.js` | Browser: MediaRecorder, WAV encoding, mic picker, UI, draft insertion. |
| `worker/stt_server.py` | Loopback-only faster-whisper HTTP worker (`127.0.0.1:8791`). |
| `worker/models/` | **Not committed.** Created by `scripts/download_model.py` / setup script. |

## Worker environment variables

| Variable | Default | Meaning |
|---|---|---|
| `DSH_VOICE_STT_PORT` | `8791` | Loopback port used by host and worker. |
| `DSH_STT_MODEL` | `large-v3-turbo` | Model dir name under `worker/models` or absolute path. |
| `DSH_STT_MODELS_DIR` | `worker/models` | Model directory. |
| `DSH_STT_DEVICE` | `auto` | `auto`, `cuda` or `cpu`. |
| `DSH_STT_COMPUTE` | auto | Force CTranslate2 compute type (e.g. `int8_float32`, `int8`). |
| `DSH_STT_LANGUAGE` | `uk` | Language for requests without header / empty header. |
| `DSH_STT_PROMPT` | built-in Ukrainian prompt | Override `initial_prompt`; empty disables it. |
| `DSH_STT_BEAM_SIZE` | `5` | Beam size. |
| `DSH_STT_CONTEXT` | `1` | `condition_on_previous_text` for long dictation. |
| `DSH_STT_THREADS` | `min(8, cpu_count)` | CPU threads. |
| `DSH_STT_PRELOAD` | `1` | Load model before `/health` is served. |
| `DSH_VOICE_PYTHON` | unset | Host-side override for Python executable. |

## HTTP API (worker)

- `GET /health` → model/device/compute, `loaded`, `last` diagnostics (audio seconds, peak/RMS dBFS,
  text length, elapsed, whether VAD was used; no audio or transcript is stored in `last`).
- `POST /transcribe` raw 16 kHz mono PCM WAV body, optional `x-language: uk|en|ru|auto`.
  `auto` → language detection; absent header → `DSH_STT_LANGUAGE` (`uk` by default).
  Returns `{ok,text,language,language_probability,duration,duration_after_vad,device,model,compute,vad_used,peak_db,rms_db}`.
  422 `silent-input` when RMS < −100 dBFS or peak < −80 dBFS; 400 for bad WAV.

## License

Original plugin declared MIT in `package.json`. This modified fork is distributed under the root
[MIT LICENSE](../../LICENSE). Third-party models and tools keep their own licenses.
