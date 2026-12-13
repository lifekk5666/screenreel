// Studio server: zero-dependency node:http, bound to 127.0.0.1:5188.
// Serves the Vue workbench (studio/web/dist), the script/clip/generate API, and SSE job events.
// Run: npm run build:web && npm run studio  ->  http://127.0.0.1:5188
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { runPipeline, dataDir, scriptPath, clipPath, readScript, probeClip, removeVideoFromRegistry, SLUG_RE, SEG_RE } from "./pipeline.mjs";

const PORT = Number(process.env.SCREENREEL_PORT || process.env.PORT || 5188);
const HOST = "127.0.0.1";
const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
// Vue + Vite workbench. `npm run build:web` emits studio/web/dist; the server serves
// that build with an SPA fallback. In development, `npm run dev:web` runs Vite on 5189
// and proxies /api + /media here, so this dist path is only used for the built app.
const UI_DIR = path.join(import.meta.dirname, "web", "dist");
const AGENTS_WORK = path.join(import.meta.dirname, "agents-work");
const OUTPUT_DIR = path.join(PROJECT_ROOT, "output");
const UPLOAD_CAP = 1024 * 1024 * 1024; // 1 GB per clip
const CONFIG_FILE = path.join(import.meta.dirname, "config.json");
// The project ships its own FFmpeg (tools/bin). Prepend it to PATH so ffprobe/ffmpeg
// resolve even when the shell that launched `npm run studio` has none on PATH.
const BUNDLED_FFMPEG = path.join(PROJECT_ROOT, "tools", "bin");
if (fs.existsSync(path.join(BUNDLED_FFMPEG, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"))) {
  process.env.PATH = BUNDLED_FFMPEG + path.delimiter + (process.env.PATH || "");
}

// Remotion needs a Chromium. Without an explicit --browser-executable it tries to
// download chrome-headless-shell, which hangs forever on a machine without network.
// Studio's own recording agent already uses Playwright's Chromium, so reuse anything
// that is already installed and only fall back to a system Chrome.
function findBrowserExecutable() {
  const candidates = [];
  if (process.env.SCREENREEL_BROWSER) candidates.push(process.env.SCREENREEL_BROWSER);
  const pwCache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || "", "ms-playwright")
      : process.platform === "darwin"
        ? path.join(process.env.HOME || "", "Library", "Caches", "ms-playwright")
        : path.join(process.env.HOME || "", ".cache", "ms-playwright"));
  try {
    for (const dir of fs.readdirSync(pwCache)) {
      if (!dir.startsWith("chromium-")) continue;
      for (const rel of [
        ["chrome-win", "chrome.exe"],
        ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
        ["chrome-linux", "chrome"],
      ]) {
        candidates.push(path.join(pwCache, dir, ...rel));
      }
    }
  } catch {}
  if (process.platform === "win32") {
    candidates.push(
      path.join(process.env.PROGRAMFILES || "C:/Program Files", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env["PROGRAMFILES(X86)"] || "C:/Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env.PROGRAMFILES || "C:/Program Files", "Microsoft", "Edge", "Application", "msedge.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }
  return candidates.find((p) => {
    try {
      return p && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  }) || null;
}
const BROWSER_EXECUTABLE = findBrowserExecutable();
// The render engine reads render.browserExecutable from this config. Nail it down at
// startup so a render never falls into "download chrome-headless-shell" (which just
// hangs without network), while still letting a user-set value win.
if (BROWSER_EXECUTABLE) {
  try {
    const cfgPath = path.join(PROJECT_ROOT, "openvidstudio.config.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    if (!cfg.render?.browserExecutable) {
      cfg.render = { ...(cfg.render || {}), browserExecutable: BROWSER_EXECUTABLE };
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
    }
  } catch {}
}

// The narration engine shells out to `edge-tts` (or `python -m edge_tts`). The bare
// `python` on PATH may be a base interpreter without it (e.g. Anaconda base) while a
// project venv/conda env has it. Find an interpreter that can import edge_tts and put
// it — plus its Scripts/bin dir, where the `edge-tts` launcher lives — first on PATH.
const { spawnSync } = await import("node:child_process");
function canImportEdgeTts(py) {
  try {
    return spawnSync(py, ["-c", "import edge_tts"], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}
function wireEdgeTts() {
  const exe = process.platform === "win32" ? "python.exe" : "python";
  const envs = (dir) => {
    // Conda/named-envs next to a base interpreter: <base>/envs/*/python(.exe).
    try {
      return fs
        .readdirSync(path.join(dir, "envs"), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(dir, "envs", e.name, exe))
        .filter((p) => fs.existsSync(p));
    } catch {
      return [];
    }
  };
  const direct = [process.env.SCREENREEL_PYTHON, process.platform === "win32" ? "python" : "python3", "python"].filter(Boolean);
  // Expand each `python` on PATH to its real dir's envs, and discover the base dir too.
  const candidates = [...direct];
  for (const py of direct) {
    try {
      const r = spawnSync(process.platform === "win32" ? "where" : "which", [py], { encoding: "utf8" });
      for (const line of String(r.stdout || "").split(/\r?\n/).filter(Boolean)) {
        candidates.push(...envs(path.dirname(line.trim())));
      }
    } catch {}
  }
  for (const py of [...new Set(candidates)]) {
    if (!canImportEdgeTts(py)) continue;
    // Put the env's Scripts/bin (where the `edge-tts` launcher lives) + the env itself first.
    const dir = path.dirname(py);
    const scripts = process.platform === "win32" ? "Scripts" : "bin";
    const prefix = [path.join(dir, scripts), dir].filter((p) => fs.existsSync(p)).join(path.delimiter);
    if (prefix) process.env.PATH = prefix + path.delimiter + (process.env.PATH || "");
    return py;
  }
  return null;
}
const EDGE_TTS_PYTHON = wireEdgeTts();
// Optional .env fallback for the model config, read before anything is saved in the UI.
const ENV_FILES = [path.join(PROJECT_ROOT, ".env")];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
};

// ---------------------------------------------------------------- jobs ------
const jobs = new Map();
let running = null;
const queue = [];

function broadcast(jobId, event) {
  const job = jobs.get(jobId);
  if (!job) return;
  for (const res of job.clients) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
}

function createJob(slug, draft, kind) {
  const job = {
    id: randomUUID().slice(0, 8),
    slug,
    draft,
    kind,
    status: "running",
    steps: {},
    logs: [],
    logStages: [],
    currentStage: null,
    progress: null,
    error: null,
    startedAt: Date.now(),
    endedAt: null,
    clients: new Set(),
  };
  jobs.set(job.id, job);
  if (jobs.size > 200) {
    const oldest = jobs.keys().next().value;
    if (oldest !== job.id) jobs.delete(oldest);
  }
  return job;
}

function makeEmit(job) {
  return (type, data) => {
    if (type === "step") {
      const prev = job.steps[data.id] || {};
      const patch = { ...prev, status: data.status, out: data.out ?? prev.out };
      if (data.status === "running") {
        patch.startedAt = Date.now();
        job.currentStage = data.id;
      }
      if (data.status === "done" || data.status === "failed") patch.ms = Date.now() - (prev.startedAt || Date.now());
      job.steps[data.id] = patch;
    } else if (type === "step-meta") {
      // label / hint / weight describe what the stage does before it runs; they are
      // what lets the UI show a meaningful card instead of a bare id.
      const prev = job.steps[data.id] || {};
      job.steps[data.id] = {
        ...prev,
        label: data.label ?? prev.label,
        hint: data.hint ?? prev.hint,
        weight: data.weight ?? prev.weight,
      };
      if (data.status) job.steps[data.id].status = data.status;
    } else if (type === "step-progress") {
      const prev = job.steps[data.id] || {};
      job.steps[data.id] = { ...prev, done: data.done, total: data.total, item: data.item ?? null };
    } else if (type === "log") {
      // data may be a plain string or { message, stage }. Keep both a flat text log
      // (job.logs, for the raw tail view) and the stage tag (for each card's own slice).
      const message = typeof data === "string" ? data : data?.message ?? "";
      const stage = (typeof data === "object" && data?.stage) || job.currentStage || null;
      job.logs.push(String(message));
      job.logStages.push(stage);
      if (job.logs.length > 1000) {
        job.logs.splice(0, job.logs.length - 1000);
        job.logStages.splice(0, job.logStages.length - 1000);
      }
      broadcast(job.id, { type: "log", message: String(message), stage });
      return;
    } else if (type === "progress") {
      job.progress = data;
    }
    broadcast(job.id, { type, ...data });
  };
}

function startJob(slug, draft, kind = "generate") {
  const job = createJob(slug, draft, kind);
  runJob(job, makeEmit(job));
  return job;
}

// Agent job: no video exists yet (slug is unknown until import), so the job is
// keyed only by id. It occupies `running` like any other job.
function startAgentJob(agentInput) {
  const job = createJob(null, false, "agent");
  job.agentInput = agentInput;
  job.agentSegments = [];
  runJob(job, makeEmit(job));
  return job;
}

async function runJob(job, emit) {
  try {
    if (job.kind === "autofill") await runAutofillJob(job, emit);
    else if (job.kind === "agent") await runAgentJob(job, emit);
    else {
      // The cover doubles as the first frame, so settle its slogan before any scene is
      // generated. Failing here must not fail the render: ensureCoverSlogan degrades.
      const log = (msg) => emit("log", msg);
      await ensureCoverSlogan(job.slug, log).catch((e) => log(`封面标语生成失败：${e.message}`));
      const result = await runPipeline(job.slug, { draft: job.draft }, emit);
      job.result = result;
    }
    job.status = "done";
    job.endedAt = Date.now();
    broadcast(job.id, { type: "done", elapsed: job.endedAt - job.startedAt, slug: job.result?.slug ?? job.slug ?? null });
  } catch (e) {
    job.status = "failed";
    job.error = e.message || String(e);
    job.endedAt = Date.now();
    broadcast(job.id, { type: "error", message: job.error });
  } finally {
    for (const res of job.clients) res.end();
    job.clients.clear();
    running = null;
    if (queue.length) {
      const next = queue.shift();
      running = startJob(next.slug, next.draft);
    }
  }
}

// Autofill drafts narration for empty segments, one segment at a time, writing
// script.json after each so the UI can show copy landing in as it is produced.
async function runAutofillJob(job, emit) {
  const slug = job.slug;
  const cfg = loadModelConfig();
  if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) throw new Error("请先在「模型设置」里配置补文案模型");
  const script = readScript(slug);
  const empty = script.segments.filter((s) => !s.vo.trim());
  if (!empty.length) throw new Error("所有段落都已有文案，不需要补");
  emit("autofill-total", { total: empty.length });
  const errors = [];
  let prev = script.segments.find((s) => s.vo.trim())?.vo || "";
  for (const s of empty) {
    emit("autofill-start", { id: s.id });
    try {
      const clipFile = clipPath(slug, s.id);
      if (!fs.existsSync(clipFile)) throw new Error("还没有上传素材");
      const frames = await extractFrames(clipFile);
      s.vo = await aiCaption(cfg, {
        title: script.title,
        index: script.segments.indexOf(s) + 1,
        total: script.segments.length,
        prev,
        frames,
        actions: summarizeActions(s.steps),
      });
      prev = s.vo;
      saveSegmentVo(slug, s.id, s.vo);
      emit("autofill-seg", { id: s.id, vo: s.vo });
    } catch (e) {
      errors.push(`${s.id}: ${e.message}`);
      emit("autofill-error", { id: s.id, message: e.message });
    }
  }
  if (errors.length && errors.length === empty.length) throw new Error(`补文案全部失败：${errors.join("；")}`);
  job.filled = empty.length - errors.length;
  job.errors = errors;
}

// ------------------------------------------------------------- agent job ----
// Drives the embedded Python recording agent. The agent prints one JSON object
// per line on stdout; we translate those into the same step/log/progress events
// the rest of the UI already understands, and the agent imports its clips by
// POSTing back to /api/videos/import.
// The recording agent's three phases, with what each one does and how much of the
// run it accounts for. Same {label, hint, weight} shape the generation pipeline
// sends, so one UI model renders both jobs.
const AGENT_PHASES = {
  explore: { label: "探索页面", hint: "打开目标网址，理解页面结构并拆成章节", weight: 20 },
  record: { label: "逐章录制", hint: "按章节逐段录屏，各章并行", weight: 75 },
  report: { label: "导入建段落", hint: "把录好的片段建成可编辑的段落", weight: 5 },
};

function handleAgentEvent(ev, emit, job, setSlug) {
  switch (ev.type) {
    case "phase":
    case "step": {
      const id = ev.id || ev.phase || "phase";
      const meta = AGENT_PHASES[id];
      if (meta) emit("step-meta", { id, ...meta });
      else if (ev.label || ev.phase) emit("step-meta", { id, label: ev.label || ev.phase });
      emit("step", { id, status: ev.status || (ev.type === "phase" ? "done" : "running") });
      break;
    }
    case "chapter-start":
      emit("step-meta", { id: ev.id, label: `章节 ${ev.id}${ev.label ? " · " + ev.label : ""}` });
      emit("step", { id: ev.id, status: "running" });
      emit("log", `[${ev.id}] > 录制${ev.label ? "：" + ev.label : ""}`);
      break;
    case "chapter-done":
      if (Array.isArray(job.agentSegments) && ev.clipPath) {
        job.agentSegments.push({
          clipPath: ev.clipPath,
          label: ev.label || "",
          vo: ev.vo || "",
          sourceUrl: ev.sourceUrl || "",
          steps: ev.steps || null,
          takePath: ev.takePath || null,
        });
      }
      emit("step", { id: ev.id, status: "done", out: ev });
      emit("log", `[${ev.id}] OK 完成${ev.clipPath ? " -> " + path.basename(ev.clipPath) : ""}`);
      break;
    case "chapter-failed":
      emit("step", { id: ev.id, status: "failed" });
      emit("log", `[${ev.id}] X 录制失败：${ev.error || "未知错误"}`);
      break;
    case "progress":
      emit("progress", ev);
      break;
    case "log":
      emit("log", ev.message || ev.text || "");
      break;
    case "done":
      if (ev.slug) setSlug(ev.slug);
      job.agentAutoGenerate = ev.autoGenerate;
      break;
    case "error":
      emit("log", `✘ ${ev.message || "agent 出错"}`);
      break;
    default:
      emit("log", JSON.stringify(ev));
  }
}

async function runAgentJob(job, emit) {
  const { title, url, goal, storageState, autoGenerate = true } = job.agentInput;
  const workDir = path.join(PROJECT_ROOT, "studio", "agents-work", job.id);
  fs.mkdirSync(workDir, { recursive: true });

  let targetDuration = 60;
  try {
    targetDuration = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "openvidstudio.config.json"), "utf8")).targetDurationSeconds || 60;
  } catch {}

  const inputFile = path.join(workDir, "input.json");
  fs.writeFileSync(
    inputFile,
    JSON.stringify(
      {
        title,
        url,
        goal,
        storageState: storageState ? path.resolve(PROJECT_ROOT, storageState) : null,
        configPath: CONFIG_FILE,
        targetDurationSeconds: targetDuration,
        workDir,
        projectRoot: PROJECT_ROOT,
        apiBase: `http://${HOST}:${PORT}`,
        autoGenerate: autoGenerate !== false,
      },
      null,
      2
    )
  );

  const PY = process.env.SCREENREEL_PYTHON || "python";
  const agentsDir = path.join(PROJECT_ROOT, "agents");
  emit("log", `启动录制 agent：${PY} -m screenreel_agent`);

  let slug = null;
  const stderrChunks = [];
  await new Promise((resolve, reject) => {
    const child = spawn(PY, ["-m", "screenreel_agent", "--input", inputFile], {
      cwd: agentsDir,
      env: { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
      windowsHide: true,
    });
    let buf = "";
    const drain = (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          emit("log", line);
          continue;
        }
        handleAgentEvent(ev, emit, job, (s) => (slug = s));
      }
    };
    child.stdout.on("data", (d) => drain(d.toString("utf8")));
    child.stderr.on("data", (d) => {
      const s = d.toString("utf8");
      stderrChunks.push(s);
      emit("log", s.trimEnd());
    });
    child.on("error", (e) =>
      reject(
        new Error(
          `无法启动 Python（${PY}）：${e.message}。请安装 Python 3.10+，或用环境变量 SCREENREEL_PYTHON 指向解释器，并 pip install -r agents/requirements.txt`
        )
      )
    );
    child.on("close", (code) => {
      const rest = buf.trim();
      if (rest) {
        try {
          handleAgentEvent(JSON.parse(rest), emit, job, (s) => (slug = s));
        } catch {
          emit("log", rest);
        }
      }
      // Do not reject on a non-zero exit: the agent can die on a Windows encoding quirk in
      // a subprocess before its own import step. runAgentJob tries a server-side import of
      // the chapters it already reported, then only fails if nothing was imported.
      job.agentExitCode = code;
      job.agentStderrTail = stderrChunks.join("").trim().split("\n").slice(-8).join("\n");
      resolve();
    });
  });

  // Server-side fallback import: if the agent never emitted its own `done` (it can crash
  // on a Windows GBK encoding quirk in a subprocess), build the video from the chapters
  // it already reported. This keeps "AI 录制" one-click even when the tail step dies.
  if (!slug && Array.isArray(job.agentSegments) && job.agentSegments.length) {
    try {
      const importBody = {
        title,
        url,
        urls: job.agentInput.urls || [url],
        segments: job.agentSegments.map((s) => ({
          vo: s.vo,
          clipPath: path.relative(PROJECT_ROOT, s.clipPath),
          label: s.label,
          sourceUrl: s.sourceUrl,
          steps: s.steps,
          takePath: s.takePath ? path.relative(PROJECT_ROOT, s.takePath) : null,
        })),
      };
      const resp = await fetch(`http://127.0.0.1:${PORT}/api/videos/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(importBody),
      });
      const j = await resp.json();
      if (resp.ok && j.slug) {
        slug = j.slug;
        job.slug = slug;
        emit("log", `已兜底导入：${slug}`);
      } else {
        emit("log", `兜底导入失败：${j.error || resp.status}`);
      }
    } catch (e) {
      emit("log", `兜底导入失败：${e.message}`);
    }
  }
  job.result = { slug };
  if (slug) emit("agent-done", { slug });
  const wantGenerate = job.agentAutoGenerate !== undefined ? job.agentAutoGenerate : autoGenerate;
  if (slug && wantGenerate && !queue.length) queue.push({ slug, draft: false });
  emit("log", slug ? `导入完成，视频 slug：${slug}` : "agent 未产出视频");
  if (!slug && job.agentExitCode) {
    throw new Error(job.agentStderrTail || `录制 agent 退出码 ${job.agentExitCode}`);
  }
  return { slug };
}

function saveSegmentVo(slug, segId, vo) {
  const script = readScript(slug);
  const seg = script.segments.find((s) => s.id === segId);
  if (!seg) return;
  seg.vo = vo;
  fs.writeFileSync(scriptPath(slug), JSON.stringify(script, null, 2));
}

// ------------------------------------------------------------- helpers ------
function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(s);
}

function readBody(req, cap) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > cap) {
        reject(Object.assign(new Error("上传内容超过大小限制"), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// One short line for the cover. Same model config as the caption writer, but a single
// text-only call: the cover is generated for every video, including ones the user wrote
// by hand, so it must not depend on the caption pass having run.
async function aiCoverSlogan(cfg, { title, firstVo, labels }) {
  const prompt =
    `这是一条竖屏解说视频。标题：${title}。\n` +
    (firstVo ? `第一段口播：${firstVo}\n` : "") +
    (labels?.length ? `章节：${labels.join(" / ")}\n` : "") +
    `请为它的封面写一句中文标语：12~22 字，口语化、有信息量，能一眼说清这个东西好在哪；` +
    `不要引号、不要标点结尾、不要emoji、不要换行，只输出这一句。`;
  const r = await fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model: cfg.model, messages: [{ role: "user", content: prompt }], temperature: 0.8 }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error(`模型接口返回 ${r.status}`);
  const j = await r.json();
  const text = j.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("模型返回为空");
  return text.replace(/^["「'《]+|["」'》]+$/g, "").replace(/\s*\n+\s*/g, " ").slice(0, 40);
}

// The cover falls back to the first segment's own copy, so a video never renders a
// cover with an empty slogan just because no model is configured.
async function ensureCoverSlogan(slug, log) {
  const script = readScript(slug);
  if (script.coverSlogan && script.coverSlogan.trim()) return script.coverSlogan;
  const firstVo = (script.segments.find((s) => s.vo && s.vo.trim())?.vo || "").trim();
  let slogan = "";
  try {
    const cfg = loadModelConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) throw new Error("未配置模型");
    slogan = await aiCoverSlogan(cfg, {
      title: script.title,
      firstVo,
      labels: script.segments.map((s) => s.label).filter(Boolean),
    });
    log(`封面标语: ${slogan}`);
  } catch (e) {
    slogan = firstVo.slice(0, 24);
    log(`封面标语用首段文案兜底（${e.message}）`);
  }
  script.coverSlogan = slogan || script.title;
  fs.writeFileSync(scriptPath(slug), JSON.stringify(script, null, 2));
  return script.coverSlogan;
}

function listSlugs() {
  const root = path.join(PROJECT_ROOT, "studio", "videos");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((d) => SLUG_RE.test(d) && fs.existsSync(scriptPath(d)));
}

// Derives a free slug from a title (imported videos must never collide).
function uniqueSlug(title) {
  let base = String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!base) base = `v-${Date.now().toString(36)}`;
  const taken = new Set(listSlugs());
  let slug = base;
  let n = 2;
  while (taken.has(slug)) slug = `${base.slice(0, 36)}-${n++}`;
  return slug;
}

// Clip facts (dimensions/frames/fps) are probed once at upload time and stored on
// the segment, so video listing never shells out to ffprobe.
function saveClipInfo(slug, segId, info) {
  const script = readScript(slug);
  const seg = script.segments.find((s) => s.id === segId);
  if (!seg) return;
  seg.info = info;
  fs.writeFileSync(scriptPath(slug), JSON.stringify(script, null, 2));
}

// ---------------------------------------------------- model config ----------
// The caption-writing model config lives in studio/config.json (plain local file).
// Before it is ever saved, defaults are derived from the project .env's DashScope
// section so a fresh setup works without retyping values that are already there.
function envDefaults() {
  for (const file of ENV_FILES) {
    try {
      const txt = fs.readFileSync(file, "utf8");
      const get = (k) => new RegExp(`^${k}=(.*)$`, "m").exec(txt)?.[1]?.trim() || "";
      if (get("DASHSCOPE_API_KEY")) {
        return {
          baseUrl: get("DASHSCOPE_API_BASE") || "https://dashscope.aliyuncs.com/compatible-mode/v1",
          apiKey: get("DASHSCOPE_API_KEY"),
          model: get("DASHSCOPE_VLM_MODEL") || "qwen-vl-max",
          source: "env",
        };
      }
    } catch {}
  }
  return { baseUrl: "", apiKey: "", model: "", source: "none" };
}

function loadModelConfig() {
  try {
    return { ...JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")), source: "saved" };
  } catch {
    return envDefaults();
  }
}

const maskKey = (k) => (k ? `••••••${k.slice(-4)}` : "");

async function extractFrames(clipFile) {
  const meta = await probeClip(clipFile);
  if (!meta || !meta.frames) throw new Error("无法从素材抽帧（没有视频轨）");
  const seconds = meta.frames / (meta.fps || 30);
  const tmp = path.join(import.meta.dirname, "videos", ".frame.jpg");
  const frames = [];
  for (const f of [0.15, 0.5, 0.85]) {
    const t = Math.max(0.05, Math.min(seconds - 0.15, seconds * f));
    await new Promise((ok, no) => {
      const p = spawn("ffmpeg", ["-y", "-v", "error", "-ss", String(t), "-i", clipFile, "-frames:v", "1", "-vf", "scale=768:-2", "-q:v", "5", tmp]);
      p.on("error", no);
      p.on("close", (c) => (c === 0 ? ok() : no(new Error(`ffmpeg 抽帧失败 (${c})`))));
    });
    frames.push(fs.readFileSync(tmp).toString("base64"));
  }
  fs.rmSync(tmp, { force: true });
  return frames;
}

// Turn a recorded screenplay step list into the one-line interaction summary the caption
// model reads. Only the actions a viewer can actually see on screen are kept.
function summarizeActions(steps) {
  if (!Array.isArray(steps)) return [];
  const out = [];
  for (const step of steps) {
    const [kind, v] = Object.entries(step)[0] || [];
    if (!kind) continue;
    if (kind === "goto") {
      try {
        out.push(`打开 ${new URL(v).host}${new URL(v).pathname.replace(/\/$/, "")}`);
      } catch {
        out.push("打开页面");
      }
    } else if (kind === "click") out.push(`点击「${shortTarget(v)}」`);
    else if (kind === "type") out.push(`在「${shortTarget(step.into)}」输入「${String(v).slice(0, 20)}」`);
    else if (kind === "press") out.push(`按键 ${v}`);
    else if (kind === "hover") out.push(`悬停「${shortTarget(v)}」`);
    else if (kind === "scroll") out.push("滚动页面");
    else if (kind === "select") out.push(`选择「${String(v).slice(0, 16)}」`);
    else if (kind === "highlight" || kind === "callout") out.push(`标注「${String(step.text || v).slice(0, 20)}」`);
  }
  // A wall of type/scroll steps reads as noise; keep the shape of the interaction.
  return out.filter((s, i) => s !== out[i - 1]);
}

// "role=link[name='Issues']" -> "Issues": the model only needs the human part.
function shortTarget(target) {
  const s = String(target ?? "");
  const name = /name=(['"])(.*)\1/.exec(s)?.[2] || /^(?:text|label|placeholder|testid)=(.+)$/.exec(s)?.[1] || s;
  return String(name).replace(/^role=\w+/, "").replace(/[\[\]'"]/g, "").trim().slice(0, 24);
}

async function aiCaption(cfg, { title, index, total, prev, frames, actions }) {
  // The model used to see only three stills, so it wrote what the scene "should" show
  // rather than what this recording actually shows. Hand it the recorded step list too:
  // the narration then describes the interaction that is really on screen.
  const actionLine = actions?.length
    ? `这一段录屏里实际做过的操作（按时序）：${actions.join(" → ")}。请让文案描述这些正在发生的动作，不要写画面之外的内容。\n`
    : "";
  const content = [
    {
      type: "text",
      text:
        `这是一条竖屏解说视频第 ${index}/${total} 段的画面（三帧截图）。视频标题：${title}。` +
        (prev ? `上一段的口播是：「${prev}」，这段要衔接上一段。` : `这是第一段，开头别用「大家好」之类的客套话。`) +
        actionLine +
        `\n请看着画面为这一段写一句中文口播文案：40~80字，口语化、有信息量；只描述和解释画面里真实可见的内容，不要编造画面之外的细节；只输出文案本身，不要引号、前缀、说明或换行。`,
    },
    ...frames.map((b64) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${b64}` } })),
  ];
  const r = await fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model: cfg.model, messages: [{ role: "user", content }], temperature: 0.7 }),
    signal: AbortSignal.timeout(90000),
  });
  if (!r.ok) throw new Error(`模型接口返回 ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const text = j.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("模型返回为空");
  return text.replace(/^["「'《]+|["」'》]+$/g, "").replace(/\s*\n+\s*/g, " ");
}

const mtimeMs = (file) => {
  try {
    return Math.round(fs.statSync(file).mtimeMs);
  } catch {
    return 0;
  }
};

// `light` is what the video list uses: existence + cached facts only, never
// shelling out to ffprobe/ffmpeg. Detail reads (one video) may probe and build
// a missing thumbnail. Both stamp media URLs with the file mtime so a re-uploaded
// clip busts the browser cache instead of showing the previous frame.
async function videoSummary(slug, light = false) {
  const script = readScript(slug);
  const segments = [];
  for (const s of script.segments) {
    const clip = clipPath(slug, s.id);
    const hasClip = fs.existsSync(clip);
    let clipInfo = s.info || null;
    if (hasClip && !clipInfo && !light) {
      try {
        clipInfo = await probeClip(clip);
        if (clipInfo) saveClipInfo(slug, s.id, clipInfo); // lazy backfill, one probe per clip ever
      } catch {
        clipInfo = null;
      }
    }
    const thumbFile = path.join(dataDir(slug), "clips", `${s.id}.jpg`);
    if (hasClip && clipInfo && !light && !fs.existsSync(thumbFile)) {
      await makeThumb(clip, thumbFile, clipInfo);
    }
    const hasThumb = hasClip && fs.existsSync(thumbFile);
    segments.push({
      id: s.id,
      vo: s.vo,
      label: s.label || null,
      hasClip,
      clipInfo,
      clipVersion: hasClip ? mtimeMs(clip) : 0,
      thumb: hasThumb ? `/media/clip/${slug}/${s.id}.jpg?v=${mtimeMs(thumbFile)}` : null,
    });
  }
  const out = (f) => fs.existsSync(path.join(OUTPUT_DIR, f));
  const activeJob = [...jobs.values()].find((j) => j.slug === slug && j.status === "running");
  // Timestamps a library card can show. All from statSync, so the light list stays cheap:
  // createdAt, updatedAt (script last edited) and finishedAt (newest output mtime).
  const scriptMtime = mtimeMs(scriptPath(slug));
  const outputFiles = [`${slug}-final.mp4`, `${slug}-draft.mp4`, `${slug}.mp4`].map((f) => path.join(OUTPUT_DIR, f));
  const finishedAt = Math.max(0, ...outputFiles.map((f) => mtimeMs(f)));
  return {
    slug,
    title: script.title,
    segments,
    createdAt: scriptMtime,
    updatedAt: scriptMtime,
    finishedAt: finishedAt || null,
    outputs: {
      draft: out(`${slug}-draft.mp4`),
      raw: out(`${slug}.mp4`),
      final: out(`${slug}-final.mp4`),
      poster: out(`${slug}-poster.jpg`),
      share: out(`${slug}-share.mp4`),
    },
    jobId: activeJob?.id ?? null,
  };
}

async function makeThumb(clipFile, thumbFile, info) {
  const t = Math.min(0.5, (info.frames / (info.fps || 30)) / 3);
  await new Promise((ok) => {
    const p = spawn("ffmpeg", ["-y", "-v", "error", "-ss", String(t), "-i", clipFile, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4", thumbFile]);
    p.on("error", ok);
    p.on("close", ok);
  }).catch(() => {});
}

function cacheFor(file, pathname = "") {
  const ext = path.extname(file).toLowerCase();
  // Vite fingerprints /assets/* with a content hash: safe to cache forever.
  if (pathname.startsWith("/assets/") && /-[A-Za-z0-9_]{8,}\./.test(pathname)) {
    return "public, max-age=31536000, immutable";
  }
  if (ext === ".woff2" || ext === ".woff") return "public, max-age=31536000, immutable";
  if (ext === ".jpg" || ext === ".jpeg" || ext === ".png" || ext === ".webp" || ext === ".svg") return "public, max-age=86400";
  if (ext === ".mp4" || ext === ".mp3") return "public, max-age=3600";
  return "no-cache";
}

function serveFile(res, req, file, pathname = "") {
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const cache = cacheFor(file, pathname);
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range) {
    const [, a, b] = range;
    let start = a === "" ? null : parseInt(a, 10);
    let end = b === "" ? null : parseInt(b, 10);
    if (start === null) {
      start = Math.max(0, size - parseInt(b, 10));
      end = size - 1;
    } else if (end === null || end >= size) {
      end = size - 1;
    }
    if (isNaN(start) || start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Cache-Control": cache,
    });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": size,
    "Accept-Ranges": "bytes",
    "Cache-Control": cache,
  });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

// --------------------------------------------------------------- routes -----
async function route(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const m = req.method;

  // static UI (Vue build) --------------------------------------------------
  // Vite emits hashed assets under /assets/, which are immutable; everything else
  // is an SPA route that must fall back to index.html.
  if ((m === "GET" || m === "HEAD") && p.startsWith("/assets/")) {
    const rel = p.slice(1).replace(/\.\./g, "");
    const file = path.join(UI_DIR, rel);
    if (fs.existsSync(file)) return serveFile(res, req, file, p);
    return json(res, 404, { error: "not found" });
  }
  if ((m === "GET" || m === "HEAD") && p !== "/api" && !p.startsWith("/api/") && !p.startsWith("/media/")) {
    // Direct hit on a real file in dist (favicon, robots, …), else SPA fallback.
    const rel = p.slice(1).replace(/\.\./g, "");
    const direct = path.join(UI_DIR, rel);
    if (rel && fs.existsSync(direct) && fs.statSync(direct).isFile()) return serveFile(res, req, direct, p);
    const index = path.join(UI_DIR, "index.html");
    if (fs.existsSync(index)) return serveFile(res, req, index, "");
    return json(res, 503, { error: "前端尚未构建：请先运行 npm run build:web（或用 npm run dev:web 开发）" });
  }
  let mm;
  if ((m === "GET" || m === "HEAD") && (mm = p.match(/^\/media\/video\/([a-z0-9-]+)\/([\w.-]+)$/))) {
    const file = path.join(PROJECT_ROOT, "public", "video", mm[1], mm[2]);
    if (!mm[2].includes("..") && fs.existsSync(file)) return serveFile(res, req, file);
    return json(res, 404, { error: "not found" });
  }
  if ((m === "GET" || m === "HEAD") && (mm = p.match(/^\/media\/output\/([\w.-]+)$/))) {
    const file = path.join(OUTPUT_DIR, mm[1]);
    if (!mm[1].includes("..") && fs.existsSync(file)) return serveFile(res, req, file);
    return json(res, 404, { error: "not found" });
  }
  if ((m === "GET" || m === "HEAD") && (mm = p.match(/^\/media\/clip\/([a-z0-9-]+)\/([\w.-]+)$/))) {
    const file = path.join(dataDir(mm[1]), "clips", mm[2]);
    if (!mm[2].includes("..") && SLUG_RE.test(mm[1]) && fs.existsSync(file)) return serveFile(res, req, file);
    return json(res, 404, { error: "not found" });
  }
  // Recorded chapter clips during an agent run, before they are imported. The
  // live "章节缩略图流" plays these while the job is still going.
  if ((m === "GET" || m === "HEAD") && (mm = p.match(/^\/media\/agent\/([\w-]+)\/([\w.-]+)$/))) {
    const file = path.join(AGENTS_WORK, mm[1], mm[2]);
    if (!mm[1].includes("..") && !mm[2].includes("..") && fs.existsSync(file)) return serveFile(res, req, file);
    return json(res, 404, { error: "not found" });
  }

  // model config ------------------------------------------------------------
  if (m === "GET" && p === "/api/config") {
    const cfg = loadModelConfig();
    return json(res, 200, {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      apiKeyMasked: maskKey(cfg.apiKey),
      hasKey: !!cfg.apiKey,
      source: cfg.source,
    });
  }
  if (m === "PUT" && p === "/api/config") {
    const body = JSON.parse((await readBody(req, 1024 * 64)).toString("utf8"));
    const baseUrl = (body.baseUrl || "").trim().replace(/\/+$/, "");
    const model = (body.model || "").trim();
    if (!/^https?:\/\/.+/.test(baseUrl)) return json(res, 400, { error: "URL 必须是 http(s) 开头的完整接口地址" });
    if (!model) return json(res, 400, { error: "模型名称不能为空" });
    let apiKey = (body.apiKey || "").trim();
    if (!apiKey) {
      const cur = loadModelConfig();
      if (cur.apiKey) apiKey = cur.apiKey;
      else return json(res, 400, { error: "API Key 不能为空" });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ baseUrl, apiKey, model }, null, 2));
    return json(res, 200, { ok: true, baseUrl, model, apiKeyMasked: maskKey(apiKey) });
  }

  // videos -----------------------------------------------------------------
  if (m === "GET" && p === "/api/videos") {
    const list = [];
    // Light summaries: the library draws from cached facts only. A full probe
    // happens when a single video is opened.
    for (const slug of listSlugs()) list.push(await videoSummary(slug, true));
    return json(res, 200, { videos: list });
  }
  if (m === "POST" && p === "/api/videos") {
    const body = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}");
    const title = (body.title || "").trim();
    if (!title) return json(res, 400, { error: "请填写视频标题" });
    let slug = (body.slug || "").trim().toLowerCase();
    if (!slug) {
      slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      if (!slug) slug = `v-${Date.now().toString(36)}`;
    }
    if (!SLUG_RE.test(slug)) return json(res, 400, { error: "slug 只能包含小写字母、数字和连字符" });
    if (listSlugs().includes(slug)) return json(res, 409, { error: `slug "${slug}" 已存在` });
    fs.mkdirSync(path.join(dataDir(slug), "clips"), { recursive: true });
    fs.mkdirSync(path.join(PROJECT_ROOT, "src", "videos", slug), { recursive: true });
    fs.writeFileSync(scriptPath(slug), JSON.stringify({ title, segments: [] }, null, 2));
    return json(res, 200, { slug });
  }

  // Batch import: the embedded agent lands its recorded clips here. Takes local
  // file paths (same machine) instead of streaming uploads; node owns probe,
  // thumbnails and script.json so the import invariants stay in one place.
  if (m === "POST" && p === "/api/videos/import") {
    const body = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString("utf8") || "{}");
    const title = String(body.title || "").trim();
    const sourceUrl = String(body.url || "").trim();
    if (!title) return json(res, 400, { error: "请填写视频标题" });
    if (!Array.isArray(body.segments) || !body.segments.length) return json(res, 400, { error: "segments 不能为空" });
    const agentsWork = path.join(PROJECT_ROOT, "studio", "agents-work");
    const segs = [];
    for (let i = 0; i < body.segments.length; i++) {
      const raw = body.segments[i] || {};
      const vo = typeof raw.vo === "string" ? raw.vo : "";
      let srcClip = null;
      if (raw.clipPath) {
        const abs = path.resolve(PROJECT_ROOT, String(raw.clipPath));
        const rel = path.relative(agentsWork, abs);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return json(res, 400, { error: `clipPath 必须位于 studio/agents-work 下: ${raw.clipPath}` });
        }
        if (!fs.existsSync(abs)) return json(res, 400, { error: `clipPath 不存在: ${raw.clipPath}` });
        srcClip = abs;
      }
      const label = typeof raw.label === "string" ? raw.label.trim() : "";
      // The steps and the page they ran on are what let the caption model describe the
      // real interaction, and what lets the scene show which site a segment belongs to.
      const steps = Array.isArray(raw.steps) ? raw.steps : null;
      const segUrl = typeof raw.sourceUrl === "string" ? raw.sourceUrl.trim() || null : null;
      // takePath is where screenplay wrote the real per-action timestamps; the pipeline
      // reads it to place sound effects on the moment something happened on screen.
      let takePath = null;
      if (raw.takePath) {
        const abs = path.resolve(PROJECT_ROOT, String(raw.takePath));
        if (!path.relative(agentsWork, abs).startsWith("..") && fs.existsSync(abs)) {
          takePath = path.relative(PROJECT_ROOT, abs).split(path.sep).join("/");
        }
      }
      segs.push({ id: `s${String(i + 1).padStart(2, "0")}`, vo, srcClip, label, steps, segUrl, takePath });
    }
    const slug = uniqueSlug(title);
    fs.mkdirSync(path.join(dataDir(slug), "clips"), { recursive: true });
    fs.mkdirSync(path.join(PROJECT_ROOT, "src", "videos", slug), { recursive: true });
    fs.mkdirSync(path.join(PROJECT_ROOT, "public", "video", slug), { recursive: true });
    const segmentsOut = [];
    for (const s of segs) {
      let info = null;
      if (s.srcClip) {
        const dest = clipPath(slug, s.id);
        fs.copyFileSync(s.srcClip, dest);
        try {
          info = await probeClip(dest);
        } catch {
          info = null;
        }
        if (!info) return json(res, 400, { error: `片段没有视频轨: ${path.basename(s.srcClip)}` });
        await makeThumb(dest, path.join(path.dirname(dest), `${s.id}.jpg`), info);
      }
      const base = { id: s.id, vo: s.vo, label: s.label };
      if (s.segUrl) base.sourceUrl = s.segUrl;
      if (s.steps) base.steps = s.steps;
      if (s.takePath) base.takePath = s.takePath;
      segmentsOut.push(info ? { ...base, info } : base);
    }
    const scriptDoc = { title, url: sourceUrl, segments: segmentsOut };
    const urls = (Array.isArray(body.urls) ? body.urls : []).map((u) => String(u || "").trim()).filter(Boolean);
    if (urls.length > 1) scriptDoc.urls = urls;
    fs.writeFileSync(scriptPath(slug), JSON.stringify(scriptDoc, null, 2));
    return json(res, 200, { slug });
  }

  // One-prompt agent run: spawn the Python recorder, stream JSONL → SSE.
  if (m === "POST" && p === "/api/videos/agent-run") {
    const body = JSON.parse((await readBody(req, 1024 * 64)).toString("utf8") || "{}");
    const title = String(body.title || "").trim();
    const goal = String(body.goal || "").trim();
    // A run may walk through several sites in order ("analyse this repo, then demo the
    // app it ships"). `url` stays supported as the single-site shorthand.
    const urls = (Array.isArray(body.urls) ? body.urls : [body.url])
      .map((u) => String(u || "").trim())
      .filter(Boolean);
    if (!title) return json(res, 400, { error: "请填写视频标题" });
    if (!urls.length) return json(res, 400, { error: "请至少填写一个目标网址" });
    const bad = urls.find((u) => !/^https?:\/\/.+/.test(u));
    if (bad) return json(res, 400, { error: `目标网址必须是 http(s) 开头: ${bad}` });
    if (!goal) return json(res, 400, { error: "请填写一句话目标" });
    const cfg = loadModelConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) return json(res, 400, { error: "请先在「模型设置」里配置模型（录制 agent 复用它）" });
    if (running) return json(res, 409, { error: "已有任务在运行，请等它结束", jobId: running.id });
    const storageState = String(body.storageState || "").trim() || null;
    if (storageState && !fs.existsSync(path.resolve(PROJECT_ROOT, storageState))) {
      return json(res, 400, { error: `登录态文件不存在: ${storageState}` });
    }
    running = startAgentJob({
      title,
      url: urls[0],
      urls,
      goal,
      storageState,
      autoGenerate: body.autoGenerate !== false,
    });
    return json(res, 200, { jobId: running.id, urls });
  }
  if ((mm = p.match(/^\/api\/videos\/([a-z0-9-]+)$/))) {
    const slug = mm[1];
    if (!listSlugs().includes(slug)) return json(res, 404, { error: "视频不存在" });
    if (m === "GET") return json(res, 200, await videoSummary(slug));
    if (m === "DELETE") {
      if (running && running.slug === slug) return json(res, 409, { error: "这个视频有任务在运行，先等它结束" });
      fs.rmSync(dataDir(slug), { recursive: true, force: true });
      fs.rmSync(path.join(PROJECT_ROOT, "src", "videos", slug), { recursive: true, force: true });
      fs.rmSync(path.join(PROJECT_ROOT, "public", "video", slug), { recursive: true, force: true });
      for (const f of [`${slug}.mp4`, `${slug}-final.mp4`, `${slug}-share.mp4`, `${slug}-draft.mp4`, `${slug}-poster.jpg`, `${slug}-DESCRIPTION.md`]) {
        fs.rmSync(path.join(OUTPUT_DIR, f), { force: true });
      }
      try {
        removeVideoFromRegistry(PROJECT_ROOT, slug);
      } catch (e) {
        return json(res, 500, { error: `已删除视频数据，但清理合成注册表失败: ${e.message}` });
      }
      return json(res, 200, { ok: true });
    }
  }
  if (m === "PUT" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/script$/))) {
    const slug = mm[1];
    if (!listSlugs().includes(slug)) return json(res, 404, { error: "视频不存在" });
    const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8"));
    const title = (body.title || "").trim();
    const segments = body.segments;
    if (!title) return json(res, 400, { error: "标题不能为空" });
    if (!Array.isArray(segments)) return json(res, 400, { error: "segments 必须是数组" });
    const seen = new Set();
    for (const s of segments) {
      if (!SEG_RE.test(s.id || "")) return json(res, 400, { error: `段落 id 非法: ${s.id}（应为 s01、s02 …）` });
      if (seen.has(s.id)) return json(res, 400, { error: `段落 id 重复: ${s.id}` });
      seen.add(s.id);
      if (typeof s.vo !== "string") return json(res, 400, { error: `段落 ${s.id} 缺少文案` });
    }
    // Carry over everything the copy editor does not own: cached clip facts, the chapter
    // label, the page it was recorded on, the recorded step list and the take manifest.
    // Dropping those would silently disable captions-on-actions and SFX after one edit.
    const existing = readScript(slug);
    const byId = new Map(existing.segments.map((s) => [s.id, s]));
    const CARRY = ["label", "info", "sourceUrl", "steps", "takePath"];
    const outSegs = segments.map((s) => {
      const prev = byId.get(s.id) || {};
      const o = { id: s.id, vo: s.vo };
      for (const k of CARRY) if (prev[k] !== undefined) o[k] = prev[k];
      return o;
    });
    const doc = { title, url: existing.url, segments: outSegs };
    if (existing.urls) doc.urls = existing.urls;
    fs.writeFileSync(scriptPath(slug), JSON.stringify(doc, null, 2));
    return json(res, 200, { ok: true });
  }

  // autofill: let the configured VLM draft copy for segments with empty vo ---
  // Runs as a job so each finished segment streams to the UI over SSE instead
  // of the request blocking for the whole batch.
  if (m === "POST" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/autofill$/))) {
    const slug = mm[1];
    if (!listSlugs().includes(slug)) return json(res, 404, { error: "视频不存在" });
    const cfg = loadModelConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) return json(res, 400, { error: "请先在「模型设置」里配置补文案模型" });
    const script = readScript(slug);
    if (!script.segments.some((s) => !s.vo.trim())) return json(res, 400, { error: "所有段落都已有文案，不需要补" });
    if (running) return json(res, 409, { error: "已有任务在运行，请等它结束", jobId: running.id });
    running = startJob(slug, false, "autofill");
    return json(res, 200, { jobId: running.id });
  }

  // clips ------------------------------------------------------------------
  if (m === "PUT" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/clips\/(s\d{2,})$/))) {
    const [, slug, segId] = mm;
    if (!listSlugs().includes(slug)) return json(res, 404, { error: "视频不存在" });
    // Stream to a .part file, then rename: a dropped connection or oversized
    // upload never leaves a half-written clip, and the event loop never holds
    // a whole file in memory.
    const dest = clipPath(slug, segId);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + ".part";
    let size = 0;
    try {
      await pipeline(
        req,
        async function* (source) {
          for await (const chunk of source) {
            size += chunk.length;
            if (size > UPLOAD_CAP) throw Object.assign(new Error("上传内容超过大小限制"), { code: 413 });
            yield chunk;
          }
        },
        fs.createWriteStream(tmp)
      );
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      return json(res, e.code === 413 ? 413 : 500, { error: e.message || "上传失败" });
    }
    if (!size) {
      fs.rmSync(tmp, { force: true });
      return json(res, 400, { error: "上传内容为空" });
    }
    // Probe before rename: a bad upload must not destroy the clip that is
    // already in place, nor its cached facts and thumbnail.
    try {
      const info = await probeClip(tmp);
      if (!info) throw new Error("没有视频轨");
      fs.renameSync(tmp, dest);
      saveClipInfo(slug, segId, info);
      await makeThumb(dest, path.join(path.dirname(dest), `${segId}.jpg`), info);
      return json(res, 200, { ok: true, clipInfo: info });
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      return json(res, 400, { error: `不是有效的 mp4 视频: ${e.message}` });
    }
  }

  // generate / jobs ----------------------------------------------------------
  if (m === "POST" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/generate$/))) {
    const slug = mm[1];
    if (!listSlugs().includes(slug)) return json(res, 404, { error: "视频不存在" });
    const body = JSON.parse((await readBody(req, 4096)).toString("utf8") || "{}");
    if (running) return json(res, 409, { error: "已有任务在运行，请等它结束", jobId: running.id });
    running = startJob(slug, !!body.draft);
    return json(res, 200, { jobId: running.id });
  }
  // Jobs that are still running, so any page can show "something is happening" without
  // knowing a job id. Left on the home screen while a run proceeds, this is the only
  // signal a user gets that work is in flight.
  if (m === "GET" && p === "/api/jobs/active") {
    const live = [...jobs.values()]
      .filter((j) => j.status === "running")
      .map((j) => {
        const stages = Object.entries(j.steps).filter(([id]) => !/^ch\d+$/.test(id));
        const done = stages.filter(([, s]) => s.status === "done").length;
        const current = stages.find(([, s]) => s.status === "running");
        const chapters = Object.entries(j.steps).filter(([id, s]) => /^ch\d+$/.test(id) && s.status === "done").length;
        return {
          id: j.id,
          kind: j.kind,
          slug: j.slug || j.result?.slug || null,
          title: j.agentInput?.title || j.slug || null,
          startedAt: j.startedAt,
          done,
          total: stages.length,
          current: current ? current[1].label || current[0] : null,
          chapters,
          progress: j.progress?.percent ?? null,
        };
      });
    return json(res, 200, { jobs: live, queued: queue.length });
  }
  if (m === "GET" && (mm = p.match(/^\/api\/jobs\/([\w-]+)$/))) {
    const job = jobs.get(mm[1]);
    if (!job) return json(res, 404, { error: "任务不存在" });
    const { clients, ...snapshot } = job;
    return json(res, 200, snapshot);
  }
  if (m === "GET" && (mm = p.match(/^\/api\/jobs\/([\w-]+)\/events$/))) {
    const job = jobs.get(mm[1]);
    if (!job) return json(res, 404, { error: "任务不存在" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify({ type: "hello", jobId: job.id })}\n\n`);
    job.clients.add(res);
    req.on("close", () => job.clients.delete(res));
    return;
  }

  if (m === "GET" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/jobs$/))) {
    const slug = mm[1];
    const list = [...jobs.values()]
      .filter((j) => j.slug === slug)
      .slice(-20)
      .reverse()
      .map(({ clients, ...snap }) => snap);
    return json(res, 200, { jobs: list });
  }

  // result / open-folder -----------------------------------------------------
  if (m === "GET" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/result$/))) {
    const slug = mm[1];
    const files = [`${slug}-final.mp4`, `${slug}.mp4`, `${slug}-draft.mp4`];
    const best = files.find((f) => fs.existsSync(path.join(OUTPUT_DIR, f)));
    if (!best) return json(res, 404, { error: "还没有成片，先点生成" });
    let meta = null;
    try {
      meta = await probeClip(path.join(OUTPUT_DIR, best));
    } catch {
      meta = null;
    }
    const desc = path.join(OUTPUT_DIR, `${slug}-DESCRIPTION.md`);
    return json(res, 200, {
      file: best,
      url: `/media/output/${encodeURIComponent(best)}`,
      poster: fs.existsSync(path.join(OUTPUT_DIR, `${slug}-poster.jpg`)) ? `/media/output/${encodeURIComponent(`${slug}-poster.jpg`)}` : null,
      description: fs.existsSync(desc) ? fs.readFileSync(desc, "utf8") : null,
      meta,
    });
  }
  if (m === "POST" && (mm = p.match(/^\/api\/videos\/([a-z0-9-]+)\/open-folder$/))) {
    spawn("explorer.exe", [OUTPUT_DIR], { detached: true, stdio: "ignore" }).unref();
    return json(res, 200, { ok: true });
  }

  json(res, 404, { error: `未知路由 ${m} ${p}` });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    const code = e?.code && Number.isInteger(e.code) ? e.code : 500;
    try {
      json(res, code, { error: e.message || String(e) });
    } catch {
      /* headers already sent */
    }
  });
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`端口 ${PORT} 已被占用（可能 studio 已经在运行）。`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  console.log(`ScreenReel 已启动: http://${HOST}:${PORT}`);
});
