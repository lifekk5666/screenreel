# ScreenReel recording agent (internal)

The Python sidecar behind the **AI 录制** button. Given a target URL and a one-line
goal it explores the page (Playwright), plans the video into chapters, films each
chapter with [agent-screenplay](../../node_modules/agent-screenplay) (via the pinned
CLI), and imports the clips back into ScreenReel.

- **Stack**: LangGraph + LangChain + DeepAgents.
- **Model**: reuses the same OpenAI-compatible config as ScreenReel's 模型设置
  (`studio/config.json`). Exploration is DOM/accessibility driven, so a text-only
  model (e.g. DeepSeek) is enough.
- **Output contract**: one JSON object per stdout line; `studio/server.mjs` relays
  those to the UI as SSE and the agent calls `POST /api/videos/import` to land clips.

## Requirements

- **Python 3.10+** (DeepAgents/LangGraph do not support 3.8).
- Node 20+ (already required by ScreenReel).

If the default `python` on PATH is too old, point ScreenReel at a newer one:

```bash
# Windows PowerShell
$env:SCREENREEL_PYTHON = "C:\path\to\python3.12\python.exe"
# or permanently set it in your shell profile
```

## Install

```bash
# 1) Python deps (pick the 3.10+ interpreter)
python -m pip install -r agents/requirements.txt

# 2) Playwright's Chromium (used for *exploration*)
python -m playwright install chromium

# 3) agent-screenplay's own Chromium + guide (used for *recording*)
npm run agent:init
```

## Login (optional)

For apps behind a login, capture a session once and reuse it for both exploration
and recording:

```bash
npx agent-screenplay login https://app.example.com
# sign in, then close the window -> .screenplay/auth.json
```

Then enter `.screenplay/auth.json` in the **AI 录制** dialog's 登录态文件 field.
Keep that file out of git (it is already ignored).

## Run

Start the workbench with `npm run studio`, click **AI 录制**, and fill in the title,
target URL and one-line goal. Progress streams into the existing job panel. When it
finishes you land on a normal ScreenReel video whose segments already have copy and
clips; chapters that failed to record show up as “未上传录屏” and can be filled by hand.

## Limitations

- Web only (desktop-app recording is not wired up).
- Sites that require a human to pass a bot check cannot be filmed automatically.
- A failed chapter is left as an empty segment rather than aborting the whole run.
