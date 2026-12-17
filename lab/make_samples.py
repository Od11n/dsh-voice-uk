"""Generate Ukrainian neural-TTS recordings used only to evaluate local STT."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import edge_tts

OUT = Path(__file__).resolve().parent / "audio"

SAMPLES = [
    ("sample1", "uk-UA-PolinaNeural", "+0%",
     "Привіт, допоможи мені, будь ласка, розібратися з налаштуваннями голосового вводу."),
    ("sample2", "uk-UA-OstapNeural", "+0%",
     "Відкрий файл package.json, перевір функцію розпізнавання мовлення і запусти тести."),
    ("sample3", "uk-UA-PolinaNeural", "+0%",
     "Зустріч призначено на двадцяте грудня о пів на четверту, або о шістнадцятій тридцять."),
    ("sample4", "uk-UA-OstapNeural", "+0%",
     "У Києві на Хрещатику їжак з'їв ґудзик, ще є час, щоб усе перевірити."),
    ("sample5", "uk-UA-PolinaNeural", "+0%",
     "Створи новий файл і додай туди заголовок."),
    ("sample6", "uk-UA-OstapNeural", "+0%",
     "Плагін голосового вводу має розпізнавати українську мову, ставити коми, крапки та знаки питання. "
     "Перевір, будь ласка, чи працює локальний Whisper без інтернету."),
]


async def make_all() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, voice, rate, text in SAMPLES:
        path = OUT / f"{name}.mp3"
        communicate = edge_tts.Communicate(text, voice, rate=rate)
        await communicate.save(str(path))
        print(f"{path.name}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    sys.exit(asyncio.run(make_all()))
