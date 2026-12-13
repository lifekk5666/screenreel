// Studio pipeline: user clips + script -> 16:9 desktop or vertical finished video, in nine steps.
// Imports openvidstudio's compiled pipeline functions directly (CJS dist, no MCP needed).
// One job runs at a time (enforced by server.mjs); every step reports through emit().
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const requireFromHere = createRequire(import.meta.url);

// Where the openvidstudio engine lives, in order of preference:
//   1. OVS_MCP_ROOT env var pointing at the mcp-server package (or its repo)
//   2. the @openvidstudio/mcp-server npm package, if installed
// Returns the directory containing the compiled tool modules (…/dist/tools).
function resolveEngineTools() {
  if (process.env.OVS_MCP_ROOT) {
    const root = process.env.OVS_MCP_ROOT;
    for (const sub of [path.join(root, "tools"), path.join(root, "dist", "tools"), path.join(root, "packages", "mcp-server", "dist", "tools")]) {
      if (fs.existsSync(path.join(sub, "generateNarration.js"))) return sub;
    }
  }
  try {
    const main = requireFromHere.resolve("@openvidstudio/mcp-server");
    let dir = path.dirname(main);
    while (dir && dir !== path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, "tools", "generateNarration.js")) || fs.existsSync(path.join(dir, "dist", "tools", "generateNarration.js"))) {
        return fs.existsSync(path.join(dir, "dist", "tools", "generateNarration.js")) ? path.join(dir, "dist", "tools") : path.join(dir, "tools");
      }
      dir = path.dirname(dir);
    }
  } catch {}
  throw new Error(
    "找不到 openvidstudio 引擎：请安装 @openvidstudio/mcp-server，或用环境变量 OVS_MCP_ROOT 指向 mcp-server 包目录（含 dist/tools）"
  );
}

const DIST = resolveEngineTools();

const { runGenerateNarration } = await import(pathToFileURL(path.join(DIST, "generateNarration.js")));
const { runStitchComposition, readRegistry, writeRegistry, renderRootTsx } = await import(pathToFileURL(path.join(DIST, "stitchComposition.js")));
const { runRenderVideo } = await import(pathToFileURL(path.join(DIST, "renderVideo.js")));
const { runFinalizeVideo } = await import(pathToFileURL(path.join(DIST, "finalizeVideo.js")));
const { runExportRendition } = await import(pathToFileURL(path.join(DIST, "exportRendition.js")));

const FPS = 30;
// Measured on this machine: zh-CN-XiaoxiaoNeural speaks ~4.08 chars/sec.
const CHARS_PER_SEC = 4.08;
// Tail pad on every beat so the cut never clips the last word.
const PAD_FRAMES = 27;
// Bookends: a title hook and a CTA card. No narration; the music bed carries them.
// The intro IS the cover (poster + first frame). 1.2s was too short to read a title at
// thumbnail size and gave the first three seconds nothing to hold attention with, so it
// is 2.5s: long enough for the title to land and for the cover to survive a pause.
const INTRO_FRAMES = 45;
const OUTRO_FRAMES = 90;

// Chapter-to-chapter transitions. `whip` (full-frame blur + accent streak) and
// `light-leak` (a warm wash over everything) read as cheap red halo over real UI
// footage, so only quiet ones are used: fade, or a hard cut.
//
// The cover -> chapter 1 join is the exception worth making: a fade there dips a black cover
// through black into a white page, which reads as a stall right where the viewer decides
// whether to keep watching. `push` slides the new chapter in like a panel, which reads as
// "moving into the page" and never floods the frame with the accent colour (whip did, and a
// burnt-orange wash over a black-and-white cover looked like a colour error).
const CHAPTER_TRANSITIONS = ["fade", "cut"];
const FIRST_CHAPTER_TRANSITION = "push";

// Layout profiles. `desktop` is the default 16:9 delivery; `vertical` keeps the original
// 1080x1920 phone layout for older projects. The project config only supplies defaults and
// numbers; a single video can opt into a profile through script.json.layout.
const DEFAULT_LAYOUT_PROFILES = {
  desktop: { width: 1920, height: 1080, fps: 30 },
  vertical: { width: 1080, height: 1920, fps: 30 },
};

function projectLayoutProfiles() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "openvidstudio.config.json"), "utf8"));
  } catch {}
  const given = cfg.layout && typeof cfg.layout === "object" ? cfg.layout : {};
  const givenProfiles = given.profiles && typeof given.profiles === "object" ? given.profiles : {};
  const profiles = {};
  for (const [name, base] of Object.entries(DEFAULT_LAYOUT_PROFILES)) {
    const p = givenProfiles[name] && typeof givenProfiles[name] === "object" ? givenProfiles[name] : {};
    profiles[name] = {
      width: Number(p.width) || base.width,
      height: Number(p.height) || base.height,
      fps: Number(p.fps) || base.fps,
    };
  }
  return { defaultName: given.default === "vertical" ? "vertical" : "desktop", profiles };
}

function beatsLayoutFor(slug) {
  try {
    const beats = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "src", "videos", slug, "beats.json"), "utf8"));
    return beats.layout || null;
  } catch {
    return null;
  }
}

function resolveLayoutName(name) {
  const { defaultName, profiles } = projectLayoutProfiles();
  const requested = typeof name === "string" && name.trim() ? name.trim() : defaultName;
  const known = Object.prototype.hasOwnProperty.call(profiles, requested);
  return { name: known ? requested : "desktop", requested, profiles };
}

function resolveVideoLayout(script, slug, log = () => {}) {
  const requested = script.layout || beatsLayoutFor(slug) || projectLayoutProfiles().defaultName;
  const { name, profiles } = resolveLayoutName(requested);
  if (requested !== name) log(`未知 layout "${requested}"，回退 desktop`);
  const layout = { name, ...profiles[name] };
  if (layout.fps !== FPS) {
    throw new Error(`layout "${layout.name}" 配置为 ${layout.fps}fps，但管线仅支持 ${FPS}fps；请修改 layout.profiles.${layout.name}.fps`);
  }
  return layout;
}

// Profile-driven scene numbers. Desktop drops the phone safe area and uses a full-bleed
// 16:9 frame; vertical keeps every number from the original 9:16 layout.
function sceneLayout(layout) {
  const desktop = layout.name === "desktop";
  return {
    desktop,
    frameW: layout.width,
    frameH: layout.height,
    pad: desktop ? 48 : 24,
    stripTop: desktop ? 24 : 84,
    stripH: desktop ? 64 : 60,
    captionBottom: desktop ? 64 : Math.round(layout.height * 0.22) + 56,
    captionSide: desktop ? 64 : Math.round(layout.width * 0.18) + 20,
    captionMaxW: desktop ? layout.width - 64 * 2 : layout.width - (Math.round(layout.width * 0.18) + 20) * 2,
    stripTitleFont: desktop ? 30 : 34,
    stripUrlFont: desktop ? 20 : 22,
    stripUrlMax: desktop ? 620 : 420,
    captionFontMax: desktop ? 52 : 46,
    captionFontMid: desktop ? 46 : 46,
    captionFontMin: desktop ? 40 : 46,
    captionFallbackFont: desktop ? 48 : 40,
  };
}

// runStitchComposition (engine 1.4.0) has no per-video width/height input: it writes the
// project-level videoConfig into every registry entry. After stitching, rewrite just this
// video's entry from its layout profile and regenerate Root.tsx from the registry.
function applyLayoutToRegistry(projectRoot, slug, layout) {
  const entries = readRegistry(projectRoot).map((e) =>
    e.videoName === slug ? { ...e, width: layout.width, height: layout.height, fps: layout.fps } : e
  );
  writeRegistry(projectRoot, entries);
  const brand = path.join(projectRoot, "src", "brand.ts");
  fs.writeFileSync(path.join(projectRoot, "src", "Root.tsx"), renderRootTsx(entries, fs.existsSync(brand)));
  return entries;
}

export const dataDir = (slug) => path.join(PROJECT_ROOT, "studio", "videos", slug);
export const scriptPath = (slug) => path.join(dataDir(slug), "script.json");
export const clipPath = (slug, segId) => path.join(dataDir(slug), "clips", `${segId}.mp4`);

export const SLUG_RE = /^[a-z0-9-]+$/;
export const SEG_RE = /^s\d{2,}$/;

// Drops a video from the composition registry and regenerates Root.tsx from it.
// Without this, deleting a video's generated folder would leave a stale registry
// entry whose scene imports break the next render of ANY other video.
export function removeVideoFromRegistry(projectRoot, slug) {
  const entries = readRegistry(projectRoot).filter((e) => e.videoName !== slug);
  writeRegistry(projectRoot, entries);
  const brand = path.join(projectRoot, "src", "brand.ts");
  fs.writeFileSync(path.join(projectRoot, "src", "Root.tsx"), renderRootTsx(entries, fs.existsSync(brand)));
  return entries.length;
}

// Drops registry entries whose generated scene file no longer exists, then rewrites Root.tsx.
// A single stale entry fails the bundler for the whole project (the import cannot resolve), so
// one hand-deleted video folder used to break every other video's render. Returns the names it
// dropped so the caller can say so in the log.
function pruneMissingFromRegistry() {
  const entries = readRegistry(PROJECT_ROOT);
  const alive = [];
  const dropped = [];
  for (const e of entries) {
    const scene = path.join(PROJECT_ROOT, "src", "videos", e.videoName, `${e.componentName}.tsx`);
    if (fs.existsSync(scene)) alive.push(e);
    else dropped.push(e.videoName);
  }
  if (!dropped.length) return [];
  writeRegistry(PROJECT_ROOT, alive);
  const brand = path.join(PROJECT_ROOT, "src", "brand.ts");
  fs.writeFileSync(path.join(PROJECT_ROOT, "src", "Root.tsx"), renderRootTsx(alive, fs.existsSync(brand)));
  return dropped;
}

export async function ffprobe(file) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.trim() || `ffprobe exited ${code}`));
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(e);
      }
    });
  });
}

// Video stream summary for an uploaded clip: {width,height,frames,codec} or null when
// the file has no video stream at all (audio-only mp4, corrupt file, ...).
export async function probeClip(file) {
  const meta = await ffprobe(file);
  const v = meta.streams?.find((s) => s.codec_type === "video");
  if (!v) return null;
  const fpsNum = v.avg_frame_rate || v.r_frame_rate || "0/1";
  const [n, d] = fpsNum.split("/").map(Number);
  const fps = d ? n / d : 0;
  const frames = v.nb_frames ? Number(v.nb_frames) : v.duration ? Math.round(Number(v.duration) * fps) : 0;
  return { width: v.width, height: v.height, frames, fps };
}

export function readScript(slug) {
  return JSON.parse(fs.readFileSync(scriptPath(slug), "utf8"));
}

// The caption is a phrase card, not a paragraph: the old version glued every word of the
// beat into one block and then hard-split at 12 characters, which both dropped the copy's
// punctuation and cut English words in half ("websi te", "G hidra"). A card is now one
// clause of the original copy, punctuation kept, <= MAX_CAPTION_CHARS long.
const MAX_CAPTION_CHARS = 14;
export function captionPhrases(vo) {
  const parts = vo
    .split(/(?<=[，。！？；：、,.!?;:])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks = [];
  // Splits on whitespace but KEEPS the separators, so re-joining a long clause does not
  // turn "docs 和 website" into "docs和website". A Latin word is never broken.
  const byWord = (text) => text.split(/(\s+)/).filter((w) => w.length > 0);
  for (const part of parts) {
    if ([...part].length <= MAX_CAPTION_CHARS) {
      chunks.push(part);
      continue;
    }
    let cur = "";
    for (const w of byWord(part)) {
      // CJK copy carries no spaces, so this loop only ever breaks a long clause at a word
      // boundary when there is one; otherwise it falls through to the per-character path.
      if (cur && [...(cur + w)].length > MAX_CAPTION_CHARS) {
        chunks.push(cur.trim());
        cur = w;
      } else {
        cur += w;
      }
    }
    if (cur.trim()) chunks.push(cur.trim());
  }
  // A single unbroken CJK run can still exceed the limit; split it by character count.
  const out = [];
  for (const chunk of chunks) {
    if ([...chunk].length <= MAX_CAPTION_CHARS) {
      out.push(chunk);
      continue;
    }
    let cur = "";
    for (const ch of chunk) {
      if ([...cur].length >= MAX_CAPTION_CHARS) {
        out.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
  }
  // A hard split can leave a two-character orphan ("二进" / "制。"): merge a short tail back
  // into its predecessor when the result still fits a comfortable line.
  const merged = [];
  for (const chunk of out) {
    const prev = merged[merged.length - 1];
    if (prev && [...chunk].length <= 4 && [...prev + chunk].length <= MAX_CAPTION_CHARS + 4) {
      merged[merged.length - 1] = prev + chunk;
    } else {
      merged.push(chunk);
    }
  }
  // Same fix at the other end: a clause that ends in a lone Latin word or number ("...一万多个"
  // / "star。") leaves a card showing one short token, which reads as a glitch mid-sentence.
  // Merge a short FINAL card backwards too, so the last card of a beat is never a stub.
  while (merged.length > 1) {
    const last = merged[merged.length - 1];
    const prev = merged[merged.length - 2];
    if ([...last].length > 8 || [...prev + last].length > MAX_CAPTION_CHARS + 8) break;
    merged.splice(merged.length - 2, 2, prev + last);
  }
  // And the same for a short card anywhere else: a lone "Python，" between two clauses is a
  // flash of one word, not a phrase. Merge it into whichever neighbour is shorter.
  for (let i = 1; i < merged.length; i++) {
    if ([...merged[i]].length > 8) continue;
    const withPrev = merged[i - 1] + merged[i];
    const withNext = i + 1 < merged.length ? merged[i] + merged[i + 1] : null;
    const pickPrev = withNext === null || withPrev.length <= withNext.length;
    const candidate = pickPrev ? withPrev : withNext;
    if ([...candidate].length > MAX_CAPTION_CHARS + 8) continue;
    if (pickPrev) {
      merged.splice(i - 1, 2, candidate);
      i--;
    } else {
      merged.splice(i, 2, candidate);
    }
  }
  return merged;
}

const STEPS = [
  ["validate", "校验素材与文案", "核对每段都有文案和有效录屏，读时长与分辨率", 1],
  ["copy-clips", "复制录屏片段", "把素材复制到 public/ 并把音乐与音效铺好", 1],
  ["beats-v1", "生成 beats 初稿", "按字数估算每段时长，排出分镜时间轴", 1],
  ["narration", "生成配音", "把每段文案念成中文语音，逐段并行", 7],
  ["beats-fit", "按实测音频对齐节拍", "用真实配音时长校准每段画面长度", 1],
  ["scenes", "生成场景文件", "为每段生成 Remotion 场景（浏览器框、字幕、氛围）", 1],
  ["stitch", "拼装合成", "把场景拼成一条完整时间线", 1],
  ["render", "渲染视频", "逐帧渲染画面并编码成片；改动过的段才重渲", 90],
  ["finalize", "响度归一与成品", "响度归一到 -14 LUFS，出海报与分享版", 1],
];

// Performance knobs live in one place so a slow machine can be tamed without
// hunting through code. Defaults are safe on a 4-core laptop.
function perfConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "openvidstudio.config.json"), "utf8"));
  } catch {}
  const perf = cfg.perf || {};
  const clamp = (n, lo, hi, dflt) => {
    const v = Number(n);
    return Number.isFinite(v) && v >= lo && v <= hi ? Math.floor(v) : dflt;
  };
  return {
    record: {
      concurrency: clamp(perf.record?.concurrency, 1, 8, 2),
      retries: clamp(perf.record?.retries, 0, 5, 1),
    },
    narration: { concurrency: clamp(perf.narration?.concurrency, 1, 16, 4) },
    render: {
      concurrency: clamp(perf.render?.concurrency, 0, 64, 0),
      incremental: perf.render?.incremental !== false,
    },
  };
}

// Bounded parallel map: runs `fn` over items with at most `limit` in flight.
// Order of results matches the input order regardless of completion order.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// Reads the project's voice/engine config so generation follows openvidstudio.config.json.
function narrationConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "openvidstudio.config.json"), "utf8"));
  return { engine: cfg.narration?.engine || "edge-tts", voice: cfg.narration?.voice || "zh-CN-XiaoxiaoNeural" };
}

// Music can be switched off without losing the bed pipeline (track selection, ducking, level
// solve): flip music.enabled back to true and all of it comes back. Read per run, so no
// restart is needed after editing the config.
function musicConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "openvidstudio.config.json"), "utf8"));
  } catch {}
  return { enabled: cfg.music?.enabled !== false };
}

const distImport = (name) => `${OVS}/packages/mcp-server/dist/tools/${name}.js`;

const stitchSceneName = (segId) => {
  // stitch imports scenes/<pascalCase(beatId)>.tsx and expects the same export name:
  // digit-leading ids get an S prefix (s01 -> S01).
  const pascal = segId.replace(/(^|[-_])(\w)/g, (_, __, c) => c.toUpperCase());
  return /^[0-9]/.test(pascal) ? `S${pascal}` : pascal;
};

// --- music bed level -------------------------------------------------------
// A bed that "cannot be heard" is a level problem, not a missing file. Measured on
// this project's own assets: narration sits at -19.3 LUFS, the engine's shipped bed at
// -37.6, so the old rule (bed 24 dB under the voice) put the bed at about -43 LUFS --
// inaudible on a phone speaker. A documentary reference of 24 dB assumes a full mix; for
// a 30-second vertical video the bed has to be a felt presence, so it sits 12 dB under.
const BED_UNDER_DB = 12;
// How far the bed drops while narration is speaking. Baked into the audio file itself
// (see buildDuckedBed) because the engine only accepts one static volume per bed.
const BED_DUCK_FACTOR = 0.42;

// The engine writes the bed as a single looping <Audio volume={x}>: one level for the whole
// video. Ducking under speech therefore cannot be expressed in the composition, so it is
// baked into the file the engine reads. Speech windows come from the narration timing files
// (the same ones the karaoke caption uses), so the dips land on the words.
function speechWindows(segs, beats, fps) {
  const byId = new Map(beats.beats.map((b) => [b.id, b]));
  const windows = [];
  for (const s of segs) {
    const beat = byId.get(s.id);
    if (!beat) continue;
    let words = null;
    try {
      words = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "public", "audio", "vo", `${s.id}.words.json`), "utf8"));
    } catch {}
    if (Array.isArray(words) && words.length) {
      // Word timings are relative to the beat's own mp3, which starts at beat.start.
      const from = beat.start / fps;
      const first = words[0].startMs / 1000;
      const last = words[words.length - 1].endMs / 1000;
      windows.push([from + first, from + last]);
    } else {
      windows.push([beat.start / fps, (beat.start + beat.duration) / fps]);
    }
  }
  return windows;
}

// Rewrites a finished file's colour tags to BT.709 when the encoder left them wrong.
// ffmpeg cannot change colour metadata in a stream copy, so this is one re-encode; it is
// skipped entirely when the file already carries the right tags.
async function retagBt709(file) {
  if (!fs.existsSync(file)) return false;
  const probe = await new Promise((resolve, reject) => {
    const p = spawn("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=pix_fmt,color_space,color_primaries,color_transfer", "-of", "json", file]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", reject);
    p.on("close", () => resolve(JSON.parse(out || "{}")));
  });
  const s = probe.streams?.[0] || {};
  const already = s.color_space === "bt709" && s.color_primaries === "bt709" && s.color_transfer === "bt709" && s.pix_fmt === "yuv420p";
  if (already) return false;

  const tmp = file.replace(/\.mp4$/i, ".retag.mp4");
  const r = await run(
    ffmpegBin(),
    [
      "-hide_banner", "-nostats", "-y",
      "-i", file,
      "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-pix_fmt", "yuv420p",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-c:a", "copy", "-movflags", "+faststart",
      tmp,
    ],
    PROJECT_ROOT
  );
  if (r.code !== 0) {
    fs.rmSync(tmp, { force: true });
    throw new Error(r.err.slice(-400));
  }
  // Windows keeps the destination locked for a moment after finalize's own ffmpeg exits, so
  // the rename can fail with EPERM even though the write finished. Retry briefly, and on
  // Windows replace via copy: an open handle on the target blocks rename but not overwrite.
  for (let attempt = 0; attempt < 16; attempt++) {
    try {
      if (process.platform === "win32") {
        fs.copyFileSync(tmp, file);
        fs.rmSync(tmp, { force: true });
      } else {
        fs.renameSync(tmp, file);
      }
      return true;
    } catch (e) {
      if (attempt === 15) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      await new Promise((res) => setTimeout(res, 300));
    }
  }
  return false;
}

// Renders a copy of the bed whose level dips over every speech window. ffmpeg's `volume`
// filter takes an eval=frame expression, so one pass with a piecewise expr beats
// concatenating segments; `between()` steps are clamped and cover the whole timeline.
//
// No loudnorm here. The engine's bundled bed was -37.6 LUFS and had to be pushed up before a
// multiplier could do anything, but a normal (imported CC0) track already sits around -11, so
// normalising it would only flatten its dynamics. The static level is solved later, against
// the actual voice, by musicBedVolumeFor.
async function buildDuckedBed(srcFile, outFile, windows, rampSec = 0.18) {
  if (!windows.length) return null;
  const expr = windows
    .map(([a, b]) => `between(t\\,${Math.max(0, a - rampSec).toFixed(3)}\\,${(b + rampSec).toFixed(3)})`)
    .join("+");
  const gain = `if(${expr}\\,${BED_DUCK_FACTOR}\\,1)`;
  const r = await run(
    ffmpegBin(),
    ["-hide_banner", "-nostats", "-y", "-i", srcFile, "-af", `volume=eval=frame:volume='${gain}'`, "-c:a", "libmp3lame", "-q:a", "2", outFile],
    PROJECT_ROOT
  );
  if (r.code !== 0) throw new Error(`音乐闪避处理失败:\n${r.err.slice(-600)}`);
  return outFile;
}
const ffmpegBin = () => (process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d.toString("utf8")));
    p.stderr.on("data", (d) => (err += d.toString("utf8")));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

// EBU R128 integrated loudness ("I: -19.3 LUFS") printed by ffmpeg's ebur128 filter.
async function lufsOf(file) {
  if (!fs.existsSync(file)) return null;
  const r = await run(ffmpegBin(), ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128", "-f", "null", process.platform === "win32" ? "NUL" : "/dev/null"], PROJECT_ROOT);
  const all = [...String(r.err + r.out).matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

// The volume multiplier that puts `bed` BED_UNDER_DB below `voice`.
async function musicBedVolumeFor(voiceFiles, bedFile) {
  const voiceLoud = (await Promise.all(voiceFiles.map(lufsOf))).filter((v) => v != null);
  const bedLoud = await lufsOf(bedFile);
  if (!voiceLoud.length || bedLoud == null) return null;
  const voice = voiceLoud.reduce((a, b) => a + b, 0) / voiceLoud.length;
  const wantDb = voice - BED_UNDER_DB - bedLoud; // how much the bed must move
  const vol = Math.pow(10, wantDb / 20);
  return { volume: Math.max(0.01, Math.min(1, vol)), voice, bed: bedLoud, under: voice - bedLoud - wantDb };
}

// --- sound effects ---------------------------------------------------------
// take.json (written by screenplay) carries the real start/actionAt/actionEnd of
// every step in the recording. Mapping those onto the beat's frames is what makes a
// click sound happen on the click, instead of an even spread that feels unrelated.
// Cues go through the same time map as the picture, so a click stays on its own click even when
// the chapter plays at a varying rate.
function sfxCuesFor(segment, beat, take, timeMap) {
  if (!take || !Array.isArray(take.steps) || !take.duration) return null;
  const at = (sec) => takeTimeToBeatFrame(timeMap, sec, beat);
  const clicks = [];
  const typings = [];
  let firstAction = null;
  for (const step of take.steps) {
    if (step.kind === "click" || step.kind === "press" || step.kind === "select") {
      const f = at(step.actionAt ?? step.start);
      clicks.push(f);
      firstAction = firstAction ?? f;
    } else if (step.kind === "type") {
      // TypingSfx wants the frame each character lands on. The take gives the span and
      // the text, so characters are spread across the real keystroke window.
      const startF = at(step.actionAt ?? step.start);
      const endF = at(step.actionEnd ?? step.end);
      const chars = Math.max(1, String(step.typed ?? "").length);
      const span = Math.max(chars - 1, endF - startF);
      for (let i = 0; i < chars; i++) typings.push(startF + Math.round((span * i) / Math.max(1, chars - 1)));
      firstAction = firstAction ?? startF;
    }
  }
  if (!clicks.length && !typings.length) return null;
  return { clicks, typings, firstAction: firstAction ?? 0 };
}

// Click/typing targets carrying a bounding box, in recorded clip pixels. Remotion zooms into
// these and dims the rest, so the "camera" follows the real action instead of guessing.
function focusCuesFor(take, timeMap, beat, info) {
  if (!take || !Array.isArray(take.steps) || !info) return [];
  const sx = info.width / (take.width || info.width);
  const sy = info.height / (take.height || info.height);
  const cues = [];
  for (const step of take.steps) {
    if (!["click", "press", "select", "type"].includes(step.kind)) continue;
    const box = step.box;
    if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) continue;
    const at = step.actionAt ?? step.start;
    if (!Number.isFinite(at)) continue;
    const frame = takeTimeToBeatFrame(timeMap, at, beat);
    cues.push({
      frame,
      x: (box.x + (box.width || 0) / 2) * sx,
      y: (box.y + (box.height || 0) / 2) * sy,
    });
  }
  return cues;
}

// Where the synthetic cursor should be over time, in recorded clip pixels: the recorder's own
// cursor is off, so Remotion draws this path instead. Starts at cursorStart, then eases to each
// action's box centre.
function cursorPathFor(take, timeMap, beat, info) {
  if (!take || !Array.isArray(take.steps) || !info) return [];
  const sx = info.width / (take.width || info.width);
  const sy = info.height / (take.height || info.height);
  const pts = [];
  const cs = take.cursorStart;
  if (cs && Number.isFinite(cs.x) && Number.isFinite(cs.y)) {
    pts.push({ frame: 0, x: cs.x * sx, y: cs.y * sy });
  }
  for (const step of take.steps) {
    const at = step.actionAt ?? step.start;
    if (!Number.isFinite(at)) continue;
    let x = null;
    let y = null;
    if (step.box && Number.isFinite(step.box.x)) {
      x = step.box.x + (step.box.width || 0) / 2;
      y = step.box.y + (step.box.height || 0) / 2;
    } else if (Number.isFinite(step.x) && Number.isFinite(step.y)) {
      x = step.x;
      y = step.y;
    }
    if (x === null || y === null) continue;
    pts.push({ frame: takeTimeToBeatFrame(timeMap, at, beat), x: x * sx, y: y * sy });
  }
  pts.sort((a, b) => a.frame - b.frame);
  return pts;
}

function readTake(segment) {
  if (!segment.takePath) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, segment.takePath), "utf8"));
  } catch {
    return null;
  }
}

// The narration's own word timeline (start/end per word). Optional: a project without it simply
// gets no sync anchors and falls back to the linear map.
function readWords(beatId) {
  try {
    const p = path.join(PROJECT_ROOT, "public", "audio", "vo", `${beatId}.words.json`);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

// Every chapter opened with the same dead seconds: the recorder navigates to the page and
// sits there before doing anything. Starting the picture 1.5s before the first real action
// cuts that out without touching the source file.
const DEAD_LEAD_SEC = 1.5;
const TAIL_HOLD_SEC = 1.0; // keep this much after the last action, then trim trailing idle
const ACTED_KINDS = ["click", "press", "select", "type", "scroll", "callout", "highlight", "zoomTo"];

function firstActionSec(take) {
  if (!take || !Array.isArray(take.steps)) return 0;
  const acted = take.steps.filter((s) => ACTED_KINDS.includes(s.kind)).map((s) => s.start).filter((n) => Number.isFinite(n));
  return acted.length ? Math.min(...acted) : 0;
}

function lastActionSec(take) {
  if (!take || !Array.isArray(take.steps)) return 0;
  let last = 0;
  for (const s of take.steps) {
    if (!ACTED_KINDS.includes(s.kind)) continue;
    const t = Number.isFinite(s.actionEnd) ? s.actionEnd : s.actionAt ?? s.start;
    if (Number.isFinite(t)) last = Math.max(last, t);
  }
  return last;
}

// ---------------------------------------------------------------------------
// Word sync: pin a recorded action to the moment its line is spoken.
//
// A chapter's narration and its footage are produced independently -- the recorder runs the
// page at its own pace, the voice is generated from the script -- and the two were only ever
// related by a single linear scale. That scale is why an annotation could appear 4.4s before
// the word it describes: the callout fired at 9.23s of a 17.28s take, which the 13.87s beat
// squeezed to 7.40s, while the voice only reached "star" at 11.83s.
//
// The fix is to let a step name the word it belongs to (`syncTo: "star"`). The step then gets
// an explicit frame, taken from the narration's own word timeline, instead of inheriting the
// linear mapping. Scenes read these as a per-step map, so one chapter can be part linear and
// part pinned.
//
// Word lookup matches on the spoken form, which the TTS writes without punctuation and
// sometimes splits -- so the search is a normalized substring test over a sliding window,
// not an equality check on whole words.
const normWord = (s) => String(s || "").toLowerCase().replace(/[\s，。！？；：、,.!?;:、"'“”‘’()（）\-—_/]/g, "");

function findWordTime(words, needle) {
  if (!words || !words.length || !needle) return null;
  const target = normWord(needle);
  if (!target) return null;
  // Window sizes from short to long: a phrase may be spoken as several words, and the window
  // that matches the most characters is the right one.
  for (let span = 1; span <= Math.min(6, words.length); span++) {
    for (let i = 0; i + span <= words.length; i++) {
      const joined = words.slice(i, i + span).map((w) => normWord(w.word)).join("");
      if (joined === target) {
        return { startSec: words[i].startMs / 1000, endSec: words[i + span - 1].endMs / 1000 };
      }
    }
  }
  // Fall back to a single word containing the needle (TTS often glues "star。" or "star.").
  for (const w of words) {
    if (normWord(w.word).includes(target)) return { startSec: w.startMs / 1000, endSec: w.endMs / 1000 };
  }
  return null;
}

// Detect when an annotation is actually on screen, from the footage itself.
//
// The take's timestamps are the recorder's own bookkeeping, and they drift: a scroll step is
// logged as 0.8s even when the smooth scroll it triggers runs for several seconds, so every
// later step in the same chapter is stamped earlier than the picture. Measured on this project,
// a callout logged at 16.44s was already visible at 13.0s -- anchoring to the log put the
// narration 3.4s out of step.
//
// The annotation itself is burned into the pixels and is the only accent-orange region on a
// white page, so counting orange pixels per frame locates it exactly. That measurement is what
// the sync anchors use.
function detectAnnotationWindows(clipPath, ffmpegPath) {
  try {
    const W = 216, H = 384, FPS = 8;
    const r = spawnSync(
      ffmpegPath,
      ["-hide_banner", "-loglevel", "error", "-i", clipPath, "-vf", `fps=${FPS},scale=${W}:${H}`, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
      { encoding: "buffer", maxBuffer: 512 * 1024 * 1024 }
    );
    if (!r.stdout || r.status !== 0) return null;
    const buf = r.stdout;
    const frameBytes = W * H * 3;
    const frames = Math.floor(buf.length / frameBytes);
    if (!frames) return null;
    // Burnt-orange accent: strong red, low blue, and clearly not a neutral grey.
    const isAccent = (rr, g, b) => rr > 120 && rr < 235 && g > 25 && g < 115 && b < 70 && rr - b > 70 && rr - g > 55;
    const threshold = Math.round(W * H * 0.004); // the bubble is a solid block, not stray pixels
    const runs = [];
    let open = null;
    for (let i = 0; i < frames; i++) {
      const base = i * frameBytes;
      let c = 0;
      for (let p = 0; p < frameBytes; p += 3) if (isAccent(buf[base + p], buf[base + p + 1], buf[base + p + 2])) c++;
      const t = i / FPS;
      if (c > threshold) {
        if (!open) open = { from: t, to: t };
        else open.to = t;
      } else if (open) {
        if (open.to - open.from >= 0.4) runs.push(open);
        open = null;
      }
    }
    if (open && open.to - open.from >= 0.4) runs.push(open);
    return runs.length ? runs : null;
  } catch {
    return null;
  }
}

// Builds a piecewise time map from take seconds to beat seconds, plus the beat frame at which
// each recorded action fires.
//
// A chapter's narration and its footage are produced independently: the recorder runs the page
// at its own pace, the voice comes from the script. Relating them with one linear scale is what
// put an annotation 4.4s ahead of the word it describes -- the callout fired at 9.23s of a
// 17.28s take, the 13.87s beat squeezed that to 7.40s, while the voice only reached "star" at
// 11.83s. Squeezing the whole take uniformly cannot fix it, because the misalignment is not
// uniform: the page sat still early and then moved quickly.
//
// So the map is piecewise. Steps that name the word they belong to (`syncTo: "star"`) become
// anchor points: the take's action time must land on that word's time. Between anchors the
// footage plays at a constant rate, computed from the two endpoints, and the rate is clamped so
// a bad anchor cannot turn a chapter into a slideshow or a blur.
const MIN_SPEED = 0.55; // take seconds per beat second: below this the motion looks sped up
const MAX_SPEED = 2.4; // above this it crawls

function buildTimeMap(scriptSteps, take, beat, wordsFile, annotationWindows) {
  if (!take || !Array.isArray(take.steps) || !take.duration) {
    return { segments: [{ takeFrom: 0, takeTo: Infinity, beatFrom: 0, rate: 1 }], anchors: [] };
  }
  const words = wordsFile?.words || wordsFile || null;

  // Pair script steps with recorded steps by kind, in order, and collect the anchors that carry
  // a sync target.
  const wanted = [];
  let walked = 0;
  for (const s of scriptSteps || []) {
    const want = String(Object.keys(s)[0] || "");
    while (walked < take.steps.length && take.steps[walked].kind !== want) walked++;
    if (walked >= take.steps.length) break;
    const rec = take.steps[walked++];
    if (s.syncTo) wanted.push({ word: s.syncTo, kind: rec.kind, rec });
  }

  // Where does each annotation actually appear? Prefer the pixel measurement: the take's own
  // timestamps drift by seconds because scroll steps are logged far shorter than they run.
  // The detected windows are in clip time and come back in the same order the annotations were
  // drawn, which is the same order as the script steps that produced them.
  const windows = Array.isArray(annotationWindows) ? annotationWindows : [];
  const anchors = [];
  let winIdx = 0;
  for (const a of wanted) {
    const hit = findWordTime(words, a.word);
    if (!hit) continue;
    let takeSec = a.rec.actionAt ?? a.rec.start;
    if (a.kind === "callout" || a.kind === "highlight") {
      if (windows[winIdx]) {
        takeSec = windows[winIdx].from;
      }
      winIdx++;
    }
    if (!Number.isFinite(takeSec)) continue;
    anchors.push({ takeSec, beatSec: hit.startSec, word: a.word, kind: a.kind });
  }
  anchors.sort((a, b) => a.takeSec - b.takeSec);

  const beatSec = beat.duration / FPS;
  const lead = Math.max(0, firstActionSec(take) - DEAD_LEAD_SEC);
  // The map starts where the footage actually starts playing.
  const points = [{ takeSec: lead, beatSec: 0 }];
  for (const a of anchors) {
    // An anchor before the footage starts cannot be reached; skip rather than build a map that
    // jumps backwards.
    if (a.takeSec <= lead || a.beatSec <= 0) continue;
    points.push({ takeSec: a.takeSec, beatSec: a.beatSec });
  }
  const tailEnd = Math.min(take.duration, lastActionSec(take) + TAIL_HOLD_SEC);
  points.push({ takeSec: Math.max(lead + 0.1, tailEnd), beatSec: beatSec });

  // A monotonically increasing map is required; drop any anchor that would invert the order.
  const clean = [points[0]];
  for (const p of points.slice(1)) {
    const prev = clean[clean.length - 1];
    if (p.takeSec > prev.takeSec && p.beatSec > prev.beatSec) clean.push(p);
  }

  const segments = [];
  for (let i = 0; i + 1 < clean.length; i++) {
    const a = clean[i];
    const b = clean[i + 1];
    const rate = (b.takeSec - a.takeSec) / (b.beatSec - a.beatSec); // take seconds per beat second
    segments.push({
      takeFrom: a.takeSec,
      takeTo: b.takeSec,
      beatFrom: a.beatSec,
      rate: Math.min(MAX_SPEED, Math.max(MIN_SPEED, rate)),
    });
  }

  return { segments, anchors };
}

// Beat frame at which a take time is shown, given the piecewise map.
function takeTimeToBeatFrame(map, takeSec, beat) {
  if (!map || !map.segments.length) return 0;
  const segs = map.segments;
  let seg = segs[segs.length - 1];
  for (const s of segs) {
    if (takeSec <= s.takeTo) {
      seg = s;
      break;
    }
  }
  const beatSec = seg.beatFrom + (takeSec - seg.takeFrom) / seg.rate;
  return Math.max(0, Math.min(beat.duration - 1, Math.round(beatSec * FPS)));
}

function startFrameFor(segment, beat, take) {
  if (!take || !Array.isArray(take.steps) || !take.duration) return 0;
  const first = firstActionSec(take);
  if (!first) return 0;
  const lead = first - DEAD_LEAD_SEC;
  if (lead <= 0.05) return 0;
  const scale = beat.duration / (take.duration * FPS);
  return Math.max(0, Math.round(lead * FPS * scale));
}

export async function runPipeline(slug, { draft = false } = {}, emit = () => {}) {
  const script = readScript(slug);
  const segs = script.segments;
  const sourceUrl = script.url || "screenreel";
  const perf = perfConfig();
  // Sub-progress inside a stage: `done/total` also drives the per-beat grid in the UI.
  // Every log line is tagged with the stage it came from so a card can show its own.
  let stageId = null;
  const log = (msg) => emit("log", msg, stageId);
  const layout = resolveVideoLayout(script, slug, log);
  log(`layout=${layout.name} ${layout.width}x${layout.height}@${layout.fps}fps`);
  const sub = (id, done, total, item) => emit("step-progress", { id, done, total, item });
  const step = async (id, fn) => {
    stageId = id;
    emit("step", { id, status: "running" });
    try {
      const out = await fn();
      emit("step", { id, status: "done", out });
      return out;
    } catch (e) {
      emit("step", { id, status: "failed" });
      throw e;
    } finally {
      stageId = null;
    }
  };

  for (const [id, label, hint, weight] of STEPS) emit("step-meta", { id, label, hint, weight });
  log(`并发设置：录制 ×${perf.record.concurrency}、配音 ×${perf.narration.concurrency}`);

  // 1. validate -------------------------------------------------------------
  await step("validate", async () => {
    if (!segs.length) throw new Error("没有任何段落：先添加段落并填写文案、上传录屏");
    const probes = await mapLimit(segs, Math.max(2, perf.narration.concurrency), async (s) => {
      if (!s.vo || !s.vo.trim()) throw new Error(`段落 ${s.id} 的文案为空`);
      const clip = clipPath(slug, s.id);
      if (!fs.existsSync(clip)) throw new Error(`段落 ${s.id} 还没有上传录屏片段 (${s.id}.mp4)`);
      const info = await probeClip(clip);
      if (!info) throw new Error(`段落 ${s.id} 的片段没有视频轨，请上传有效的 mp4 录屏`);
      log(`${s.id}: ${s.vo.length} 字文案, ${info.width}x${info.height}, ${info.frames} 帧`);
      return info;
    });
    return { segments: probes.length };
  });

  // 2. copy-clips -----------------------------------------------------------
  await step("copy-clips", async () => {
    const pubVideo = path.join(PROJECT_ROOT, "public", "video", slug);
    fs.mkdirSync(pubVideo, { recursive: true });
    for (const s of segs) {
      fs.copyFileSync(clipPath(slug, s.id), path.join(pubVideo, `${s.id}.mp4`));
    }
    // Bring openvidstudio's bundled SFX and music bed into the project's public/.
    // The music bed at public/audio/music-bed.mp3 is auto-detected by stitch_composition.
    // A bed the project already chose (an imported CC0 track, say) is never overwritten:
    // the bundled one is only a fallback for a project that has none.
    const corePublic = path.join(PROJECT_ROOT, "node_modules", "@openvidstudio", "core", "public");
    const sfxSrc = path.join(corePublic, "sfx");
    if (fs.existsSync(sfxSrc)) {
      fs.cpSync(sfxSrc, path.join(PROJECT_ROOT, "public", "sfx"), { recursive: true, force: true });
      const musicSrc = path.join(sfxSrc, "music-bed.mp3");
      const musicDst = path.join(PROJECT_ROOT, "public", "audio", "music-bed.mp3");
      if (fs.existsSync(musicSrc) && !fs.existsSync(musicDst)) {
        fs.mkdirSync(path.dirname(musicDst), { recursive: true });
        fs.copyFileSync(musicSrc, musicDst);
        log("已铺入引擎自带音乐床（项目尚无自备音乐）");
      }
    }
    log(`已复制 ${segs.length} 个片段到 public/video/${slug}/，并铺好音乐/SFX 资源`);
    return {};
  });

  // 3. beats-v1: estimate durations from script length ----------------------
  await step("beats-v1", async () => {
    let start = 0;
    const beats = [];
    beats.push({
      id: "intro",
      start: 0,
      duration: INTRO_FRAMES,
      vo: "",
      transition: "cut",
      visual: { captureMethod: "design", url: "intro" },
    });
    start = INTRO_FRAMES;
    // Chapter transitions: fade in from the intro, then the quiet cycle above.
    segs.forEach((s, i) => {
      const duration = Math.ceil((s.vo.length / CHARS_PER_SEC) * FPS) + PAD_FRAMES;
      beats.push({
        id: s.id,
        start,
        duration,
        vo: s.vo,
        transition: i === 0 ? FIRST_CHAPTER_TRANSITION : CHAPTER_TRANSITIONS[(i - 1) % CHAPTER_TRANSITIONS.length],
        visual: { captureMethod: "recording", url: "user-clip", interactions: [] },
      });
      start += duration;
    });
    beats.push({
      id: "outro",
      start,
      duration: OUTRO_FRAMES,
      vo: "",
      transition: "fade",
      visual: { captureMethod: "design", url: "outro" },
    });
    start += OUTRO_FRAMES;
    fs.writeFileSync(
      path.join(PROJECT_ROOT, "src", "videos", slug, "beats.json"),
      JSON.stringify({ fps: FPS, layout: layout.name, title: slug, narration: "voice", beats }, null, 2)
    );
    log(`beats 初稿: 共 ${start} 帧 (${(start / FPS).toFixed(1)}s)，含片头片尾，稍后按实测音频修正`);
    return { totalFrames: start };
  });

  // 4. narration ------------------------------------------------------------
  await step("narration", async () => {
    const { engine, voice } = narrationConfig();
    const beatIds = segs.map((s) => s.id);
    // The narration tool writes one mp3 per beat and reads the shared beats.json,
    // so a per-beat call touches only its own files. Concurrency turns N sequential
    // network round-trips into a handful, which is the slowest part of the pre-render
    // half. A beat that comes back missing/short is retried on its own.
    const expect = (id) => segs.find((s) => s.id === id).vo.length / CHARS_PER_SEC;
    const spoken = new Map();
    const warnings = [];
    let done = 0;
    sub("narration", 0, beatIds.length);

    const one = async (beatId) => {
      let lastWarn = null;
      for (let attempt = 0; attempt <= perf.record.retries; attempt++) {
        let r;
        try {
          r = runGenerateNarration({
            projectRoot: PROJECT_ROOT,
            videoName: slug,
            engine,
            voice,
            overwrite: true,
            padSeconds: 0,
            beatIds: [beatId],
          });
        } catch (e) {
          lastWarn = e.message;
          continue;
        }
        const w = r.written.find((x) => x.beatId === beatId);
        const tooShort = w && w.spokenSeconds < expect(beatId) * 0.6;
        if (w && !tooShort) {
          spoken.set(beatId, w.spokenSeconds);
          return true;
        }
        lastWarn = tooShort ? `${beatId} 音频过短 (${w.spokenSeconds.toFixed(1)}s)` : `${beatId} 未生成`;
      }
      warnings.push(lastWarn || `${beatId} 配音失败`);
      return false;
    };

    await mapLimit(beatIds, perf.narration.concurrency, async (beatId) => {
      const ok = await one(beatId);
      if (!ok) log(`配音失败 ${beatId}（已重试）`);
      done++;
      sub("narration", done, beatIds.length, beatId);
      return ok;
    });

    for (const id of beatIds) if (spoken.has(id)) log(`配音 ${id}: ${spoken.get(id).toFixed(1)}s`);
    const missing = beatIds.filter((id) => !spoken.has(id));
    if (missing.length) throw new Error(`配音缺失: ${missing.join(", ")} — ${warnings.join(" | ") || "详见日志"}`);
    return { clips: spoken.size };
  });

  // 5. beats-fit: rewrite durations from the measured mp3s ------------------
  await step("beats-fit", async () => {
    const beatsFile = path.join(PROJECT_ROOT, "src", "videos", slug, "beats.json");
    const beats = JSON.parse(fs.readFileSync(beatsFile, "utf8"));
    // One ffprobe per beat, independent of one another: probe them in parallel, then
    // walk the results in order so the timeline still accumulates sequentially.
    const durs = await mapLimit(beats.beats, Math.max(2, perf.narration.concurrency), async (b) => {
      if (b.id === "intro") return INTRO_FRAMES;
      if (b.id === "outro") return OUTRO_FRAMES;
      const mp3 = path.join(PROJECT_ROOT, "public", "audio", "vo", `${b.id}.mp3`);
      const meta = await ffprobe(mp3);
      const sec = Number(meta.format?.duration || 0);
      if (!sec) throw new Error(`无法读取配音时长: ${b.id}.mp3`);
      return Math.round(sec * FPS) + PAD_FRAMES;
    });
    let start = 0;
    beats.beats.forEach((b, i) => {
      b.duration = durs[i];
      b.start = start;
      start += b.duration;
    });
    fs.writeFileSync(beatsFile, JSON.stringify(beats, null, 2));
    log(`节拍对齐完成: 总长 ${start} 帧 (${(start / FPS).toFixed(1)}s)`);
    return { totalFrames: start };
  });

  // 6. scenes: ClipBeat.tsx shared component + one thin wrapper per segment --
  await step("scenes", async () => {
    const scenesDir = path.join(PROJECT_ROOT, "src", "videos", slug, "scenes");
    fs.mkdirSync(scenesDir, { recursive: true });
    const infos = await mapLimit(segs, Math.max(2, perf.narration.concurrency), async (s) => {
      const info = await probeClip(path.join(PROJECT_ROOT, "public", "video", slug, `${s.id}.mp4`));
      if (!info || !info.frames) throw new Error(`无法探测片段帧数: ${s.id}`);
      return info;
    });
    const beats = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "src", "videos", slug, "beats.json"), "utf8"));
    const L = sceneLayout(layout);
    fs.writeFileSync(
      path.join(scenesDir, "ClipBeat.tsx"),
      `// @ts-nocheck
// Shared recording scene: a chapter strip, a full-width cropped window, and a caption
// band underneath. Auto-generated by the studio pipeline -- edit the template in
// studio/pipeline.mjs instead, since the next run overwrites this file.
import React from "react";
import { AbsoluteFill, Audio, Freeze, OffthreadVideo, staticFile, useCurrentFrame } from "remotion";
import { Atmosphere, Caption, Click, LookPass, TypingSfx, useNarrationWords, E, tween } from "@openvidstudio/core";

// Sound effects are intentionally quiet: they sit under the narration, not next to it.
const SFX_VOLUME = 0.18;

const BG = "#1c1917";
const ACCENT = "#f97316";
const INK = "#faf8f3";
const INK_2 = "#a8a29e";

// Layout, top to bottom.
//
// Desktop 16:9 is the default. A matching capture is composited edge to edge; a non-16:9 clip
// is fitted whole and centred so no page content is cut. The vertical profile keeps the original
// portrait framing: a portrait capture is shown 1:1, while a landscape capture is fitted into the
// band between strip and caption with a blurred copy behind it.
const IS_DESKTOP = ${L.desktop};
const PAD = ${L.pad};
const STRIP_TOP = ${L.stripTop};
const STRIP_H = ${L.stripH};
const WINDOW_TOP = STRIP_TOP + STRIP_H + 40;
const FRAME_W = ${L.frameW};
const FRAME_H = ${L.frameH};

// Desktop is a full-bleed 16:9 frame with no phone UI chrome, so the caption sits 64px off
// the bottom edge. Vertical keeps Douyin's player safe area: the account name, caption and
// music bar cover the bottom ~22%, and the like/comment column covers the right ~18%.
const CAPTION_BOTTOM = ${L.captionBottom};
const CAPTION_SIDE = ${L.captionSide};
const CAPTION_MAX_W = ${L.captionMaxW};
const CAPTION_MAX_LINES = IS_DESKTOP ? 2 : 3;
const CAPTION_PAD_X = 34;
const CAPTION_AVAILABLE_W = CAPTION_MAX_W - CAPTION_PAD_X * 2;
const STRIP_TITLE_FONT = ${L.stripTitleFont};
const STRIP_URL_FONT = ${L.stripUrlFont};
const STRIP_URL_MAX = ${L.stripUrlMax};
const CAPTION_FONT_MAX = ${L.captionFontMax};
const CAPTION_FONT_MID = ${L.captionFontMid};
const CAPTION_FONT_MIN = ${L.captionFontMin};
const CAPTION_FALLBACK_FONT = ${L.captionFallbackFont};
// Where a capture is placed. Desktop uses the full 16:9 frame, or a centred contain fit for
// clips whose aspect ratio differs. In vertical, a portrait capture fills the frame and a
// landscape capture is centred in the band between the strip and caption.
const MEDIA_TOP = 0;
const MEDIA_BOTTOM = FRAME_H;
const MEDIA_H = MEDIA_BOTTOM - MEDIA_TOP;
// The band a landscape capture is fitted into, kept clear of the strip and the caption.
const LANDSCAPE_TOP = WINDOW_TOP;
const LANDSCAPE_H = FRAME_H - CAPTION_BOTTOM - 24 - LANDSCAPE_TOP;

// One phrase card at a time, karaoke-highlighted. The words come from the narration timing
// file, so the card changes when the voice says the phrase, not on a fixed timer.
// Card boundaries are mapped by consuming the word stream against each phrase in order:
// an even split by word count drifts, because phrases have unequal lengths.
const PhraseCaption = ({ beatId, phrases, out }) => {
  const frame = useCurrentFrame();
  const narration = useNarrationWords(beatId);
  if (!narration.available) {
    return <Caption text={(phrases || []).join(" ")} at={6} out={out} fontSize={CAPTION_FALLBACK_FONT} position="bottom" />;
  }
  const cur = narration.wordAt(frame);
  const words = narration.words || [];
  if (!words.length) return null;
  const list = phrases && phrases.length ? phrases : [words.map((w) => w.word).join("")];

  // Greedy: for each phrase, consume as many words as its character count needs. Punctuation
  // is not a word in the timing file, so it must not count toward the target or every card
  // after the first drifts forward by one clause.
  const wordLen = (w) => [...w].filter((ch) => !/[\\s，。！？；：、,.!?;:]/.test(ch)).length;
  const estimateWordWidth = (word, fontSize) => {
    let width = 0;
    for (const ch of word) {
      if (/[\\s，。！？；：、,.!?;:]/.test(ch)) width += fontSize * 0.3;
      else if (ch.charCodeAt(0) < 256) width += fontSize * 0.55;
      else width += fontSize;
    }
    return width;
  };
  const phraseBounds = [];
  let wi = 0;
  for (let p = 0; p < list.length && wi < words.length; p++) {
    const target = wordLen(list[p]);
    let used = 0;
    const start = wi;
    while (wi < words.length && (used < target || wi === start)) {
      used += wordLen(words[wi].word);
      wi++;
    }
    phraseBounds.push([start, wi]);
  }
  if (wi < words.length && phraseBounds.length) phraseBounds[phraseBounds.length - 1][1] = words.length;

  // Split any phrase that would need more than the allowed number of lines into additional
  // cards. Width is estimated from the rendered glyph classes; a single over-wide word still
  // gets its own card so the loop always advances.
  const maxCardWidth = CAPTION_AVAILABLE_W * CAPTION_MAX_LINES;
  const bounds = [];
  for (const [start, end] of phraseBounds) {
    const phraseText = words.slice(start, end).map((w) => w.word).join("");
    const phraseLen = [...phraseText].length;
    const fontSize = phraseLen <= 26 ? CAPTION_FONT_MAX : phraseLen <= 34 ? CAPTION_FONT_MID : CAPTION_FONT_MIN;
    let childStart = start;
    let usedWidth = 0;
    for (let i = start; i < end; i++) {
      const wordWidth = estimateWordWidth(words[i].word, fontSize);
      const gap = i > childStart ? fontSize * 0.12 : 0;
      if (i > childStart && usedWidth + gap + wordWidth > maxCardWidth) {
        bounds.push([childStart, i]);
        childStart = i;
        usedWidth = wordWidth;
      } else {
        usedWidth += gap + wordWidth;
      }
    }
    bounds.push([childStart, end]);
  }

  const idx = cur ? cur.index : 0;
  let card = bounds.findIndex(([a, b]) => idx >= a && idx < b);
  if (card < 0) card = bounds.length - 1;
  const [firstWord, lastWord] = bounds[card] || [0, words.length];
  const cardWords = words.slice(firstWord, lastWord);
  const cardLen = [...cardWords.map((w) => w.word).join("")].length;
  const cardFont = cardLen <= 26 ? CAPTION_FONT_MAX : cardLen <= 34 ? CAPTION_FONT_MID : CAPTION_FONT_MIN;
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: CAPTION_BOTTOM, display: "flex", justifyContent: "center", padding: "0 " + CAPTION_SIDE }}>
      <div style={{ background: "rgba(14,12,11,0.92)", border: "1px solid rgba(250,248,243,0.18)", borderRadius: 20, padding: "20px 34px", display: "flex", flexWrap: "wrap", gap: "0.12em", justifyContent: "center", maxWidth: CAPTION_MAX_W, boxShadow: "0 10px 44px rgba(0,0,0,0.55), 0 0 0 6px rgba(14,12,11,0.55)" }}>
        {cardWords.map((w, i) => {
          const active = cur && cur.index === firstWord + i;
          return (
            <span key={firstWord + i} style={{ fontSize: cardFont, lineHeight: 1.3, fontWeight: active ? 800 : 600, color: active ? ACCENT : INK, textShadow: "0 2px 4px rgba(0,0,0,0.7)", display: "inline-block" }}>
              {w.word}
            </span>
          );
        })}
      </div>
    </div>
  );
};

// Desktop puts the strip on a translucent bar so it stays readable over full-bleed footage;
// vertical keeps the original bare strip above the phone capture.
const STRIP_OVERLAY = IS_DESKTOP
  ? { background: "rgba(12,10,9,0.55)", border: "1px solid rgba(250,248,243,0.16)", borderRadius: 16, padding: "0 24px", backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)" }
  : {};

const ChapterStrip = ({ index, total, title, url }) => (
  <div style={{ position: "absolute", top: STRIP_TOP, left: PAD, right: PAD, height: STRIP_H, boxSizing: "border-box", display: "flex", alignItems: "center", gap: 18, ...STRIP_OVERLAY }}>
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      {Array.from({ length: total }).map((_, i) => (
        <span
          key={i}
          style={{
            display: "inline-block",
            width: i === index ? 46 : 12,
            height: 12,
            borderRadius: 8,
            background: i === index ? ACCENT : "rgba(250,248,243,0.22)",
          }}
        />
      ))}
    </div>
    <div style={{ fontFamily: "Inter, system-ui, sans-serif", fontSize: 20, fontWeight: 700, color: ACCENT, flex: "none", fontVariantNumeric: "tabular-nums" }}>
      {String((index || 0) + 1).padStart(2, "0")}/{String(total || 1).padStart(2, "0")}
    </div>
    <div style={{ fontFamily: "Inter, system-ui, sans-serif", fontSize: STRIP_TITLE_FONT, fontWeight: 800, letterSpacing: "-0.01em", color: INK, flex: "none", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: IS_DESKTOP ? 760 : 340 }}>
      {title || ""}
    </div>
    <div style={{ flex: 1 }} />
    {url ? (
      <div style={{ fontFamily: "Consolas, monospace", fontSize: STRIP_URL_FONT, color: INK_2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: STRIP_URL_MAX }}>
        {url.replace(/^https?:\\/\\//, "")}
      </div>
    ) : null}
  </div>
);

export const ClipBeat = ({ clip, phrases, beatId, title, url, duration, clipW, clipH, clipFrames, variant, index, total, timeMap, clickCues, charCues, focusCues, cursorPath }) => {
  const frame = useCurrentFrame();
  // A slow push-in adds life to still-ish landscape footage, but desktop is full-bleed: scaling
  // it would crop the page edges and text. Portrait footage already moves via page scrolling.
  const isPortrait = !IS_DESKTOP && clipH >= clipW;
  const push = isPortrait ? 1 : tween(frame, [0, duration], [1.0, 1.03], E.drift);
  // The first chapter answers the cover with the same whoosh the cover used, so the join is one
  // gesture rather than a silent cut into motion. Later chapters arrive quietly.
  const entersWithWhoosh = index === 0;
  // Which moment of the recording to show. The map is piecewise (see buildTimeMap): each band
  // plays the footage at its own rate, so a synced action lands on the word it belongs to
  // instead of wherever a single global scale happened to put it. Scenes scrub with <Freeze>,
  // so a varying rate costs nothing at render time.
  // timeMap is the segment list itself (JSON cannot carry an object with methods, and the scene
  // wrapper passes an array). Accept both shapes so an older generated wrapper still works.
  const SEGMENTS = Array.isArray(timeMap) && timeMap.length
    ? timeMap
    : timeMap && Array.isArray(timeMap.segments) && timeMap.segments.length
      ? timeMap.segments
      : [{ takeFrom: 0, takeTo: 1e9, beatFrom: 0, rate: 1 }];
  const beatSec = frame / 30;
  // Each segment knows the take second it starts from and the beat second it starts at, so its
  // beat-second end is start + span/rate. Walking in order finds the band the current frame is in.
  let seg = SEGMENTS[SEGMENTS.length - 1];
  for (let i = 0; i < SEGMENTS.length; i++) {
    const s = SEGMENTS[i];
    const beatEnd = s.beatFrom + (s.takeTo - s.takeFrom) / s.rate;
    if (beatSec < beatEnd) {
      seg = s;
      break;
    }
  }
  // A clamped rate makes the band end earlier or later than its anchor promised, so a frame can
  // fall in the gap between two bands. Clamping the local offset at 0 keeps the picture on the
  // band's first frame instead of jumping backwards.
  const localSec = Math.max(0, beatSec - seg.beatFrom);
  const clipAt = Math.round((seg.takeFrom + localSec * seg.rate) * 30);
  const clipStart = Math.max(0, Math.min(clipFrames - 1, clipAt));
  // Desktop 16:9 uses the full frame. A non-16:9 desktop clip is contain-fitted and centred so
  // no content is cut; vertical keeps its original portrait/full or landscape-band framing.
  const clipRatio = clipW / clipH;
  const frameRatio = FRAME_W / FRAME_H;
  const isWide = Math.abs(clipRatio - frameRatio) <= 0.01;
  let fitW;
  let fitH;
  let mediaTop;
  let mediaLeft;
  if (IS_DESKTOP && !isWide) {
    const scale = Math.min(FRAME_W / clipW, FRAME_H / clipH);
    fitW = Math.round(clipW * scale);
    fitH = Math.round(clipH * scale);
    mediaTop = Math.round((FRAME_H - fitH) / 2);
    mediaLeft = Math.round((FRAME_W - fitW) / 2);
  } else if (IS_DESKTOP || isPortrait) {
    fitW = FRAME_W;
    fitH = FRAME_H;
    mediaTop = 0;
    mediaLeft = 0;
  } else {
    fitW = FRAME_W - PAD * 2;
    fitH = Math.round((fitW * clipH) / clipW);
    mediaTop = LANDSCAPE_TOP + Math.round((LANDSCAPE_H - fitH) / 2);
    mediaLeft = PAD;
  }
  // Camera: zoom toward the click target (boxes from take.json) and dim the rest so the eye
  // lands where the action is. Falls back to the slow push when no focus cue fires.
  let zoomK = 0;
  let focusLocalX = fitW / 2;
  let focusLocalY = fitH / 2;
  if (!isPortrait && Array.isArray(focusCues) && focusCues.length) {
    for (const c of focusCues) {
      const kIn = tween(frame, [Math.max(0, c.frame - 8), c.frame], [0, 1], E.drift);
      const kOut = tween(frame, [c.frame + 42, c.frame + 66], [1, 0], E.drift);
      const k = Math.min(kIn, kOut);
      if (k > zoomK) {
        zoomK = k;
        focusLocalX = c.x * (fitW / clipW);
        focusLocalY = c.y * (fitH / clipH);
      }
    }
  }
  const zoomScale = push * (1 + 0.45 * zoomK);
  const originX = (zoomK > 0 ? focusLocalX : fitW / 2) + "px";
  const originY = (zoomK > 0 ? focusLocalY : fitH / 2) + "px";
  const spotX = mediaLeft + focusLocalX;
  const spotY = mediaTop + focusLocalY;
  // Synthetic cursor: ease along the recorded action path (clip pixels), mapped into the media
  // box. The recorder's own cursor is off, so this is the only pointer on screen.
  const path = Array.isArray(cursorPath) ? cursorPath : [];
  let curX = path.length ? path[0].x : clipW / 2;
  let curY = path.length ? path[0].y : clipH / 2;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (p.frame <= frame) { curX = p.x; curY = p.y; }
    else {
      const prev = i > 0 ? path[i - 1] : p;
      const t = tween(frame, [prev.frame, p.frame], [0, 1], E.drift);
      curX = prev.x + (p.x - prev.x) * t;
      curY = prev.y + (p.y - prev.y) * t;
      break;
    }
  }
  const cursorLocalX = curX * (fitW / clipW);
  const cursorLocalY = curY * (fitH / clipH);
  // Chapter entrance: alternate a slide-in and a soft zoom/blur, so joins feel directed.
  const entranceX = tween(frame, [0, 10], [42, 0], E.drift);
  const entranceZoom = tween(frame, [0, 12], [1.06, 1], E.drift);
  const entranceBlur = index % 2 === 1 ? tween(frame, [0, 10], [5, 0], E.drift) : 0;
  const entranceOpacity = tween(frame, [0, 6], [0, 1], E.drift);
  return (
    <AbsoluteFill style={{ background: "radial-gradient(circle at 32% 18%, #24201c 0%, #1c1917 55%, #141110 100%)" }}>
      <div style={{ position: "absolute", top: 0, left: 0, height: 6, zIndex: 20, background: ACCENT, width: Math.min(100, ((index || 0) + frame / Math.max(1, duration)) / Math.max(1, total) * 100) + "%" }} />
      {entersWithWhoosh ? <Audio src={staticFile("sfx/whoosh.wav")} volume={0.3} /> : null}
      {clickCues?.length ? clickCues.map((f2, i) => <Click key={i} at={f2} volume={SFX_VOLUME} />) : null}
      {charCues?.length ? <TypingSfx charFrames={charCues} volume={SFX_VOLUME} /> : null}
      {IS_DESKTOP ? null : (
        <AbsoluteFill style={{ overflow: "hidden" }}>
          <Freeze frame={clipStart}>
            <OffthreadVideo
              src={staticFile(clip)}
              muted
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                filter: isPortrait ? "blur(50px) brightness(0.6)" : "blur(44px) saturate(1.35) brightness(0.72)",
                transform: "scale(1.25)",
              }}
            />
          </Freeze>
          {isPortrait ? null : (
            <AbsoluteFill style={{ background: "linear-gradient(180deg, rgba(20,18,16,0.72) 0%, rgba(20,18,16,0.5) 42%, rgba(20,18,16,0.78) 100%)" }} />
          )}
        </AbsoluteFill>
      )}
      <Atmosphere intensity={0.14} colors={["#c2410c"]} seed={variant + 2} />
      <div
        style={{
          position: "absolute",
          top: mediaTop,
          left: mediaLeft,
          width: fitW,
          height: fitH,
          overflow: "hidden",
          borderRadius: IS_DESKTOP ? 18 : isPortrait ? 0 : 18,
          border: IS_DESKTOP ? "1px solid rgba(250,248,243,0.10)" : isPortrait ? "none" : "1px solid rgba(250,248,243,0.16)",
          boxShadow: IS_DESKTOP ? "0 24px 80px rgba(0,0,0,0.55)" : isPortrait ? "none" : "0 30px 90px rgba(0,0,0,0.72)",
          background: "#0b0a09",
          transform: "translateX(" + entranceX + "px) scale(" + zoomScale * entranceZoom + ")",
          transformOrigin: originX + " " + originY,
          opacity: entranceOpacity,
          filter: entranceBlur > 0.05 ? "blur(" + entranceBlur + "px)" : undefined,
        }}
      >
        <Freeze frame={clipStart}>
          <OffthreadVideo src={staticFile(clip)} style={{ width: "100%", height: "100%", objectFit: IS_DESKTOP ? (isWide ? "cover" : "contain") : "fill", display: "block" }} />
        </Freeze>
        <svg width="26" height="28" viewBox="0 0 14 22" style={{ position: "absolute", left: cursorLocalX - 1, top: cursorLocalY - 1, zIndex: 12, filter: "drop-shadow(0 2px 3px rgba(0,0,0,0.55))" }}>
          <path d="M0 0 L0 18 L4.6 14 L7.4 20.5 L9.8 19.4 L7 13 L13 13 Z" fill="#faf8f3" stroke="#1c1917" strokeWidth="1" />
        </svg>
        {(focusCues || []).map((c, ci) => {
          const k = frame - c.frame;
          if (k < 0 || k > 16) return null;
          const prog = k / 16;
          const lx = c.x * (fitW / clipW);
          const ly = c.y * (fitH / clipH);
          const rr = 10 + prog * 34;
          return <div key={ci} style={{ position: "absolute", left: lx - rr, top: ly - rr, width: rr * 2, height: rr * 2, borderRadius: "50%", border: "2px solid rgba(194,65,12," + 0.75 * (1 - prog) + ")", zIndex: 11 }} />;
        })}
        {/* A vertical portrait capture runs to the frame edges, so the strip and caption need
            their own wash to stay legible over whatever the page happens to show there. */}
        {isPortrait ? (
          <>
            <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: MEDIA_TOP + 120, background: "linear-gradient(180deg, rgba(12,10,9,0.86) 0%, rgba(12,10,9,0.55) 55%, transparent 100%)" }} />
            <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 300, background: "linear-gradient(0deg, rgba(12,10,9,0.9) 0%, rgba(12,10,9,0.5) 60%, transparent 100%)" }} />
          </>
        ) : null}
      </div>
      {IS_DESKTOP && zoomK > 0.01 ? (
        <AbsoluteFill style={{ pointerEvents: "none", background: "radial-gradient(circle 560px at " + spotX + "px " + spotY + "px, rgba(0,0,0,0) 0%, rgba(0,0,0," + 0.3 * zoomK + ") 100%)" }} />
      ) : null}
      {title ? (
        <div style={{ position: "absolute", left: 64, bottom: CAPTION_BOTTOM + 96, zIndex: 18, display: "flex", alignItems: "center", gap: 14, padding: "14px 22px", borderRadius: 14, background: "rgba(14,12,11,0.82)", border: "1px solid rgba(250,248,243,0.16)", opacity: tween(frame, [0, 8, 40, 54], [0, 1, 1, 0], E.drift), transform: "translateY(" + tween(frame, [0, 10], [10, 0], E.drift) + "px)" }}>
          <div style={{ width: 6, height: 30, borderRadius: 3, background: ACCENT }} />
          <div style={{ fontFamily: "Inter, system-ui, sans-serif", fontSize: 22, fontWeight: 800, color: INK }}>{title}</div>
        </div>
      ) : null}
      <ChapterStrip index={index || 0} total={total || 1} title={title} url={url} />
      <PhraseCaption beatId={beatId} phrases={phrases} out={Math.round(duration * 0.94)} />
      <LookPass grain={0.03} vignette={isPortrait ? 0.06 : 0.16} warmth={0.05} />
    </AbsoluteFill>
  );
};
`
    );
    const beatById = new Map(beats.beats.map((b) => [b.id, b]));
    segs.forEach((s, i) => {
      const b = beatById.get(s.id);
      const name = stitchSceneName(s.id);
      const take = readTake(s);
      // The footage's own clock, mapped onto the beat's clock. Synced steps (`syncTo` in
      // script.json) anchor the two timelines to the same word, and everything between anchors
      // plays at a constant rate derived from them. Annotation moments come from the pixels, not
      // from the take log, because the log drifts (see detectAnnotationWindows).
      const clipFile = path.join(PROJECT_ROOT, "public", "video", slug, `${s.id}.mp4`);
      const windows = detectAnnotationWindows(clipFile, ffmpegBin());
      const timeMap = buildTimeMap(s.steps, take, b, readWords(s.id), windows);
      for (const a of timeMap.anchors) {
        log(`${name} 对齐「${a.word}」: 素材 ${a.takeSec.toFixed(2)}s -> 成片 ${a.beatSec.toFixed(2)}s`);
      }
      if (timeMap.segments.length > 1) {
        log(`${name} 变速: ${timeMap.segments.map((x) => x.rate.toFixed(2) + "x").join(" -> ")}`);
      }
      // Real per-action frames from the take, so the SFX line up with what happened.
      const cues = sfxCuesFor(s, b, take, timeMap);
      const focusCues = focusCuesFor(take, timeMap, b, infos[i]);
      const cursorPath = cursorPathFor(take, timeMap, b, infos[i]);
      if (cues) {
        log(`${name} 音效: ${cues.clicks.length} 次点击, ${cues.typings.length} 个字符`);
      } else {
        log(`${name} 音效: 无真实动作时间（跳过）`);
      }
      fs.writeFileSync(
        path.join(scenesDir, `${name}.tsx`),
        `// @ts-nocheck
// Generated by studio pipeline. The wrapper only pins this segment's facts;
// the layout lives in ClipBeat.tsx.

import React from "react";
import { ClipBeat } from "./ClipBeat";

export const ${name}: React.FC = () => (
  <ClipBeat
    clip="video/${slug}/${s.id}.mp4"
    phrases={${JSON.stringify(captionPhrases(s.vo))}}
    beatId=${JSON.stringify(s.id)}
    title=${JSON.stringify(s.label || "")}
    url=${JSON.stringify(s.sourceUrl || sourceUrl)}
    duration={${b.duration}}
    clipW={${infos[i].width}}
    clipH={${infos[i].height}}
    clipFrames={${infos[i].frames}}
    variant={${i}}
    index={${i}}
    total={${segs.length}}
    timeMap={${JSON.stringify(timeMap.segments)}}
    clickCues={${JSON.stringify(cues?.clicks || [])}}
    charCues={${JSON.stringify(cues?.typings || [])}}
    focusCues={${JSON.stringify(focusCues || [])}}
    cursorPath={${JSON.stringify(cursorPath || [])}}
  />
);
`
      );
      log(`场景 ${name}: ${b.duration} 帧, 素材 ${infos[i].width}x${infos[i].height} @ ${infos[i].frames} 帧`);
    });

    const introBeat = beatById.get("intro");
    const outroBeat = beatById.get("outro");
    // The intro is the cover: a big title, one readable slogan, the real chapter list,
    // and the repo. Everything is a pure function of the script, so it is generated for
    // every video. Styles are inline because this file is compiled by Remotion directly.
    const coverSlogan = script.coverSlogan || (segs.find((s) => s.vo)?.vo || "").slice(0, 24);
    // The cover is read at thumbnail size, so it needs a title a viewer would recognise as the
    // SUBJECT ("Octop 中文教程"), not the project's folder name ("learn-octop"). A slug is the
    // one string that is always available and never the right answer here, so it is used only
    // when the script gives nothing else: coverTitle wins, then a human-looking title, then the
    // first chapter label, and the slug last.
    const coverTitle = (() => {
      const given = (script.coverTitle || "").trim();
      if (given) return given;
      const title = (script.title || "").trim();
      const looksLikeSlug = !title || title === slug || /^[a-z0-9]+(-[a-z0-9]+)+$/.test(title);
      if (!looksLikeSlug) return title;
      const label = (segs.find((s) => s.label)?.label || "").trim();
      if (label) return label.replace(/^[^：:]*[：:]/, "").trim() || label;
      return title || slug;
    })();
    const coverLabels = segs.map((s) => s.label).filter(Boolean).slice(0, 4);
    const coverDomain = (() => {
      try {
        return new URL(sourceUrl).host + new URL(sourceUrl).pathname.replace(/\/$/, "");
      } catch {
        return sourceUrl;
      }
    })();
    // The docs site a reader would actually open. Taken from the script when given (the page's own
    // "在线阅读" link), otherwise derived from the repo URL by the usual pages convention. A cover
    // that only says "look at this repo" makes the viewer do the work; a readable link does not.
    const coverReadUrl = (() => {
      const given = (script.readUrl || "").trim();
      if (given) return given.replace(/^https?:\/\//, "");
      const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/.exec(sourceUrl);
      return m ? `${m[1]}.github.io/${m[2]}/` : "";
    })();
    fs.writeFileSync(
      path.join(scenesDir, "Intro.tsx"),
      `// @ts-nocheck
// Generated by the studio pipeline. This scene IS the cover: it is the video's first
// frame and the poster frame, so it must read at thumbnail size.
//
// Two colours only (pure white on pure black, one yellow that doubles as the accent) and
// three blocks: what it is, what it promises, and a white "evidence" card listing what the
// video actually covers. No browser screenshot: a full page shot shrinks into noise at
// thumbnail size and leaks account names.
import React from "react";
import { AbsoluteFill, Audio, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

const INK = "#ffffff";
const ACCENT = "#ffe600";
const IS_DESKTOP = ${layout.name === "desktop"};

const TITLE = ${JSON.stringify(coverTitle)};
const SLOGAN = ${JSON.stringify(coverSlogan)};
const LABELS: string[] = ${JSON.stringify(coverLabels)};
// Each chapter label is "定位：读懂真实的 AI Agent 平台" -- a tag and a claim. Split them so the
// card can show the tag small and the claim large, which both reads better at thumbnail size and
// gives the card enough content to fill a 9:16 frame without stretching empty space.
const ROWS = LABELS.map((s) => {
  const m = /^([^：:]{1,10})[：:]\\s*(.+)$/.exec(s);
  return m ? { tag: m[1], claim: m[2] } : { tag: "", claim: s };
});
const LABEL_FONT = (() => {
  const longest = ROWS.reduce((n, r) => Math.max(n, r.claim.length), 0);
  if (IS_DESKTOP) {
    if (longest > 24) return 30;
    if (longest > 19) return 32;
    return 34;
  }
  if (longest > 24) return 40;
  if (longest > 19) return 46;
  return 52;
})();
// The title must never break mid-word: "Octop 中文教程" at a fixed 196px wrapped as
// "Octop 中 / 文教程", which reads as two unrelated lines on a cover. Size it from the string
// instead, and keep CJK words together.
const TITLE_FONT = (() => {
  const n = TITLE.length;
  if (IS_DESKTOP) {
    if (TITLE.includes(" ")) return n > 14 ? 84 : n > 10 ? 88 : 96;
    return n > 12 ? 84 : n > 8 ? 96 : 118;
  }
  if (TITLE.includes(" ")) return n > 14 ? 118 : n > 10 ? 142 : 168;
  return n > 12 ? 132 : n > 8 ? 164 : 196;
})();
// Keep a Latin word whole and let CJK break normally; "keep-all" would let a mixed title
// overflow the frame instead of wrapping, which is the other failure mode.
const TITLE_BREAK = "normal";
const DOMAIN = ${JSON.stringify(coverDomain)};
const READ_URL = ${JSON.stringify(coverReadUrl)};
const COVER_PAD = IS_DESKTOP ? "64px 96px 56px" : "120px 84px 96px";
const SLOGAN_FONT = IS_DESKTOP ? 52 : 72;
const SLOGAN_MAX_W = IS_DESKTOP ? 1150 : 940;
const CARD_PAD = IS_DESKTOP ? "22px 30px 24px" : "40px 44px 44px";
const CARD_TITLE_FONT = IS_DESKTOP ? 28 : 34;
const CARD_MARGIN_TOP = IS_DESKTOP ? 32 : 64;
const ROW_GAP = IS_DESKTOP ? 14 : 38;
const ROW_GAP_X = IS_DESKTOP ? 18 : 24;
const BADGE_SIZE = IS_DESKTOP ? 50 : 68;
const BADGE_FONT = IS_DESKTOP ? 26 : 36;
const TAG_FONT = IS_DESKTOP ? 20 : 30;
const READ_FONT = IS_DESKTOP ? 28 : 34;
const READ_LABEL_FONT = IS_DESKTOP ? 22 : 26;
const FOOTER_FONT = IS_DESKTOP ? 24 : 28;
const FOOTER_TAG_FONT = IS_DESKTOP ? 22 : 26;

export const Intro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  // The first frame of this scene is the video's cover and Douyin's poster frame, so it cannot
  // be empty OR dim: a half-faded cover looks washed out in a feed thumbnail. It starts fully
  // visible and the entrance comes from motion (a small rise) instead of opacity.
  const rise = (delay: number) => {
    const p = spring({ frame: frame - delay, fps, config: { damping: 200, mass: 0.6 } });
    return { opacity: 1, transform: "translateY(" + (1 - p) * 30 + "px)" };
  };
  // The arrow draws in after the blocks have landed, so the eye follows the same order the
  // cover reads in.
  const arrow = interpolate(frame, [10, 24], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  // A very slow push over the whole hook. Static type on a phone reads as a still image; two
  // percent of scale over 2.5s is enough to feel alive without being noticeable as a zoom.
  const breath = interpolate(frame, [0, 75], [1, 1.02], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ backgroundColor: "#000000", fontFamily: "Manrope, 'Noto Sans SC', 'Microsoft YaHei', system-ui, sans-serif" }}>
      {/* The hook used to be silent for its whole 2.5s, which on a phone reads as "nothing is
          happening". A soft whoosh under the title entrance gives the first second a sense of
          arrival without competing with the narration that starts in chapter one. */}
      <Audio src={staticFile("sfx/whoosh.wav")} volume={0.22} />
      {/* A slow brightness breath keeps the still frame alive: the cover is mostly static type,
          so a gentle pulse is the only motion the eye gets before the first chapter starts. */}
      <AbsoluteFill
        style={{
          background: "radial-gradient(ellipse 65% 42% at 50% 34%, rgba(255,230,0,0.055) 0%, transparent 70%)",
          opacity: interpolate(frame, [0, 22, 75], [0.35, 1, 0.55], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
        }}
      />
      {/* a barely-there grid so the black is not a flat void */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.05) 1px, transparent 1px)",
          backgroundSize: "96px 96px",
          maskImage: "radial-gradient(ellipse 70% 55% at 50% 40%, #000 20%, transparent 100%)",
          WebkitMaskImage: "radial-gradient(ellipse 70% 55% at 50% 40%, #000 20%, transparent 100%)",
        }}
      />
      {/* A 9:16 frame is taller than a cover's content, so the spare height is shared between a
          gap above the title and a gap above the footer (two auto margins) rather than pooling in
          one dead band under the card. */}
      <div style={{ position: "absolute", inset: 0, padding: COVER_PAD, display: "flex", flexDirection: "column", transform: "scale(" + breath + ")" }}>
        <div style={{ marginTop: "auto" }} />
        <div style={{ ...rise(0), fontWeight: 900, fontSize: TITLE_FONT, lineHeight: 1.04, letterSpacing: "-0.04em", color: INK, wordBreak: TITLE_BREAK, overflowWrap: "normal" }}>
          {TITLE}
        </div>
        <div style={{ ...rise(4), marginTop: IS_DESKTOP ? 28 : 40, fontSize: SLOGAN_FONT, lineHeight: 1.3, fontWeight: 800, color: ACCENT, maxWidth: SLOGAN_MAX_W }}>
          {SLOGAN}
        </div>

        {/* The card grows with its content and the leftover height is shared as breathing room
            above and below it. Stretching the card itself (flex:1) only moved the emptiness
            inside, which looks worse than black. */}
        <div style={{ marginTop: CARD_MARGIN_TOP, marginBottom: IS_DESKTOP ? 12 : 20, position: "relative", ...rise(9) }}>
          <div
            style={{
              position: "absolute",
              inset: -26,
              border: "5px dashed " + ACCENT,
              borderRadius: 34,
              transform: "rotate(-0.6deg)",
            }}
          />
          <div
            style={{
              position: "relative",
              background: "#ffffff",
              borderRadius: 24,
              padding: CARD_PAD,
              boxShadow: "0 26px 70px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ fontSize: CARD_TITLE_FONT, fontWeight: 800, color: "#111111", letterSpacing: "0.01em", flex: "none" }}>
              {"这部片子讲" + ["零", "一", "两", "三", "四", "五"][ROWS.length] + "件事"}
            </div>
            <div style={{ marginTop: IS_DESKTOP ? 18 : 26, display: "flex", flexDirection: "column", gap: ROW_GAP }}>
              {ROWS.map((row, i) => (
                <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: ROW_GAP_X }}>
                  <span
                    style={{
                      flex: "none",
                      width: BADGE_SIZE,
                      height: BADGE_SIZE,
                      borderRadius: 14,
                      background: "#111111",
                      color: ACCENT,
                      fontSize: BADGE_FONT,
                      fontWeight: 900,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      marginTop: 2,
                    }}
                  >
                    {i + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {row.tag ? (
                      <div style={{ fontSize: TAG_FONT, fontWeight: 800, color: "#8a8a8a", letterSpacing: "0.06em", lineHeight: 1.2 }}>
                        {row.tag}
                      </div>
                    ) : null}
                    <div style={{ marginTop: row.tag ? 8 : 0, fontSize: LABEL_FONT, fontWeight: 800, color: "#111111", lineHeight: 1.26 }}>
                      {row.claim}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {/* the hand-drawn arrow: a yellow stroke and a head, drawn in over the first half second */}
          <svg
            width="150"
            height="140"
            viewBox="0 0 150 140"
            style={{ position: "absolute", right: -40, top: -132, opacity: arrow, flex: "none" }}
          >
            <path d="M22 10 C 96 18, 128 54, 118 104" stroke={ACCENT} strokeWidth="9" fill="none" strokeLinecap="round" />
            <path d="M96 84 L 118 106 L 132 78" stroke={ACCENT} strokeWidth="9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>

        {/* The docs site, as its own block. It fills the space under the card with something a
            viewer can act on, which is worth more than evenly distributing empty black. */}
        {READ_URL ? (
          <div style={{ ...rise(11), marginTop: 40, display: "flex", alignItems: "center", gap: 20 }}>
            <span style={{ flex: "none", width: 6, height: 62, borderRadius: 3, background: ACCENT }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: READ_LABEL_FONT, fontWeight: 800, color: "rgba(255,255,255,0.5)", letterSpacing: "0.1em" }}>在线阅读</div>
              <div style={{ marginTop: 6, fontFamily: "Consolas, monospace", fontSize: READ_FONT, fontWeight: 700, color: INK, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {READ_URL}
              </div>
            </div>
          </div>
        ) : null}

        <div style={{ marginTop: "auto" }} />

        <div style={{ ...rise(13), display: "flex", alignItems: "center", justifyContent: "space-between", flex: "none" }}>
          <div style={{ fontFamily: "Consolas, monospace", fontSize: FOOTER_FONT, color: "rgba(255,255,255,0.62)" }}>{DOMAIN}</div>
          <div style={{ fontSize: FOOTER_TAG_FONT, fontWeight: 800, color: "#000000", background: ACCENT, padding: "10px 20px", borderRadius: 12 }}>
            {"开源 · 免费"}
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
`
    );
    fs.writeFileSync(
      path.join(scenesDir, "Outro.tsx"),
      `// @ts-nocheck
import React from "react";
import { AbsoluteFill } from "remotion";
import { Atmosphere, TitleSlam, LookPass } from "@openvidstudio/core";

const IS_DESKTOP = ${layout.name === "desktop"};

export const Outro: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: "#1c1917" }}>
    <Atmosphere intensity={1.0} seed={9} />
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", padding: IS_DESKTOP ? "0 96px" : "0 88px", textAlign: "center" }}>
      <TitleSlam text=${JSON.stringify(coverTitle)} at={4} fontSize={IS_DESKTOP ? 72 : 80} align="center" />
      <div style={{ marginTop: IS_DESKTOP ? 32 : 44, fontFamily: "Inter, system-ui, sans-serif", fontSize: IS_DESKTOP ? 32 : 36, fontWeight: 700, color: "#fdba74" }}>在 GitHub 查看</div>
      <div style={{ marginTop: 16, fontFamily: "Inter, system-ui, sans-serif", fontSize: IS_DESKTOP ? 28 : 30, color: "#a8a29e" }}>{${JSON.stringify(sourceUrl)}}</div>
    </AbsoluteFill>
    <LookPass grain={0.03} vignette={0.18} warmth={0.05} />
  </AbsoluteFill>
);
`
    );
    log(`场景 Intro/Outro 已生成 (${introBeat.duration} / ${outroBeat.duration} 帧)`);
    return { scenes: segs.length + 2 };
  });

  // 7. stitch ---------------------------------------------------------------
  await step("stitch", async () => {
    // The registry is what Root.tsx imports from, and a stale entry breaks the bundler for
    // EVERY video, not just the deleted one: `Can't resolve './videos/<gone>/<X>Demo'` fails
    // the whole render. Deleting a video's folder by hand (or a failed run that left the
    // folder out) used to leave the entry behind, so reconcile before stitching: any entry
    // whose scene file is gone is dropped and Root.tsx is regenerated from what is left.
    const pruned = pruneMissingFromRegistry();
    if (pruned.length) log(`已清理失效的合成条目：${pruned.join(", ")}`);

    const bedFile = path.join(PROJECT_ROOT, "public", "audio", "music-bed.mp3");
    const duckedFile = path.join(PROJECT_ROOT, "public", "audio", "music-bed-ducked.mp3");
    const voiceFiles = segs.map((s) => path.join(PROJECT_ROOT, "public", "audio", "vo", `${s.id}.mp3`));
    const music = musicConfig();

    // Duck first, measure second: the level is solved against the file that actually ships,
    // so the dip factors into the loudness measurement instead of fighting it.
    let bedForEngine = bedFile;
    let musicBed;
    if (!music.enabled) {
      // The bed ships silent rather than being stripped out: that keeps the engine's explicit
      // path (so no stale auto-detected track can sneak back in) and keeps every bit of the
      // bed pipeline intact for when music is switched on again.
      if (fs.existsSync(bedFile)) musicBed = { file: path.basename(bedFile), volume: 0 };
      fs.rmSync(duckedFile, { force: true });
      log("音乐已关闭（openvidstudio.config.json → music.enabled = false）");
    } else if (fs.existsSync(bedFile)) {
      const beatsNow = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "src", "videos", slug, "beats.json"), "utf8"));
      const windows = speechWindows(segs, beatsNow, FPS);
      try {
        await buildDuckedBed(bedFile, duckedFile, windows);
        bedForEngine = duckedFile;
        log(`音乐已按语音区间闪避（${windows.length} 段，语音时 ×${BED_DUCK_FACTOR}）`);
      } catch (e) {
        log(`音乐闪避失败，改用原床（${e.message}）`);
      }
    }

    if (music.enabled) {
      const lvl = await musicBedVolumeFor(voiceFiles, bedForEngine);
      const bedName = path.basename(bedForEngine);
      musicBed = lvl ? { file: bedName, volume: Number(lvl.volume.toFixed(3)) } : undefined;
      if (lvl) {
        log(`音乐音量 ${lvl.volume.toFixed(3)}（人声 ${lvl.voice.toFixed(1)} LUFS − 床 ${lvl.bed.toFixed(1)} LUFS，目标低 ${BED_UNDER_DB} dB）`);
      } else {
        log("音乐音量未能测量（缺配音或音乐床），沿用引擎默认");
      }
    }

    const r = runStitchComposition({ projectRoot: PROJECT_ROOT, videoName: slug, requireNarration: false, ...(musicBed ? { musicBed } : {}) });
    applyLayoutToRegistry(PROJECT_ROOT, slug, layout);
    log(`合成 ${r.compositionId}: ${r.durationInFrames} 帧，layout=${layout.name} ${layout.width}x${layout.height}@${layout.fps}fps`);
    // Intro/outro are intentionally silent; only real segments must have narration.
    const segIds = new Set(segs.map((s) => s.id));
    const missing = (r.voBeatsMissing || []).filter((id) => segIds.has(id));
    if (missing.length) throw new Error(`这些段落没有配音: ${missing.join(", ")}`);
    return { compositionId: r.compositionId, durationInFrames: r.durationInFrames, musicBed };
  });

  // 8. render ---------------------------------------------------------------
  await step("render", async () => {
    // Incremental renders only the beats whose inputs changed, then concatenates
    // every segment under a stream copy. That is what makes the second render of an
    // edited video finish in seconds instead of minutes, and it is also the only
    // path with per-beat progress (the plain path jumps 0 -> 100).
    const input = draft
      ? { projectRoot: PROJECT_ROOT, videoName: slug, draft: true, outPath: `output/${slug}-draft.mp4` }
      : { projectRoot: PROJECT_ROOT, videoName: slug };
    if (perf.render.incremental) {
      const markerDir = path.join(PROJECT_ROOT, "output", "segments", ".layout");
      const markerPath = path.join(markerDir, `${slug}.json`);
      const expected = { layout: layout.name, width: layout.width, height: layout.height, fps: layout.fps };
      let previous = null;
      try {
        previous = JSON.parse(fs.readFileSync(markerPath, "utf8"));
      } catch {}
      const stale = !previous || ["layout", "width", "height", "fps"].some((key) => previous[key] !== expected[key]);
      if (stale) {
        fs.rmSync(path.join(PROJECT_ROOT, "output", "segments", slug), { recursive: true, force: true });
        log(`layout 变化，已清增量缓存 output/segments/${slug}`);
      }
      fs.mkdirSync(markerDir, { recursive: true });
      fs.writeFileSync(markerPath, JSON.stringify(expected, null, 2) + "\n");
      input.incremental = true;
    }
    if (perf.render.concurrency > 0) input.concurrency = perf.render.concurrency;

    const seen = new Set();
    const r = await runRenderVideo(input, {
      onProgress: (p) => {
        if (p.currentBeat && !seen.has(p.currentBeat)) {
          seen.add(p.currentBeat);
          sub("render", seen.size, segs.length + 2, p.currentBeat);
        }
        emit("progress", {
          framesRendered: p.framesRendered,
          totalFrames: p.totalFrames,
          currentBeat: p.currentBeat,
          percent: p.totalFrames ? Math.round((p.framesRendered / p.totalFrames) * 100) : 0,
        });
      },
    });
    if (!r.success) throw new Error("渲染失败，详见日志");
    if (r.reusedBeats?.length) log(`复用上次渲染: ${r.reusedBeats.join(", ")}`);
    if (r.renderedBeats?.length) log(`本次重渲: ${r.renderedBeats.join(", ")}`);
    log(`渲染完成: ${r.outPath} (${r.elapsedSeconds?.toFixed?.(0) ?? "?"}s)`);
    return { outPath: r.outPath, draft, reused: r.reusedBeats?.length || 0, rendered: r.renderedBeats?.length || 0 };
  });

  // 9. finalize (final renders only) ----------------------------------------
  let finalize = null;
  if (!draft) {
    finalize = await step("finalize", async () => {
      // finalize_video always picks the busiest frame for the poster, which on a screen
      // recording is a wall of text. The intro scene IS the cover, so after finalize
      // re-export the poster from it, overwriting the auto pick.
      const r = await runFinalizeVideo({ projectRoot: PROJECT_ROOT, videoName: slug });
      const lufs = r.loudness?.after?.integratedLufs;
      if (lufs !== undefined) log(`响度 ${lufs.toFixed(1)} LUFS (目标 -14)`);
      try {
        const finalPath = r.finalPath || path.join(PROJECT_ROOT, "output", `${slug}-final.mp4`);
        const poster = await runExportRendition({
          projectRoot: PROJECT_ROOT,
          videoName: slug,
          format: "poster",
          inPath: finalPath,
          posterBeatId: "intro",
          bake: false,
        });
        log(`封面海报取自片头：${poster.files?.[0] || "已重出"}`);
      } catch (e) {
        log(`片头海报重出失败，沿用引擎自动选择（${e.message}）`);
      }
      // The renderer tags its output bt470bg/full-range (SD/PAL matrix) regardless of the
      // content, which shifts colour slightly on every player and marks an HD master with a
      // legacy colour space. The engine exposes no colour flag, so the tags are written here:
      // a single re-encode with the correct BT.709 matrix. Silent when the tags are already right.
      try {
        const finalPath = r.finalPath || path.join(PROJECT_ROOT, "output", `${slug}-final.mp4`);
        await retagBt709(finalPath);
      } catch (e) {
        log(`色彩标记修正失败，沿用原片（${e.message}）`);
      }
      return { finalPath: r.finalPath };
    });
  }

  return { slug, draft, finalize };
}
