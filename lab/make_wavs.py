"""Turn the TTS MP3 fixtures into the 16 kHz mono PCM WAV the plugin worker receives."""
from __future__ import annotations

import wave
from pathlib import Path

import numpy as np
from faster_whisper.audio import decode_audio

HERE = Path(__file__).resolve().parent
OUT = HERE / "wav"
OUT.mkdir(exist_ok=True)
for source in sorted((HERE / "audio").glob("*.mp3")):
    samples = decode_audio(str(source), sampling_rate=16000)
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
    target = OUT / f"{source.stem}.wav"
    with wave.open(str(target), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(pcm.tobytes())
    print(target.name, round(len(samples) / 16000, 2), "s", target.stat().st_size, "bytes")
