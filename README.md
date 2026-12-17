# DSH Ukrainian voice input · локальний Whisper для української

Відтворюваний набір знань і коду для **локального голосового вводу українською** у
DeepSeek Harness Web (DSH): плагін `dsh-client-voice-input`,
GPU-воркер `faster-whisper`, український промпт, вибір реального мікрофона та бенчмарк.

> English overview for agents: [README.en.md](README.en.md) · Машинна інструкція: [AGENTS.md](AGENTS.md) ·
> Повна база знань: [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md)

## Головне

- **Модель:** `large-v3-turbo` (CTranslate2, `int8`) на NVIDIA GTX 1060 3GB; на цій карті працює
  `cuda/int8_float32`, воркер автоматично відкочується на CPU.
- **Мова:** українська примусово (`language="uk"`), український `initial_prompt` з технічними
  термінами, `condition_on_previous_text=True`, `beam_size=5`, VAD Silero з повторною спробою без VAD.
- **Мікрофон:** плагін сам обирає реальний webcam/USB-мікрофон і ігнорує тихі `Line-In`, `S/PDIF`,
  `Stereo Mix`, `Steam Streaming`; у налаштуваннях є ручний вибір пристрою.
- **Швидкість:** після прогріву GPU — орієнтовно 1.2–1.8 с на 3.6–12.5 с синтетичної фрази;
  реальний 23-секундний диктофонний запис розпізнано за **2.19 с** на CUDA.
- **Точність на українському TTS-бенчмарку:** середній WER **9.1% → 6.8%**, CER **9.7% → 7.1%**
  порівняно з початковими налаштуваннями (без промпту).

## Що це за проєкт

Це не офіційний плагін DSH. Це практично перевірений форк клієнтського плагіна
`dsh-client-voice-input` v2.0.0 (заявлена ліцензія MIT) із закритими знахідками щодо продуктивності,
точності української та реального захоплення звуку з мікрофона.

Плагін додає до композера DSH кнопку мікрофона та панель налаштувань:

1. Браузер записує Opus через `MediaRecorder`, декодує та конвертує у **16 kHz mono PCM WAV**.
2. Base64 WAV надсилається на локальний маршрут DSH `POST /dsh-voice/transcribe?engine=local`.
3. Host-половина плагіна запускає `worker/stt_server.py` (лише `127.0.0.1:8791`) і проксіює запит.
4. Воркер декодує WAV у пам’яті, прогріває/тримає модель на GPU і повертає український текст.
5. Клієнт додає текст до чернетки композера через `inputActions.setDraft`.

## Структура

| Шлях | Призначення |
|---|---|
| [`packages/dsh-client-voice-input`](packages/dsh-client-voice-input) | Готовий bundle-пакет плагіна для DSH (`dsh.bundle.patch` + `dsh.client`). |
| [`packages/.../worker/stt_server.py`](packages/dsh-client-voice-input/worker/stt_server.py) | Локальний HTTP-воркер: WAV→numpy, GPU/CPU fallback, українські параметри, діагностика. |
| [`scripts/setup-windows.ps1`](scripts/setup-windows.ps1) | Перевірений на чистому клоні скрипт: uv + Python 3.12 + venv + пакети + модель. Повторний запуск перевикористовує сумісний `.venv`; пошкоджений/іншої версії — перестворює через `--clear`. |
| [`scripts/setup-unix.sh`](scripts/setup-unix.sh) | Linux/macOS порт тих самих кроків (не виконувався на Windows-хості). |
| [`scripts/download_model.py`](scripts/download_model.py) | Завантаження закріпленої ревізії моделі з Hugging Face та перевірка SHA-256. |
| [`requirements.txt`](requirements.txt) | Точні версії runtime; [`requirements-cuda.txt`](requirements-cuda.txt) — NVIDIA CUDA 12 wheels. |
| [`lab/`](lab) | Генератор українських TTS-фікстур, `bench.py`, клієнт до воркера, сирі результати вимірювань. |
| [`docs/KNOWLEDGE.md`](docs/KNOWLEDGE.md) | Уся база знань: архітектура, пастки, цифри, обмеження, рекомендації. |
| [`AGENTS.md`](AGENTS.md) | Стисла інструкція для іншого AI-агента: що читати й робити. |
| [`llms.txt`](llms.txt) | Короткий індекс для агентів, що вміють читати `llms.txt`. |

Модель (~1.55 ГБ) **не зберігається в git**: її тягне скрипт із закріпленого коміту Hugging Face.

## Швидкий старт (Windows)

Потрібні: Windows 10/11 x64, PowerShell 5.1+, інтернет для завантаження залежностей/моделі.
Для GPU — NVIDIA з драйвером; якщо CUDA-пакети не підійдуть, воркер працюватиме на CPU (повільніше).

```powershell
git clone https://github.com/Od11n/dsh-voice-uk.git dsh-voice-uk
cd dsh-voice-uk
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1 -WithDevTools
```

Скрипт створює `.tools/` (uv, керований CPython 3.12, кеш), `.venv/`, ставить закріплені пакети,
качає модель у `packages/dsh-client-voice-input/worker/models/large-v3-turbo` і перевіряє SHA-256.
Нічого не пише в реєстр чи системний Python. `-WithDevTools` додає `edge-tts` і `psutil`, потрібні
для `lab/make_samples.py` та `lab/bench.py`. Для лише голосового вводу запускай без цього прапорця
і пропускай команди генерації фікстур; згодом дев-залежності можна додати повторним запуском із
`-WithDevTools` — наявний `.venv` буде перевикористано.

Запуск воркера вручну:

```powershell
.\.venv\Scripts\python.exe .\packages\dsh-client-voice-input\worker\stt_server.py
# інший термінал:
.\.venv\Scripts\python.exe .\lab\call_worker.py --health
.\.venv\Scripts\python.exe .\lab\make_samples.py
.\.venv\Scripts\python.exe .\lab\make_wavs.py
.\.venv\Scripts\python.exe .\lab\call_worker.py --language uk
```

Прапорці: `-CpuOnly` (без CUDA-коліс), `-WithDevTools` (TTS-фікстури й бенчмарк), `-SkipModel`
(не завантажувати/не перевіряти модель — для тестів інсталяції).

## Швидкий старт (Linux/macOS)

```bash
git clone https://github.com/Od11n/dsh-voice-uk.git dsh-voice-uk && cd dsh-voice-uk
bash scripts/setup-unix.sh       # логіка відповідає Windows-кроком, але сам скрипт не тестований
.venv/bin/python packages/dsh-client-voice-input/worker/stt_server.py
```

Воркер кросплатформний (Python). На Unix `os.add_dll_directory` не викликається; CUDA-бібліотеки
мають бути доступні системному динамічному лінкеру.

## Використання в DSH

Пакет [`packages/dsh-client-voice-input`](packages/dsh-client-voice-input) — повноцінний DSH bundle:

- `dsh.client.platform = web`, `exports./client` — браузерна половина;
- `dsh.bundle.patch = ./cordis.patch.yml` — реєструє рядок `voice-input`;
- host-half шукає Python у такому порядку: `DSH_VOICE_PYTHON`, локальний venv поруч із
  bundle-коренем (`tools/voice-venv` або `.venv` репозиторію), потім `python`/`py`/`python3` з PATH.
- робочий каталог моделей: `worker/models` поруч зі `stt_server.py` (змінюється `DSH_STT_MODELS_DIR`).

Приклад для інсталяції в робочу копію DSH:

```powershell
# Покладіть пакет туди, де DSH може його залінкувати, або вкажіть шлях до нього напряму.
# Офіційний шлях DSH: plugin_manager install_bundle з абсолютним шляхом до каталогу пакета.
```

Якщо інсталюєте з цього репозиторію, `.venv` уже лежить у корені репозиторію, тому host-half
знайде його автоматично. Або задайте `DSH_VOICE_PYTHON=C:\...\python.exe`.

Після активації в панелі налаштувань голосового вводу:

- **Двигун:** `Локальний faster-whisper` (або Groq, якщо є власний ключ).
- **Мова:** типово `Українська`; `Авто` справді передає авто-детекцію (виправлено баг).
- **Мікрофон:** `Авто — найкращий мікрофон` або конкретний пристрій зі списку.
- Перше `Увімкнути` прогріває модель ~20–26 с; далі вона резидентно на GPU.

## Перевірені результати

### Штучні українські фрази (`Edge TTS`, 6 записів, 41.4 с аудіо)

| Варіант | WER | CER | Коментар |
|---|---:|---:|---|
| Було: `uk`, без промпту, `condition=False` | 9.1% | 9.7% | Вихідна логіка плагіна |
| `uk` + короткий промпт v1 | 8.3% | 8.8% | Виправляє `Whisper` |
| `auto` (детекція мови) | 9.1% | 9.7% | Трохи повільніше, гірше для коротких команд |
| **`uk` + промпт v2 (бенчмарк, `condition_on_previous_text=False`)** | **6.8%** | **7.1%** | `package.json` і `Whisper` розпізнаються точно |
| + `hotwords` | 6.8% | 7.1% | Не краще за промпт v2 |
| + `beam_size=10` | 6.8% | 7.1% | Без приросту точності, повільніше |

Повні тексти й таймінги: [`lab/results/turbo-gpu-int8.json`](lab/results/turbo-gpu-int8.json),
[`lab/results/turbo-gpu-int8-tuning.json`](lab/results/turbo-gpu-int8-tuning.json).
Це синтетичне чисте мовлення, а не реальний WER на шумних/акцентних записах; числа показують
напрям і відносний ефект налаштувань на однакових фікстурах.
Production-воркер відрізняється від рядка `prompt2` лише `condition_on_previous_text=True`
(відповідний варіант `production` додано в `lab/bench.py`). Незалежний аудит прогнав ті самі 6 WAV
через живий воркер і отримав ідентичні тексти; окремого повторного запису `production` у
еталонних JSON немає.

### Реальний мікрофон

Після виправлення вибору пристрою воркер зафіксував реальний запит із фізичного мікрофона
(23.16 с): `peak ≈ −2.8 dBFS`, `RMS ≈ −24.8 dBFS`, VAD залишив 22.63 с, один сегмент,
`text_length=213`, обробка **2.19 с** на `cuda/large-v3-turbo/int8_float32`, `error: null`.
Це агрегована телеметрія воркера, а не зіставлення з конкретним надісланим повідомленням: у
журналі сесії повідомлення мало 307 символів, тож можливе ручне дописування/редагування або
наявність попередньої чернетки. Наскрізне перенесення саме цих 213 символів у композер окремо
не доведено; фізичний мікрофон аудитор не перезаписував. Аудіо користувача цим репозиторієм
не зберігається.

## Ліцензія та подяки

- Код цього репозиторію: [MIT](LICENSE).
- `packages/dsh-client-voice-input` — модифікована копія плагіна з заявленою MIT-ліцензією;
  див. [`packages/dsh-client-voice-input/README.md`](packages/dsh-client-voice-input/README.md).
- Модель: [`mobiuslabsgmbh/faster-whisper-large-v3-turbo`](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo)
  (похідна від OpenAI Whisper large-v3, MIT; див. картку моделі). У репозиторії лише хеш і скрипт завантаження.
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [CTranslate2](https://github.com/OpenNMT/CTranslate2),
  [PyAV](https://pyav.org/), [Silero VAD](https://github.com/snakers4/silero-vad), [uv](https://github.com/astral-sh/uv).

Деталі, як повторити вимірювання та уникнути граблів — у [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md).
