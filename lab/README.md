# Voice lab

This directory contains the reproducible synthetic benchmark and small debugging clients.
It never needs a microphone and never sends audio anywhere except your own `127.0.0.1` worker.

## Generate the Ukrainian fixtures

Requires `requirements-dev.txt` (`edge-tts`, `psutil`) and temporary internet access to Microsoft's
Edge neural TTS service on the first run.

```bash
python lab/make_samples.py     # writes lab/audio/*.mp3 (ignored by git)
python lab/make_wavs.py        # writes 16 kHz mono PCM lab/wav/*.wav (ignored by git)
```

Voices: `uk-UA-PolinaNeural` (female) and `uk-UA-OstapNeural` (male). The six texts intentionally mix
punctuation, Ukrainian letters (`і ї є ґ`), a Latin technical term (`package.json`, `Whisper`), spelled-out
numbers and a longer 12-second dictation. These are synthetic clean recordings, not a substitute for a
real noisy/accented benchmark.

## Benchmark a model

```bash
python lab/bench.py \
  --model packages/dsh-client-voice-input/worker/models/large-v3-turbo \
  --name my-gpu-run --device cuda --compute-type int8_float32 --threads 2 \
  --variants baseline,prompt2,production,hotwords,beam10
```

`bench.py` registers pip-installed NVIDIA DLL directories on Windows before importing CTranslate2.
Variants are defined in that file; `production` mirrors the worker's decoder options
(`condition_on_previous_text=True` + prompt v2). Results are written to `lab/results/<name>.json`.
The committed results under `lab/results/` were produced on the reference machine described in
[`../docs/KNOWLEDGE.md`](../docs/KNOWLEDGE.md).

## Call a running worker

```bash
python lab/call_worker.py --health
python lab/call_worker.py --wav-dir lab/wav --language uk
python lab/call_worker.py --wav lab/wav/sample5.wav --language uk
python lab/call_worker.py --wav lab/wav/sample5.wav --language auto
```

Expected headers: raw WAV body (16 kHz, mono, 16-bit PCM), `content-type: audio/wav`,
optional `x-language: uk|auto|en|ru`. The worker answers JSON; `local.installed` in DSH is unrelated
to this direct API.

## Browser fixture server (optional, integration tests only)

`lab/cors_server.py` serves `lab/wav/` on `127.0.0.1:8792` with CORS headers so a browser page can
`fetch` a WAV during an integration test. It is not part of the plugin and should not be left running.
