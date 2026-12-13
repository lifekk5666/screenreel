# ScreenReel 录制 agent

这是 **AI 录制** 按钮背后的 Python 边车（sidecar）。给定一个目标网址和一句话目标，它会用 Playwright 探索页面、把视频规划成章节、用 [agent-screenplay](../../node_modules/agent-screenplay)（经由锁定版本的 CLI）逐章录制，再把片段导回 ScreenReel。

- **技术栈**：LangGraph + LangChain + DeepAgents。
- **模型**：复用与 ScreenReel「模型设置」相同的 OpenAI 兼容配置（`studio/config.json`）。探索是 DOM / 可访问性驱动的，纯文本模型（如 DeepSeek）即可胜任。
- **输出协议**：每行 stdout 一个 JSON 对象；`studio/server.mjs` 把它们以 SSE 转给 UI，agent 通过 `POST /api/videos/import` 把片段落地成普通分段。

## 环境要求

- **Python 3.10+**（DeepAgents / LangGraph 不支持 3.8）。
- Node 20+（ScreenReel 本身已要求）。

如果 PATH 上默认的 `python` 版本太旧，可以让 ScreenReel 指向更新的解释器：

```bash
# Windows PowerShell
$env:SCREENREEL_PYTHON = "C:\path\to\python3.12\python.exe"
# 或写进你的 shell 配置文件里永久生效
```

## 安装

```bash
# 1) Python 依赖（选 3.10+ 的解释器）
python -m pip install -r agents/requirements.txt

# 2) Playwright 的 Chromium（用于「探索」）
python -m playwright install chromium

# 3) agent-screenplay 自带的 Chromium + 指南（用于「录制」）
npm run agent:init
```

## 登录（可选）

对于需要登录的应用，先用一次会话把登录态存下来，探索和录制都能复用：

```bash
npx agent-screenplay login https://app.example.com
# 登录后关闭窗口 -> .screenplay/auth.json
```

然后在 **AI 录制** 对话框的「登录态文件」里填 `.screenplay/auth.json`。该文件不要提交进 git（已在 `.gitignore` 中忽略）。

## 运行

用 `npm run studio` 启动工作台，点击 **AI 录制**，填标题、目标网址和一句话目标。进度会实时流进现有的任务面板。完成后你会落到一个普通的 ScreenReel 视频上，分段已经带上文案和片段；录制失败的章节会显示为「未上传录屏」，可手动补齐。

## 限制

- 仅支持网页（桌面应用的录制尚未接入）。
- 需要人工通过验证码 / 风控的站点无法自动录制。
- 某个章节失败时只会留一个空段，而不会中断整个任务。
