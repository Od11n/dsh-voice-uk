// Host half of dsh-client-voice-input.
//
// Two recognition backends, one local HTTP route (no CORS problems for the browser):
//   * Groq Whisper API   - the default; the browser sends the API key in a header, this file
//                          proxies the multipart request to api.groq.com and never stores it;
//   * local faster-whisper - started on demand from worker/stt_server.py; the plugin offers
//                          it when nvidia-smi reports a GPU.
//
// Routes (same origin as the GUI, so the browser cookie already authorises them):
//   GET  /dsh-voice/status          -> { gpu, local, groq }
//   POST /dsh-voice/local/start     -> starts the python worker, waits for /health
//   POST /dsh-voice/local/stop      -> stops it
//   POST /dsh-voice/check-key       -> checks a Groq key against /v1/models
//   POST /dsh-voice/transcribe?engine=groq|local
//                                   -> body { audio: base64, mime, language? }
//                                      header x-groq-key for the Groq engine
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = resolve(HERE, "..", "worker", "stt_server.py");
// Python + faster-whisper installed for this machine or from the public repo.
// Prefer it explicitly: the Store alias "python" on this PC is only a stub.
// DSH_VOICE_PYTHON can point at any interpreter/venv.
const PYTHON_OVERRIDE = process.env.DSH_VOICE_PYTHON || "";
const LOCAL_PYTHONS = [
	PYTHON_OVERRIDE,
	// installed linked bundle: <root>/bundles/<pkg>/lib -> <root>/tools/voice-venv
	resolve(HERE, "..", "..", "..", "tools", "voice-venv", "Scripts", "python.exe"),
	resolve(HERE, "..", "..", "..", "tools", "voice-venv", "bin", "python"),
	// repository checkout: <repo>/packages/<pkg>/lib -> <repo>/.venv
	resolve(HERE, "..", "..", "..", ".venv", "Scripts", "python.exe"),
	resolve(HERE, "..", "..", "..", ".venv", "bin", "python"),
	resolve(HERE, "..", "..", ".venv", "Scripts", "python.exe"),
	resolve(HERE, "..", "..", ".venv", "bin", "python"),
].filter((p) => p !== "");
const ROUTE = "/dsh-voice";
const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_MODELS = "https://api.groq.com/openai/v1/models";
const GROQ_MODEL = process.env.DSH_VOICE_GROQ_MODEL || "whisper-large-v3-turbo";
const PORT = Number(process.env.DSH_VOICE_STT_PORT || 8791);
const MAX_AUDIO_BYTES = 24 * 1024 * 1024; // Groq accepts up to 25 MB
const MAX_JSON_BYTES = 34 * 1024 * 1024; // base64 overhead
const HEALTH_TIMEOUT_MS = 45_000;

export const inject = ["webServer"];

const state = {
	worker: null,
	status: "stopped", // stopped | starting | running | error
	device: null,
	model: null,
	port: PORT,
	error: "",
	stderr: []
};

let startPromise = null;
let gpuCache = { at: 0, value: null };

function log(ctx, level, message) {
	try {
		const logger = ctx && ctx.logger;
		if (logger && typeof logger[level] === "function") logger[level](message);
	} catch {
		/* logging must never break the plugin */
	}
}

function workerExists() {
	return existsSync(WORKER);
}

function pythonCandidates() {
	const candidates = [];
	for (const python of LOCAL_PYTHONS) if (existsSync(python)) candidates.push(python);
	const system = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
	for (const bin of system) if (!candidates.includes(bin)) candidates.push(bin);
	return candidates;
}

let pythonCache = { at: 0, value: null };

/** First interpreter that answers `--version`, cached for a minute. */
function findPython() {
	const now = Date.now();
	if (pythonCache.value !== null && now - pythonCache.at < 60_000) return pythonCache.value;
	let found = null;
	for (const bin of pythonCandidates()) {
		const probe = spawnSync(bin, ["--version"], { timeout: 4000, windowsHide: true, encoding: "utf8" });
		if (!probe.error && probe.status === 0) {
			found = bin;
			break;
		}
	}
	pythonCache = { at: now, value: found };
	return found;
}

/** nvidia-smi is the cheapest cross-platform "is there a GPU" probe. Cached for a minute. */
function detectGpu() {
	const now = Date.now();
	if (gpuCache.value !== null && now - gpuCache.at < 60_000) return gpuCache.value;
	let value = { present: false, names: [] };
	try {
		const probe = spawnSync("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], {
			timeout: 5000,
			windowsHide: true,
			encoding: "utf8"
		});
		if (!probe.error && probe.status === 0 && typeof probe.stdout === "string") {
			const names = probe.stdout
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => line !== "");
			value = { present: names.length > 0, names };
		}
	} catch {
		/* no nvidia-smi -> no CUDA GPU */
	}
	gpuCache = { at: now, value };
	return value;
}

function pushStderr(chunk) {
	const text = String(chunk || "");
	if (text.trim() === "") return;
	state.stderr.push(text.trim().slice(-500));
	if (state.stderr.length > 20) state.stderr.shift();
}

function sendJson(res, status, body) {
	const text = JSON.stringify(body);
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	res.end(text);
}

async function readJson(req, limit) {
	let size = 0;
	const chunks = [];
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw new Error("too-large");
		chunks.push(chunk);
	}
	const text = Buffer.concat(chunks).toString("utf8");
	return text === "" ? {} : JSON.parse(text);
}

async function probeHealth(timeoutMs) {
	try {
		const res = await fetch(`http://127.0.0.1:${state.port}/health`, {
			signal: AbortSignal.timeout(timeoutMs || 1500),
			cache: "no-store"
		});
		if (!res.ok) return null;
		return await res.json();
	} catch {
		return null;
	}
}

async function waitForWorker(timeoutMs) {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		const health = await probeHealth(1200);
		if (health && health.ok) {
			state.device = health.device || null;
			state.model = health.model || null;
			return health;
		}
		if (state.status === "error") return null;
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 600));
	}
	return null;
}

function stopWorker() {
	const proc = state.worker;
	state.worker = null;
	state.status = "stopped";
	state.device = null;
	state.model = null;
	if (proc !== null) {
		try {
			proc.kill();
		} catch {
			/* already gone */
		}
	}
}

async function startWorker(ctx) {
	if (state.status === "running" && state.worker !== null) {
		return { ok: true, running: true, device: state.device, model: state.model };
	}
	if (startPromise !== null) return startPromise;
	startPromise = (async () => {
		if (!workerExists()) {
			state.status = "error";
			state.error = "worker/stt_server.py is missing from the plugin";
			return { ok: false, error: state.error };
		}
		const python = findPython();
		if (python === null) {
			state.status = "error";
			state.error = "Python 3 was not found in PATH";
			return { ok: false, error: state.error };
		}
		if (state.worker !== null) stopWorker();
		state.status = "starting";
		state.error = "";
		state.stderr = [];

		let proc;
		try {
			proc = spawn(python, [WORKER, "--port", String(state.port)], {
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
				env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" }
			});
		} catch (error) {
			state.status = "error";
			state.error = `cannot spawn ${python}: ${String(error)}`;
			return { ok: false, error: state.error };
		}
		state.worker = proc;
		if (proc.stdout) proc.stdout.on("data", (chunk) => log(ctx, "info", String(chunk).trim()));
		if (proc.stderr) proc.stderr.on("data", pushStderr);
		proc.on("error", (error) => {
			if (state.worker === proc) state.worker = null;
			state.status = "error";
			state.error = `worker error: ${String(error)}`;
		});
		proc.on("exit", (code) => {
			if (state.worker === proc) state.worker = null;
			if (state.status === "starting") {
				state.status = "error";
				state.error = `worker exited with code ${code}`;
			} else if (state.status === "running") {
				state.status = "stopped";
			}
		});

		const health = await waitForWorker(HEALTH_TIMEOUT_MS);
		if (health === null) {
			state.status = "error";
			state.error = state.error || `worker did not answer on 127.0.0.1:${state.port}`;
			const tail = state.stderr.slice(-3).join(" ").trim();
			if (tail !== "" && !state.error.includes(tail)) state.error = state.error + " — " + tail;
			return { ok: false, error: state.error, stderr: state.stderr.slice(-4).join("\n") };
		}
		state.status = "running";
		return { ok: true, running: true, device: state.device, model: state.model };
	})();
	try {
		return await startPromise;
	} finally {
		startPromise = null;
	}
}

/** Proxy one audio clip to Groq. The key is used once and never stored. */
async function transcribeGroq(key, bytes, mime, language) {
	if (!key) throw new Error("Groq API key is not set");
	const form = new FormData();
	form.append("file", new Blob([bytes], { type: mime || "audio/wav" }), "audio.wav");
	form.append("model", GROQ_MODEL);
	form.append("response_format", "json");
	form.append("temperature", "0");
	if (typeof language === "string" && language !== "" && language !== "auto") form.append("language", language);

	const res = await fetch(GROQ_URL, {
		method: "POST",
		headers: { authorization: `Bearer ${key}` },
		body: form
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const message = data?.error?.message || `Groq HTTP ${res.status}`;
		throw new Error(message);
	}
	return { text: data.text || "", language: data.language || null };
}

/** Proxy one audio clip to the local faster-whisper worker. */
async function transcribeLocal(bytes, mime, language) {
	if (state.status !== "running") throw new Error("local Whisper is not running");
	const res = await fetch(`http://127.0.0.1:${state.port}/transcribe`, {
		method: "POST",
		headers: { "content-type": mime || "application/wav", "x-language": language || "" },
		body: bytes,
		signal: AbortSignal.timeout(180_000)
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data?.error || `local worker HTTP ${res.status}`);
	return { text: data.text || "", language: data.language || null };
}

export function apply(ctx) {
	ctx.effect(
		() => {
			const stop = ctx.webServer.register({
				kind: "prefix",
				path: ROUTE,
				handler: async (req, res) => {
					try {
						const url = new URL(String(req.url), "http://localhost");
						const path = url.pathname;

						if (path === `${ROUTE}/status` && req.method === "GET") {
							sendJson(res, 200, {
								ok: true,
								gpu: detectGpu(),
								local: {
									installed: workerExists() && findPython() !== null,
									running: state.status === "running",
									status: state.status,
									device: state.device,
									model: state.model,
									port: state.port,
									error: state.error
								},
								groq: { model: GROQ_MODEL }
							});
							return;
						}

						if (path === `${ROUTE}/local/start` && req.method === "POST") {
							const result = await startWorker(ctx);
							sendJson(res, result.ok ? 200 : 500, result);
							return;
						}

						if (path === `${ROUTE}/local/stop` && req.method === "POST") {
							stopWorker();
							sendJson(res, 200, { ok: true, running: false });
							return;
						}

						if (path === `${ROUTE}/check-key` && req.method === "POST") {
							const key = String(req.headers["x-groq-key"] || "");
							if (key === "") {
								sendJson(res, 400, { ok: false, error: "empty key" });
								return;
							}
							try {
								const probe = await fetch(GROQ_MODELS, {
									headers: { authorization: `Bearer ${key}` },
									signal: AbortSignal.timeout(12_000)
								});
								if (probe.ok) sendJson(res, 200, { ok: true });
								else if (probe.status === 401) sendJson(res, 401, { ok: false, error: "401: key rejected" });
								else sendJson(res, 200, { ok: probe.ok, status: probe.status });
							} catch (error) {
								sendJson(res, 200, { ok: false, error: String(error?.message || error) });
							}
							return;
						}

						if (path === `${ROUTE}/transcribe` && req.method === "POST") {
							const engine = url.searchParams.get("engine") || "groq";
							let body;
							try {
								body = await readJson(req, MAX_JSON_BYTES);
							} catch {
								sendJson(res, 400, { ok: false, error: "bad JSON body" });
								return;
							}
							const audio = typeof body.audio === "string" ? body.audio : "";
							if (audio === "") {
								sendJson(res, 400, { ok: false, error: "audio is empty" });
								return;
							}
							const bytes = Buffer.from(audio, "base64");
							if (bytes.length === 0 || bytes.length > MAX_AUDIO_BYTES) {
								sendJson(res, 400, { ok: false, error: "audio must be 1 byte - 24 MiB" });
								return;
							}
							const started = Date.now();
							try {
								const result = engine === "local"
									? await transcribeLocal(bytes, body.mime, body.language)
									: await transcribeGroq(String(req.headers["x-groq-key"] || ""), bytes, body.mime, body.language);
								sendJson(res, 200, {
									ok: true,
									engine,
									text: result.text,
									language: result.language,
									ms: Date.now() - started
								});
							} catch (error) {
								const status = engine === "local" && state.status !== "running" ? 409 : 502;
								sendJson(res, status, { ok: false, engine, error: String(error?.message || error) });
							}
							return;
						}

						sendJson(res, 404, { ok: false, error: "unknown route" });
					} catch (error) {
						try {
							sendJson(res, 500, { ok: false, error: String(error?.message || error) });
						} catch {
							/* socket already closed */
						}
					}
				}
			});
			return () => {
				stopWorker();
				try {
					stop();
				} catch {
					/* already disposed */
				}
			};
		},
		"voice-input: routes and local worker"
	);
}
