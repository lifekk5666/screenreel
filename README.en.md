# ScreenReel

[中文](./README.md) · English

A local workbench that turns **screen recordings + narration copy** into finished videos. Default output is desktop **16:9 (1920×1080)**; vertical 9:16 is kept as an option. Record manually (or let the AI recorder film a URL), write one line per segment, and ScreenReel handles voice-over, captions, beat sync, loudness and rendering.

Built on [openvidstudio](https://github.com/AnayDhawan/openvidstudio) (Apache-2.0) and [Remotion](https://github.com/remotion-dev/remotion).

## Features

- Web workbench at `http://127.0.0.1:5188`: create a video, attach mp4 clips per segment, reorder, AI-draft copy.
- AI recording (optional): give a URL and a one-line goal; a Playwright agent explores the page, plans chapters and films each one at a desktop viewport (`1280×720 CSS @1.5x → 1920×1080`), then renders automatically.
- Nine-step pipeline: validate → copy clips → beat draft → edge-tts voice-over → fit beats to measured audio → generate scenes → stitch → render (Remotion) → finalize (-14 LUFS loudnorm, poster, share copy, DESCRIPTION).
- Camera & effects: click-targeted zoom, spotlight dimming, vector cursor + click ripples, chapter progress bar + counter, lower-third title card, entrance transitions with light motion blur, chapter strip and floating captions.
- Timeline alignment: pins captions/SFX to real actions using the recording's `actionAt` and narration word timings (`syncTo`).

## Requirements

Node ≥ 20 · FFmpeg + ffprobe on PATH (or `tools/bin/`) · Python ≥ 3.10 with `edge-tts` · Chrome (for Remotion). AI recording additionally needs `agents/requirements.txt` (LangGraph/LangChain/DeepAgents/Playwright) and `npm run agent:init`.

## Quick start

```bash
git clone <this repo> && cd screenreel
npm install
npm run build:web
npm run studio
```

## Model config

Any OpenAI-compatible endpoint/model works; it is saved to `studio/config.json` (gitignored) and reused by AI copywriting and the AI recorder.

## Privacy & security

No secrets are committed (`studio/config.json`, `.env` are ignored). Local paths, render outputs and generated scenes are gitignored. Only record sites you are authorized to record.

## License

MIT for this project. Remotion is source-available (free for individuals and companies up to 3 employees); openvidstudio / @openvidstudio/core are Apache-2.0.
