/* Voice input for DSH Web.
 *
 * One microphone button in the composer (slot `conversation.input.left`) and a small gear
 * that opens the settings panel. Two engines:
 *   - Groq Whisper API (default): the key is typed by the user, kept in localStorage, and sent
 *     to the local host route /dsh-voice/transcribe, which proxies the request to Groq. The
 *     browser never talks to api.groq.com directly, so no CORS headaches and the key never
 *     appears in logs or in this archive.
 *   - local faster-whisper: the host half starts worker/stt_server.py on demand. The panel
 *     offers it when nvidia-smi reports a GPU and explains how to install it when it is not.
 *
 * Audio is recorded with MediaRecorder, decoded and re-encoded as 16 kHz mono WAV, then sent
 * as base64 JSON to the host route; the recognised text is appended to the composer draft.
 */
window.__ModuleLoader__.load({
	id: "dsh-client-voice-input",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

let react = require("react");

const CSS_TAG = "dsh-client-voice-input/voice.css";
const CSS = [
	".dsv-root{position:relative;display:inline-flex;align-items:center;gap:3px}",
	".dsv-btn{position:relative;width:34px;height:34px;display:inline-flex;align-items:center;justify-content:center;",
	"background:var(--dsw-specific-selector,rgba(127,127,127,.12));border:none;border-radius:999px;padding:0;",
	"cursor:pointer;color:var(--dsw-alias-label-primary,#e8e8e8);flex:none;transform:translateY(-2px)}",
	".dsv-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.22))}",
	".dsv-btn:disabled{opacity:.4;cursor:default}",
	".dsv-btn[data-on]{color:#e5484d;background:rgba(229,72,77,.16)}",
	".dsv-gear{width:26px;height:26px;transform:translateY(-2px);opacity:.75}",
	".dsv-gear:hover{opacity:1}",
	".dsv-dot{position:absolute;top:1px;right:1px;width:7px;height:7px;border-radius:50%;background:#58a6ff;",
	"box-shadow:0 0 4px #58a6ff;animation:dsv-pulse 1.4s ease-in-out infinite}",
	"@keyframes dsv-pulse{0%,100%{opacity:1}50%{opacity:.35}}",
	".dsv-info{font-size:11px;line-height:14px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
	"color:var(--dsw-alias-label-secondary,#9aa0a6);padding-left:2px}",
	".dsv-info[data-err]{color:#e5484d}",
	".dsv-panel{position:absolute;left:0;bottom:44px;width:340px;z-index:1200;box-sizing:border-box;",
	"background:var(--dsw-alias-bg-layer-1,#1f2024);color:var(--dsw-alias-label-primary,#e8e8e8);",
	"border:1px solid rgba(127,127,127,.28);border-radius:12px;padding:12px;box-shadow:0 10px 32px rgba(0,0,0,.45);",
	"font-size:12px;line-height:18px;text-align:left}",
	".dsv-panel h4{margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:.02em;opacity:.8}",
	".dsv-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 0}",
	".dsv-row label{flex:none;opacity:.85}",
	".dsv-panel input,.dsv-panel select{flex:1;min-width:0;background:rgba(127,127,127,.12);color:inherit;border:1px solid rgba(127,127,127,.25);",
	"border-radius:7px;padding:5px 8px;font:inherit;outline:none}",
	".dsv-panel input:focus,.dsv-panel select:focus{border-color:#58a6ff}",
	".dsv-link{color:#58a6ff;text-decoration:none;font-size:11px;white-space:nowrap}",
	".dsv-link:hover{text-decoration:underline}",
	".dsv-note{opacity:.7;font-size:11px;line-height:15px;margin:6px 0}",
	".dsv-note[data-err]{color:#e5484d;opacity:1}",
	".dsv-actions{display:flex;gap:6px;justify-content:flex-end;margin-top:10px}",
	".dsv-mini{background:rgba(127,127,127,.14);border:1px solid rgba(127,127,127,.22);color:inherit;border-radius:7px;",
	"padding:4px 9px;font:inherit;font-size:11px;cursor:pointer}",
	".dsv-mini:hover:not(:disabled){background:rgba(127,127,127,.24)}",
	".dsv-mini:disabled{opacity:.45;cursor:default}",
	".dsv-mini[data-primary]{background:#2f6feb;border-color:#2f6feb;color:#fff}",
	".dsv-mini[data-primary]:hover:not(:disabled){background:#3b7cf7}",
	".dsv-badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:10px;line-height:15px;background:rgba(127,127,127,.18)}",
	".dsv-badge[data-kind=ok]{background:rgba(63,185,80,.2);color:#3fb950}",
	".dsv-badge[data-kind=warn]{background:rgba(210,153,34,.2);color:#d29922}",
	".dsv-badge[data-kind=err]{background:rgba(229,72,77,.2);color:#e5484d}"
].join("");

if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_TAG) + "]") === null) {
	const tag = document.createElement("style");
	tag.dataset.plugin = "dsh-client-voice-input";
	tag.dataset.pluginCss = CSS_TAG;
	tag.textContent = CSS;
	document.head.appendChild(tag);
}

const store = typeof window !== "undefined" ? window : globalThis;
const diag = (store.__dshVoice = store.__dshVoice || { version: 2, records: 0, sends: 0, sets: 0, errors: [] });
if (diag.version !== 2) {
	diag.version = 2;
	diag.records = 0;
	diag.sends = 0;
	diag.sets = 0;
	diag.errors = [];
}

const ENGINE_KEY = "dshVoiceEngine";
const GROQ_KEY = "dshVoiceGroqKey";
const LANG_KEY = "dshVoiceLang";
const DEVICE_KEY = "dshVoiceDevice";
const MAX_RECORD_MS = 120_000;
// Windows often exposes silent inputs (Line-In, S/PDIF, Stereo Mix, virtual cables)
// alongside real microphones. Never auto-select those for dictation.
const VIRTUAL_INPUT = /line[- ]?in|s\/?pdif|stereo mix|what u hear|steam streaming|virtual|loopback|wave out/i;
const REAL_MIC = /microphone|мікрофон|микрофон|\bmic\b|webcam|headset|гарнітур/i;

function readSetting(key, fallback) {
	try {
		const raw = store.localStorage ? store.localStorage.getItem(key) : null;
		return raw === null ? fallback : String(raw);
	} catch {
		return fallback;
	}
}
function writeSetting(key, value) {
	try {
		if (store.localStorage) store.localStorage.setItem(key, String(value));
	} catch {
		/* private mode */
	}
}

function supported() {
	return typeof window !== "undefined" && typeof navigator !== "undefined" &&
		navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function" &&
		typeof window.MediaRecorder === "function" && typeof window.AudioContext !== "undefined";
}

function pickMime() {
	if (typeof window === "undefined" || typeof window.MediaRecorder !== "function") return "";
	const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
	for (const candidate of candidates) {
		try {
			if (window.MediaRecorder.isTypeSupported(candidate)) return candidate;
		} catch {
			/* keep probing */
		}
	}
	return "";
}

/** Audio input devices known to the browser (labels need microphone permission). */
async function listMicrophones() {
	if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") return [];
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		return devices.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
	} catch {
		return [];
	}
}

function microphoneScore(device) {
	const label = String(device && device.label || "").toLowerCase();
	let score = 0;
	if (/webcam|web cam|c270|c920|c922|logi|usb|yeti|rode|blue/.test(label)) score += 20;
	if (/headset|gaming|гарнітур/.test(label)) score += 12;
	if (REAL_MIC.test(label)) score += 5;
	if (/audigy|sound blaster|realtek/.test(label)) score -= 3;
	return score;
}

/** Pick a real microphone. A saved explicit choice wins; otherwise prefer USB/webcam devices. */
async function chooseMicrophone(preferred) {
	const inputs = (await listMicrophones()).filter((d) => !VIRTUAL_INPUT.test(String(d.label || "")));
	if (preferred && preferred !== "auto") {
		const saved = inputs.find((d) => d.deviceId === preferred);
		if (saved) return { exact: true, deviceId: saved.deviceId, label: saved.label || "Мікрофон" };
	}
	const real = inputs.filter((d) => REAL_MIC.test(String(d.label || "")));
	real.sort((a, b) => microphoneScore(b) - microphoneScore(a));
	if (real.length > 0) return { exact: true, deviceId: real[0].deviceId, label: real[0].label || "Мікрофон" };
	return { exact: false, deviceId: "", label: "" };
}

/**
 * Open a usable microphone. If the browser's implicit default is a silent virtual
 * input (here: "Line-In (SB Audigy)") and we still have no labels, ask for permission
 * with the plain request, then immediately reopen the best real microphone.
 */
async function openMicrophone(preferred) {
	const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
	let choice = await chooseMicrophone(preferred);
	let stream = null;
	if (choice.exact) {
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: choice.deviceId } }, base) });
		} catch {
			choice = { exact: false, deviceId: "", label: "" };
		}
	}
	if (stream === null) stream = await navigator.mediaDevices.getUserMedia({ audio: base });
	let track = stream.getAudioTracks()[0];
	let label = String(track && track.label || "");
	const actualId = String(track && typeof track.getSettings === "function" ? track.getSettings().deviceId || "" : "");
	if ((!choice.exact || VIRTUAL_INPUT.test(label)) && (!preferred || preferred === "auto")) {
		const retry = await chooseMicrophone("auto");
		if (retry.exact && retry.deviceId !== actualId) {
			const stale = stream;
			try {
				stream = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: retry.deviceId } }, base) });
				try { stale.getTracks().forEach((t) => t.stop()); } catch { /* already closed */ }
				track = stream.getAudioTracks()[0];
				label = String(track && track.label || retry.label);
			} catch {
				stream = stale;
			}
		}
	}
	choice = { exact: true, deviceId: actualId || choice.deviceId, label };
	return { stream, deviceId: choice.deviceId, label };
}

/** 16-bit PCM mono WAV, the format every backend accepts without ffmpeg. */
function encodeWav(samples, sampleRate) {
	const buffer = new ArrayBuffer(44 + samples.length * 2);
	const view = new DataView(buffer);
	const writeText = (offset, text) => {
		for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
	};
	writeText(0, "RIFF");
	view.setUint32(4, 36 + samples.length * 2, true);
	writeText(8, "WAVE");
	writeText(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeText(36, "data");
	view.setUint32(40, samples.length * 2, true);
	let offset = 44;
	for (let i = 0; i < samples.length; i += 1) {
		const sample = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
		offset += 2;
	}
	return new Blob([view], { type: "audio/wav" });
}

/** Decode whatever MediaRecorder produced and re-render it to 16 kHz mono WAV. */
async function blobToWav(blob) {
	const AudioCtx = window.AudioContext || window.webkitAudioContext;
	const decodeCtx = new AudioCtx();
	try {
		const decoded = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
		const targetRate = 16000;
		if (typeof window.OfflineAudioContext === "function") {
			const frames = Math.max(1, Math.ceil(decoded.duration * targetRate));
			const offline = new window.OfflineAudioContext(1, frames, targetRate);
			const source = offline.createBufferSource();
			source.buffer = decoded;
			source.connect(offline.destination);
			source.start();
			const rendered = await offline.startRendering();
			return encodeWav(rendered.getChannelData(0), targetRate);
		}
		// very old browsers: linear resample by hand
		const channels = decoded.numberOfChannels;
		const frames = Math.max(1, Math.ceil(decoded.duration * targetRate));
		const out = new Float32Array(frames);
		const ratio = decoded.sampleRate / targetRate;
		for (let i = 0; i < frames; i += 1) {
			const index = Math.min(decoded.length - 1, Math.floor(i * ratio));
			let sum = 0;
			for (let c = 0; c < channels; c += 1) sum += decoded.getChannelData(c)[index] || 0;
			out[i] = sum / channels;
		}
		return encodeWav(out, targetRate);
	} finally {
		try { void decodeCtx.close(); } catch { /* already closed */ }
	}
}

function toBase64(arrayBuffer) {
	const bytes = new Uint8Array(arrayBuffer);
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

function micIcon() {
	return react.createElement("svg", { width: 17, height: 17, viewBox: "0 0 16 16", "aria-hidden": "true" },
		react.createElement("rect", { x: 5.4, y: 1.6, width: 5.2, height: 8.2, rx: 2.6, fill: "currentColor" }),
		react.createElement("path", { d: "M3.2 7.6a4.8 4.8 0 0 0 9.6 0M8 12.4v2.2M5.6 14.6h4.8", fill: "none", stroke: "currentColor", strokeWidth: "1.3", strokeLinecap: "round" })
	);
}
function stopIcon() {
	return react.createElement("svg", { width: 15, height: 15, viewBox: "0 0 16 16", "aria-hidden": "true" },
		react.createElement("rect", { x: 3.6, y: 3.6, width: 8.8, height: 8.8, rx: 2, fill: "currentColor" })
	);
}
function gearIcon() {
	return react.createElement("svg", { width: 14, height: 14, viewBox: "0 0 16 16", "aria-hidden": "true" },
		react.createElement("path", {
			d: "M6.8 1.8h2.4l.3 1.7 1.3.7 1.6-.8 1.7 1.7-.8 1.6.7 1.3 1.7.3v2.4l-1.7.3-.7 1.3.8 1.6-1.7 1.7-1.6-.8-1.3.7-.3 1.7H6.8l-.3-1.7-1.3-.7-1.6.8-1.7-1.7.8-1.6-.7-1.3-1.7-.3V6.8l1.7-.3.7-1.3-.8-1.6 1.7-1.7 1.6.8 1.3-.7z",
			fill: "none", stroke: "currentColor", strokeWidth: "1.1", strokeLinejoin: "round"
		}),
		react.createElement("circle", { cx: 8, cy: 8, r: 2.1, fill: "none", stroke: "currentColor", strokeWidth: "1.1" })
	);
}

let lastStatusAt = 0;
let lastStatus = null;

function VoiceButton(props) {
	const useInput = props.useInput;
	const inputActions = props.inputActions;
	const draft = typeof useInput === "function"
		? useInput((s) => (s === void 0 || s === null ? "" : String(s.draft || "")))
		: "";

	const [phase, setPhase] = react.useState("idle"); // idle | recording | working
	const [info, setInfo] = react.useState("");
	const [isError, setIsError] = react.useState(false);
	const [panel, setPanel] = react.useState(false);
	const [engine, setEngine] = react.useState(() => readSetting(ENGINE_KEY, "groq") === "local" ? "local" : "groq");
	const [groqKey, setGroqKey] = react.useState(() => readSetting(GROQ_KEY, ""));
	// Ukrainian is the default dictation language; "Авто" remains an explicit option.
	const [language, setLanguage] = react.useState(() => readSetting(LANG_KEY, "uk"));
	const [status, setStatus] = react.useState(lastStatus);
	const [keyCheck, setKeyCheck] = react.useState(""); // "" | "checking" | "ok" | "bad"
	const [localBusy, setLocalBusy] = react.useState(false);
	const [deviceId, setDeviceId] = react.useState(() => readSetting(DEVICE_KEY, "auto"));
	const [audioInputs, setAudioInputs] = react.useState([]);
	const [activeMic, setActiveMic] = react.useState("");

	const draftRef = react.useRef(draft);
	const recRef = react.useRef(null);
	const streamRef = react.useRef(null);
	const chunksRef = react.useRef([]);
	const discardRef = react.useRef(false);
	const abortRef = react.useRef(null);
	const timerRef = react.useRef(null);
	const startedAtRef = react.useRef(0);
	const engineRef = react.useRef(engine);
	const keyRef = react.useRef(groqKey);
	const langRef = react.useRef(language);
	const phaseRef = react.useRef("idle");
	const deviceRef = react.useRef(deviceId);

	draftRef.current = draft;
	engineRef.current = engine;
	keyRef.current = groqKey;
	langRef.current = language;
	phaseRef.current = phase;
	deviceRef.current = deviceId;

	const say = (text, error) => {
		setInfo(text || "");
		setIsError(error === true);
	};

	/** Ask the host what is available. Cheap: the host caches the GPU probe for a minute. */
	const loadStatus = react.useCallback(async () => {
		try {
			const res = await fetch("/dsh-voice/status", { cache: "no-store" });
			if (!res.ok) return null;
			const data = await res.json();
			lastStatus = data;
			lastStatusAt = Date.now();
			setStatus(data);
			return data;
		} catch (e) {
			diag.errors.push("status:" + String(e && e.message ? e.message : e));
			return null;
		}
	}, []);

	react.useEffect(() => {
		if (lastStatus !== null && Date.now() - lastStatusAt < 5000) return;
		void loadStatus();
	}, [loadStatus]);

	const refreshInputs = react.useCallback(async () => {
		const list = (await listMicrophones()).filter((d) => !(d.label && VIRTUAL_INPUT.test(d.label)));
		setAudioInputs(list);
		return list;
	}, []);

	react.useEffect(() => {
		void refreshInputs();
	}, [refreshInputs]);

	const startLocal = async () => {
		setLocalBusy(true);
		say("Запускаю локальний Whisper… це може зайняти до хвилини");
		try {
			const res = await fetch("/dsh-voice/local/start", { method: "POST" });
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data.ok) {
				say("Локальний Whisper не запустився: " + String(data.error || res.status), true);
				diag.errors.push("local-start:" + String(data.error || res.status));
				await loadStatus();
				return false;
			}
			say("Локальний Whisper готовий" + (data.device ? " (" + data.device + ")" : ""));
			await loadStatus();
			return true;
		} catch (e) {
			say("Локальний Whisper не запустився: " + String(e && e.message ? e.message : e), true);
			diag.errors.push("local-start:" + String(e));
			return false;
		} finally {
			setLocalBusy(false);
		}
	};

	const stopLocal = async () => {
		setLocalBusy(true);
		try {
			await fetch("/dsh-voice/local/stop", { method: "POST" });
			say("Локальний Whisper зупинено");
			await loadStatus();
		} catch (e) {
			diag.errors.push("local-stop:" + String(e));
		} finally {
			setLocalBusy(false);
		}
	};

	const checkKey = async () => {
		if (keyRef.current.trim() === "") {
			setKeyCheck("bad");
			say("Спершу введи ключ Groq", true);
			return;
		}
		setKeyCheck("checking");
		try {
			const res = await fetch("/dsh-voice/check-key", {
				method: "POST",
				headers: { "x-groq-key": keyRef.current.trim() }
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok && data.ok) {
				setKeyCheck("ok");
				say("Ключ Groq працює");
			} else {
				setKeyCheck("bad");
				say("Ключ Groq не прийнято: " + String(data.error || res.status), true);
			}
		} catch (e) {
			setKeyCheck("bad");
			say("Не вдалось перевірити ключ: " + String(e && e.message ? e.message : e), true);
		}
	};

	const release = () => {
		if (timerRef.current !== null) {
			clearInterval(timerRef.current);
			timerRef.current = null;
		}
		const stream = streamRef.current;
		streamRef.current = null;
		if (stream !== null) {
			try { stream.getTracks().forEach((track) => track.stop()); } catch { /* already stopped */ }
		}
		recRef.current = null;
	};

	const sendAudio = async (wav) => {
		const base = String(draftRef.current || "").replace(/\s+$/, "");
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		abortRef.current = controller;
		try {
			const bytes = toBase64(await wav.arrayBuffer());
			const res = await fetch("/dsh-voice/transcribe?engine=" + encodeURIComponent(engineRef.current), {
				method: "POST",
				headers: Object.assign(
					{ "content-type": "application/json" },
					engineRef.current === "groq" ? { "x-groq-key": keyRef.current.trim() } : {}
				),
				body: JSON.stringify({ audio: bytes, mime: "audio/wav", language: langRef.current }),
				signal: controller === null ? undefined : controller.signal
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data.ok) throw new Error(String(data.error || ("HTTP " + res.status)));
			const text = String(data.text || "").trim();
			if (text === "") {
				say("Нічого не розпізнано — спробуй ще раз");
				return;
			}
			try {
				if (!inputActions || typeof inputActions.setDraft !== "function") {
					say("Поле вводу недоступне — текст не вставлено", true);
					return;
				}
				inputActions.setDraft(base === "" ? text : base + " " + text);
				diag.sets += 1;
			} catch (e) {
				diag.errors.push("draft:" + String(e));
				say("Текст розпізнано, але не вдалось вставити в поле", true);
				return;
			}
			say("");
		} catch (e) {
			if (e && e.name === "AbortError") {
				say("Скасовано");
				return;
			}
			diag.errors.push("send:" + String(e && e.message ? e.message : e));
			say("Помилка розпізнавання: " + String(e && e.message ? e.message : e), true);
		} finally {
			abortRef.current = null;
		}
	};

	const finishRecording = async () => {
		release();
		setPhase("idle");
		if (discardRef.current === true) {
			discardRef.current = false;
			chunksRef.current = [];
			return;
		}
		const chunks = chunksRef.current;
		chunksRef.current = [];
		if (chunks.length === 0) {
			say("Запис порожній");
			return;
		}
		setPhase("working");
		say("Розпізнаю…");
		try {
			const blob = new Blob(chunks, { type: "audio/webm" });
			const wav = await blobToWav(blob);
			if (wav === null) throw new Error("cannot decode the recording");
			await sendAudio(wav);
		} catch (e) {
			diag.errors.push("wav:" + String(e && e.message ? e.message : e));
			say("Не вдалось обробити запис: " + String(e && e.message ? e.message : e), true);
		} finally {
			setPhase("idle");
		}
	};

	const stop = () => {
		const rec = recRef.current;
		if (rec !== null && rec.state !== "inactive") {
			try { rec.stop(); } catch { /* recorder already stopped */ }
		}
		if (phaseRef.current === "working" && abortRef.current !== null) {
			try { abortRef.current.abort(); } catch { /* already aborted */ }
		}
	};

	const cancel = () => {
		discardRef.current = true;
		if (abortRef.current !== null) {
			try { abortRef.current.abort(); } catch { /* already aborted */ }
		}
		stop();
		say("Скасовано");
	};

	const start = async () => {
		if (!supported()) {
			say("Цей браузер не дає записувати мікрофон", true);
			return;
		}
		if (phaseRef.current !== "idle") return;
		if (engineRef.current === "groq" && keyRef.current.trim() === "") {
			setPanel(true);
			void loadStatus();
			say("Введи ключ Groq у налаштуваннях (console.groq.com/keys)", true);
			return;
		}
		if (engineRef.current === "local") {
			const current = status || (await loadStatus());
			const running = current !== null && current.local && current.local.running === true;
			if (!running) {
				const ok = await startLocal();
				if (!ok) return;
			}
		}
		try {
			const mic = await openMicrophone(deviceRef.current);
			const stream = mic.stream;
			setActiveMic(mic.label || "");
			diag.microphone = mic.label || "";
			void refreshInputs();
			const mime = pickMime();
			const rec = mime === "" ? new window.MediaRecorder(stream) : new window.MediaRecorder(stream, { mimeType: mime });
			recRef.current = rec;
			streamRef.current = stream;
			chunksRef.current = [];
			discardRef.current = false;
			rec.addEventListener("dataavailable", (event) => {
				if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
			});
			rec.addEventListener("stop", () => { void finishRecording(); });
			rec.addEventListener("error", (event) => {
				diag.errors.push("recorder:" + String(event.error || "unknown"));
				say("Помилка запису: " + String(event.error || "unknown"), true);
				release();
				setPhase("idle");
			});
			rec.start(250);
			startedAtRef.current = Date.now();
			setPhase("recording");
			say("Запис 0:00 — натисни ще раз, щоб зупинити");
			timerRef.current = window.setInterval(() => {
				const elapsed = Date.now() - startedAtRef.current;
				if (elapsed >= MAX_RECORD_MS) {
					say("Ліміт 2 хвилини — зупиняю");
					stop();
					return;
				}
				const seconds = Math.floor(elapsed / 1000);
				const text = "Запис " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + " — натисни, щоб зупинити";
				setInfo(text);
			}, 250);
			diag.records += 1;
		} catch (e) {
			release();
			say("Немає доступу до мікрофона: " + String(e && e.message ? e.message : e), true);
		}
	};

	react.useEffect(() => () => {
		const rec = recRef.current;
		if (rec !== null && rec.state !== "inactive") {
			discardRef.current = true;
			try { rec.stop(); } catch { /* unmounting */ }
		}
		if (abortRef.current !== null) {
			try { abortRef.current.abort(); } catch { /* unmounting */ }
		}
		release();
	}, []);

	react.useEffect(() => {
		if (phase !== "recording" && phase !== "working") return () => {};
		const onKey = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			cancel();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [phase]);

	const gpuPresent = status !== null && status.gpu && status.gpu.present === true;
	const local = status !== null && status.local ? status.local : null;
	const localInstalled = local !== null && local.installed === true;
	const localRunning = local !== null && local.running === true;

	const hint = phase === "recording"
		? "Зупинити запис і розпізнати (Esc — скасувати)"
		: phase === "working"
			? "Розпізнаю… (Esc — скасувати)"
			: engine === "local" ? "Голосовий ввід · локальний Whisper" : "Голосовий ввід · Groq Whisper";

	const chooseEngine = (value) => {
		setEngine(value);
		writeSetting(ENGINE_KEY, value);
		if (value === "local") void loadStatus();
	};

	const panelBody = react.createElement("div", { className: "dsv-panel", onMouseDown: (event) => event.stopPropagation() },
		react.createElement("h4", null, "Голосовий ввід"),
		react.createElement("div", { className: "dsv-row" },
			react.createElement("label", null, "Двигун"),
			react.createElement("select", {
				value: engine,
				onChange: (event) => chooseEngine(event.target.value)
			},
				react.createElement("option", { value: "groq" }, "Groq Whisper (за замовчуванням)"),
				react.createElement("option", { value: "local" }, "Локальний faster-whisper")
			)
		),
		react.createElement("div", { className: "dsv-row" },
			react.createElement("label", null, "Мова"),
			react.createElement("select", {
				value: language,
				onChange: (event) => { setLanguage(event.target.value); writeSetting(LANG_KEY, event.target.value); }
			},
				react.createElement("option", { value: "auto" }, "Авто"),
				react.createElement("option", { value: "uk" }, "Українська"),
				react.createElement("option", { value: "ru" }, "Російська"),
				react.createElement("option", { value: "en" }, "English")
			)
		),
		react.createElement("div", { className: "dsv-row" },
			react.createElement("label", null, "Мікрофон"),
			react.createElement("select", {
				value: deviceId,
				disabled: phase !== "idle",
				onChange: (event) => {
					const value = event.target.value;
					setDeviceId(value);
					writeSetting(DEVICE_KEY, value);
					setActiveMic("");
				}
			},
				react.createElement("option", { value: "auto" }, "Авто — найкращий мікрофон"),
				audioInputs.map((d) => react.createElement("option", { key: d.deviceId, value: d.deviceId }, d.label || "Мікрофон")),
				deviceId !== "auto" && !audioInputs.some((d) => d.deviceId === deviceId)
					? react.createElement("option", { value: deviceId }, "Збережений мікрофон (недоступний)")
					: null
			)
		),
		engine === "groq" ? react.createElement("div", null,
			react.createElement("div", { className: "dsv-row" },
				react.createElement("label", null, "Ключ Groq"),
				react.createElement("input", {
					type: "password",
					autoComplete: "off",
					spellCheck: false,
					placeholder: "gsk_…",
					value: groqKey,
					onChange: (event) => {
						const value = event.target.value;
						setGroqKey(value);
						writeSetting(GROQ_KEY, value);
						setKeyCheck("");
					}
				})
			),
			react.createElement("div", { className: "dsv-row" },
				react.createElement("a", { className: "dsv-link", href: "https://console.groq.com/keys", target: "_blank", rel: "noreferrer" }, "console.groq.com/keys"),
				react.createElement("span", { className: "dsv-note", style: { margin: 0 } }, keyCheck === "ok" ? "ключ працює" : keyCheck === "bad" ? "ключ не прийнято" : "ключ зберігається лише у цьому браузері")
			)
		) : react.createElement("div", null,
			react.createElement("div", { className: "dsv-note" },
				gpuPresent
					? "GPU: " + String((status.gpu.names || []).join(", "))
					: "GPU не знайдено — на CPU локальний Whisper працюватиме повільніше."
			),
			react.createElement("div", { className: "dsv-note" },
				localRunning
					? react.createElement("span", { className: "dsv-badge", "data-kind": "ok" }, "працює" + (local.device ? " · " + local.device : "") + (local.model ? " · " + local.model : ""))
					: localInstalled
						? react.createElement("span", { className: "dsv-badge", "data-kind": "warn" }, "не запущено")
						: react.createElement("span", { className: "dsv-badge", "data-kind": "err" }, "не встановлено")
			),
			react.createElement("div", { className: "dsv-actions" },
				localRunning
					? react.createElement("button", { type: "button", className: "dsv-mini", disabled: localBusy, onClick: () => void stopLocal() }, "Зупинити")
					: react.createElement("button", { type: "button", className: "dsv-mini", "data-primary": "", disabled: localBusy || !localInstalled, onClick: () => void startLocal() }, localBusy ? "Запускаю…" : "Увімкнути")
			),
			react.createElement("div", { className: "dsv-note" },
				"Локальний рушій: faster-whisper + ",
				react.createElement("code", null, "large-v3-turbo"),
				". Українська — типова мова розпізнавання; модель уже встановлена локально."
			),
			activeMic !== "" ? react.createElement("div", { className: "dsv-note" }, "Останній запис: " + activeMic) : null
		),
		react.createElement("div", { className: "dsv-actions" },
			engine === "groq" ? react.createElement("button", { type: "button", className: "dsv-mini", disabled: keyCheck === "checking", onClick: () => void checkKey() }, keyCheck === "checking" ? "Перевіряю…" : "Перевірити ключ") : null,
			react.createElement("button", { type: "button", className: "dsv-mini", "data-primary": "", onClick: () => setPanel(false) }, "Готово")
		)
	);

	return react.createElement("span", { className: "dsv-root" },
		react.createElement("button", {
			type: "button",
			className: "dsv-btn",
			title: hint,
			"aria-label": hint,
			disabled: phase === "working" || !supported(),
			"data-on": phase === "recording" ? "" : undefined,
			onClick: () => { if (phase === "recording") stop(); else if (phase !== "working") void start(); }
		}, phase === "recording" ? stopIcon() : micIcon()),
		react.createElement("button", {
			type: "button",
			className: "dsv-btn dsv-gear",
			title: gpuPresent && !localRunning ? "Налаштування голосового вводу · знайдено GPU, доступний локальний Whisper" : "Налаштування голосового вводу",
			"aria-label": "Налаштування голосового вводу",
			onClick: () => { setPanel((value) => !value); if (!panel) { void loadStatus(); void refreshInputs(); } }
		}, gearIcon(),
			gpuPresent && !localRunning ? react.createElement("span", { className: "dsv-dot" }) : null),
		info !== "" ? react.createElement("span", { className: "dsv-info", "data-err": isError ? "" : undefined, title: info }, info) : null,
		panel ? panelBody : null
	);
}

function apply(ctx) {
	ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
		name: "conversation.input.left",
		id: "voice-input",
		order: 100,
		label: "Voice input (Groq Whisper / local faster-whisper)"
	}, VoiceButton));
}

		exports.apply = apply;
		exports.inject = ["slots"];
		return module.exports;
	}
});
