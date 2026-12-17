"""Benchmark local faster-whisper configurations on Ukrainian TTS recordings."""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

import psutil


def setup_cuda_dlls() -> list[str]:
    """Make pip-installed NVIDIA runtime DLLs discoverable before CTranslate2 loads."""
    import site
    import sysconfig

    dirs: list[str] = []
    for base in {sysconfig.get_paths().get("purelib"), *site.getsitepackages()}:
        if not base:
            continue
        nv = Path(base) / "nvidia"
        if not nv.is_dir():
            continue
        for child in nv.iterdir():
            bindir = child / "bin"
            if bindir.is_dir() and str(bindir) not in dirs:
                dirs.append(str(bindir))
    for d in dirs:
        os.add_dll_directory(d)
    if dirs:
        os.environ["PATH"] = os.pathsep.join(dirs) + os.pathsep + os.environ.get("PATH", "")
    return dirs


setup_cuda_dlls()
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

LAB = Path(__file__).resolve().parent
AUDIO = LAB / "audio"
RESULTS = LAB / "results"

UK_PROMPT = (
    "Це запис українською мовою. Користувач диктує завдання українською: "
    "відкрити файл, перевірити функцію, запустити тести, налаштувати голосовий ввід. "
    "Пиши правильно: Україна, Київ, Хрещатик, їжак, ґудзик, ще, є, файл, функція, тест."
)

UK_PROMPT_V2 = (
    "Це українськомовний диктофонний запис. Пиши українською мовою, з правильною орфографією "
    "та розділовими знаками. Технічні слова: package.json, JSON, Whisper, faster-whisper, Python, GPU, CPU. "
    "Українські слова: ґудзик, їжак, Київ, Хрещатик, ще, є, Україна."
)

REFERENCES = {
    "sample1": "Привіт, допоможи мені, будь ласка, розібратися з налаштуваннями голосового вводу.",
    "sample2": "Відкрий файл package.json, перевір функцію розпізнавання мовлення і запусти тести.",
    "sample3": "Зустріч призначено на двадцяте грудня о пів на четверту, або о шістнадцятій тридцять.",
    "sample4": "У Києві на Хрещатику їжак з'їв ґудзик, ще є час, щоб усе перевірити.",
    "sample5": "Створи новий файл і додай туди заголовок.",
    "sample6": "Плагін голосового вводу має розпізнавати українську мову, ставити коми, крапки та знаки питання. Перевір, будь ласка, чи працює локальний Whisper без інтернету.",
}


def words(text: str) -> list[str]:
    text = text.lower().replace("’", "'").replace("ʼ", "'").replace("`", "'").replace("’", "'")
    text = re.sub(r"[^\wа-яіїєґ'’]+", " ", text, flags=re.UNICODE)
    return [w for w in text.split() if w]


def edit_ops(a: list[str] | str, b: list[str] | str) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def metrics(ref: str, hyp: str) -> dict:
    rw, hw = words(ref), words(hyp)
    rc, hc = "".join(rw), "".join(hw)
    return {
        "wer": round(edit_ops(rw, hw) / max(1, len(rw)), 4),
        "cer": round(edit_ops(rc, hc) / max(1, len(rc)), 4),
    }


VARIANTS = {
    # Current plugin behaviour: no prompt, no cross-segment conditioning.
    "baseline": dict(language="uk", beam_size=5, vad_filter=True,
                     condition_on_previous_text=False),
    # Prompt without cross-segment conditioning.
    "prompt": dict(language="uk", beam_size=5, vad_filter=True,
                   condition_on_previous_text=False, initial_prompt=UK_PROMPT),
    # Prompt plus cross-segment conditioning for longer dictation.
    "prompt_ctx": dict(language="uk", beam_size=5, vad_filter=True,
                       condition_on_previous_text=True, initial_prompt=UK_PROMPT),
    # Compare explicit Ukrainian against automatic language detection.
    "auto": dict(language=None, beam_size=5, vad_filter=True,
                 condition_on_previous_text=False),
    "prompt2": dict(language="uk", beam_size=5, vad_filter=True,
                    condition_on_previous_text=False, initial_prompt=UK_PROMPT_V2),
    # Exact decoder settings used by worker/stt_server.py for Ukrainian dictation.
    "production": dict(language="uk", beam_size=5, vad_filter=True,
                       condition_on_previous_text=True, initial_prompt=UK_PROMPT_V2),
    "hotwords": dict(language="uk", beam_size=5, vad_filter=True,
                     condition_on_previous_text=False, initial_prompt=UK_PROMPT,
                     hotwords="package.json, JSON, Whisper, ґудзик, Київ, Хрещатик"),
    "beam10": dict(language="uk", beam_size=10, vad_filter=True,
                   condition_on_previous_text=True, initial_prompt=UK_PROMPT_V2),
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="local model directory or size name")
    ap.add_argument("--name", required=True)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--compute-type", default="int8")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--variants", default="baseline,prompt")
    ap.add_argument("--samples", default=",".join(REFERENCES))
    ap.add_argument("--beam", type=int, default=0, help="override beam size for every variant")
    args = ap.parse_args()

    proc = psutil.Process(os.getpid())
    RESULTS.mkdir(parents=True, exist_ok=True)
    report = {"name": args.name, "model": args.model, "device": args.device,
              "compute_type": args.compute_type, "threads": args.threads, "samples": {}}

    started = time.perf_counter()
    try:
        model = WhisperModel(args.model, device=args.device, compute_type=args.compute_type,
                             cpu_threads=args.threads, num_workers=1)
    except Exception as exc:  # noqa: BLE001 - benchmark should record load failures
        report["load_error"] = f"{type(exc).__name__}: {exc}"
        (RESULTS / f"{args.name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 2
    report["load_s"] = round(time.perf_counter() - started, 2)
    report["rss_after_load_mb"] = round(proc.memory_info().rss / 1048576, 1)

    for sample in args.samples.split(","):
        path = AUDIO / f"{sample}.mp3"
        audio = decode_audio(str(path), sampling_rate=16000)
        duration = len(audio) / 16000
        item = {"duration_s": round(duration, 2), "reference": REFERENCES[sample], "runs": {}}
        for variant in args.variants.split(","):
            opts = dict(VARIANTS[variant])
            if args.beam:
                opts["beam_size"] = args.beam
            t0 = time.perf_counter()
            segments, info = model.transcribe(audio, **opts)
            segs = list(segments)
            elapsed = time.perf_counter() - t0
            text = " ".join(s.text.strip() for s in segs).strip()
            run = {
                "text": text,
                "elapsed_s": round(elapsed, 2),
                "rtf": round(elapsed / max(duration, 0.001), 2),
                "language": info.language,
                "language_probability": round(info.language_probability, 3),
                "avg_logprob": round(sum(s.avg_logprob for s in segs) / max(1, len(segs)), 3),
                "segments": len(segs),
            }
            run.update(metrics(REFERENCES[sample], text))
            item["runs"][variant] = run
        report["samples"][sample] = item
        report["rss_peak_mb"] = max(report.get("rss_peak_mb", 0), round(proc.memory_info().rss / 1048576, 1))

    for variant in args.variants.split(","):
        runs = [item["runs"][variant] for item in report["samples"].values()]
        report.setdefault("summary", {})[variant] = {
            "mean_wer": round(sum(r["wer"] for r in runs) / len(runs), 4),
            "mean_cer": round(sum(r["cer"] for r in runs) / len(runs), 4),
            "total_audio_s": round(sum(i["duration_s"] for i in report["samples"].values()), 1),
            "total_elapsed_s": round(sum(r["elapsed_s"] for r in runs), 1),
            "mean_rtf": round(sum(r["rtf"] for r in runs) / len(runs), 2),
        }
    out = RESULTS / f"{args.name}.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    # Compact human-readable summary.
    print(f"MODEL {args.name} load={report['load_s']}s rss={report.get('rss_peak_mb')}MB")
    for variant in args.variants.split(","):
        s = report["summary"][variant]
        print(f"  {variant:10s} meanWER={s['mean_wer']:.3f} meanCER={s['mean_cer']:.3f} "
              f"audio={s['total_audio_s']}s elapsed={s['total_elapsed_s']}s RTF={s['mean_rtf']}")
        for sample, item in report["samples"].items():
            r = item["runs"][variant]
            print(f"    {sample} wer={r['wer']:.3f} cer={r['cer']:.3f} t={r['elapsed_s']}s lang={r['language']}/{r['language_probability']} :: {r['text']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
