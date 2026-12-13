<div align="center">

# ScreenReel

**Give it a URL and one line — AI records, narrates, adds camera moves, and ships a finished video.**

Local-first · desktop 16:9 / vertical 9:16 · rendered with [Remotion](https://github.com/remotion-dev/remotion)

[中文](./README.md) · [English](./README.en.md)

<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
<img alt="Node ≥ 20" src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen">
<img alt="Python ≥ 3.10" src="https://img.shields.io/badge/python-%E2%89%A53.10-blue">
<a href="https://github.com/lifekk5666/screenreel/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/lifekk5666/screenreel?style=social"></a>

<img src="./docs/assets/demo.gif" alt="ScreenReel: AI films a web page → auto voice-over → camera effects → export" width="840">

<sub>☝️ This 44-second explainer was produced by ScreenReel itself — <a href="https://github.com/lifekk5666/screenreel/releases/latest">watch the full cut</a></sub>

</div>

---

**ScreenReel** is a local "screen recording → finished video" workbench. Give it screen recordings (shot by hand, or let the built-in AI film a URL) plus one line of narration per segment, and it handles voice-over, captions, beat sync, loudness and a full set of camera moves (targeted zoom, spotlight dimming, vector cursor, title cards, transitions) — then renders a publish-ready video with Remotion.

Built on [openvidstudio](https://github.com/AnayDhawan/openvidstudio) (Apache-2.0) and [Remotion](https://github.com/remotion-dev/remotion), **entirely on your own machine** — keys, media and finished files never leave it.

## ✨ Features

- **Full-auto AI recording (optional)**: give a URL and a one-line goal; a Playwright agent explores the page, plans chapters and films each one at a desktop viewport (`1280×720 CSS @1.5x → 1920×1080`), then renders automatically.
- **One line per segment**: automatic edge-tts voice-over, with captions and SFX pinned to real actions via measured word timings (`syncTo`).
- **Pro camera & effects**: click-targeted zoom, spotlight dimming of non-focus areas, vector cursor + click ripples, chapter progress bar + counter, lower-third title card, entrance transitions with light motion blur, chapter strip and floating captions.
- **Nine-step pipeline**: validate → copy clips → beat draft → edge-tts voice-over → fit beats to measured audio → generate scenes → stitch → render (Remotion) → finalize (-14 LUFS loudnorm, poster, share copy, DESCRIPTION).
- **Two formats**: desktop 16:9 (1920×1080) by default; vertical 9:16 (1080×1920) kept as an option.

> Manual recording works fully on its own — AI recording is just a bonus accelerator. See the FAQ below.

## 🎥 See it in action

<a href="https://github.com/lifekk5666/screenreel/releases/latest"><img src="./docs/assets/demo-poster.jpg" alt="Play the full demo video" width="640"></a>

The 44-second "Learn Octop" explainer above — recording, narration, voice-over and camera effects — was generated entirely by ScreenReel.

👉 **[Download / watch the full cut](https://github.com/lifekk5666/screenreel/releases/latest)**

### Vertical 9:16 works too

<div align="center">
  <img src="./docs/assets/demo-vertical.gif" alt="ScreenReel vertical 9:16 output" width="300">
</div>

The same pipeline also renders vertical **1080×1920** (fits the Douyin / Reels / Shorts playback safe area). 👉 **[Watch the vertical cut](https://github.com/lifekk5666/screenreel/releases/latest/download/screenreel-demo-learn-octop-vertical.mp4)**

> Want a specific video in vertical? Set `"layout": "vertical"` in that video's `beats.json` (or `script.json`), or switch `layout.default` in `openvidstudio.config.json` to `vertical`, then re-generate.

## 🔧 How it works

```mermaid
flowchart LR
  A[Screen recording / AI recording] --> B[One line per segment]
  B --> C[edge-tts voice-over]
  C --> D[Align beats to measured words]
  D --> E[Generate scenes + camera effects]
  E --> F[Render with Remotion]
  F --> G[-14 LUFS loudnorm · poster · final cut]
```

## ⚡ Requirements

| Tool | Notes |
|---|---|
| Node.js ≥ 20 | |
| FFmpeg + ffprobe | On `PATH`, or drop into `tools/bin/` (see [`tools/README.md`](./tools/README.md)); Windows: `winget install Gyan.FFmpeg` |
| Python ≥ 3.10 + `edge-tts` | `pip install edge-tts` — free Microsoft neural TTS for voice-over |
| Chrome | Used by Remotion; located automatically when the workbench starts |
| AI recording deps (optional) | `pip install -r agents/requirements.txt` (LangGraph / LangChain / DeepAgents / Playwright) |

## 🚀 Quick start

```bash
git clone https://github.com/lifekk5666/screenreel.git && cd screenreel
npm install
npm run build:web      # build the Vue workbench (once; rebuild after UI changes)
npm run studio         # open http://127.0.0.1:5188
```

In the browser: on the **Studio** page, fill in a title / target URL / one-line goal and click **AI 录制**, or drag in mp4 clips to edit segments → **Draft preview** → **Generate video**.

For **AI recording**, additionally:

```bash
python -m pip install -r agents/requirements.txt
python -m playwright install chromium
npm run agent:init     # agent-screenplay's own Chromium
```

See [`agents/README.md`](./agents/README.md) for more on the recording agent.

### Model config

In **Model settings**, fill in any **OpenAI-compatible** endpoint and model; it is saved to `studio/config.json` (gitignored) and reused by AI copywriting and the AI recorder. Examples:

- Volcengine Ark: `https://ark.cn-beijing.volces.com/api/coding/v3` + `glm-5.3-flash`
- DashScope: `https://dashscope.aliyuncs.com/compatible-mode/v1` + `qwen3-vl-plus`
- DeepSeek / OpenAI and any other compatible endpoint work the same way

## 📁 Project layout

```
studio/server.mjs        zero-dependency node:http server (API + SSE + static UI)
studio/web/              Vue 3 + Vite workbench
studio/pipeline.mjs      nine-step pipeline and scene templates
agents/                  Python AI recording agent (LangGraph + DeepAgents)
src/                     Remotion entry, brand, generated compositions (src/videos/<slug>)
public/                  committed SFX / music; per-run clips / voice-over (ignored)
tools/                   optional local FFmpeg / ffprobe
output/                  render and finalize artifacts
```

## ❓ FAQ

- **Do I need a GPU?** No. Rendering runs on Remotion (Chromium) + FFmpeg, CPU only.
- **Can it run fully offline?** The core pipeline can; `edge-tts` voice-over needs the network (free Microsoft neural TTS). For a fully offline setup, swap in your own voice-over files.
- **Which models are supported?** Any OpenAI-compatible endpoint (Volcengine Ark, DashScope, DeepSeek, OpenAI, …) via Model settings.
- **Is AI recording reliable?** It's an optional accelerator: it needs a publicly reachable page and can't get past human bot checks. Failed chapters are left as empty segments you can fill by hand — the rest still renders.
- **Windows / macOS / Linux?** All three; just put FFmpeg / ffprobe on `PATH` or in `tools/bin/`.
- **Can I use the output commercially?** This project is MIT, but Remotion is source-available (free for individuals and companies up to 3 employees) — check the Remotion license before commercial use.

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=lifekk5666/screenreel&type=Date)](https://star-history.com/#lifekk5666/screenreel&Date)

## 🤝 Contributing

Issues and PRs are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) first. For security issues, see [SECURITY.md](./SECURITY.md).

## 🔒 Privacy & security

- No secrets are committed (`studio/config.json`, `.env` are gitignored).
- Local paths and render outputs are gitignored: `output/`, `public/video/*`, `public/audio/vo/`, `src/videos/*` (except the registry), `studio/videos/`, `studio/agents-work/`, `tools/bin/`.
- Only record sites you are **authorized** to record; hide notifications and mask sensitive info before filming.

## 📄 License & credits

This project is [MIT](./LICENSE). Dependencies keep their own licenses: Remotion is source-available (free for individuals and companies up to 3 employees, larger orgs need a commercial license); openvidstudio / @openvidstudio/core are Apache-2.0.

Voice-over by [edge-tts](https://github.com/rany2/edge-tts) (Microsoft neural TTS); fonts Manrope / JetBrains Mono ([@fontsource](https://fontsource.org/)).
