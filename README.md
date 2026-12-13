<div align="center">

# ScreenReel

**给一个网址 + 一句话，AI 自动探索、录制、配音、加镜头，直接出一支成片。**

本地优先 · 桌面 16:9 / 竖屏 9:16 · [Remotion](https://github.com/remotion-dev/remotion) 渲染

[中文](./README.md) · [English](./README.en.md)

<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
<img alt="Node ≥ 20" src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen">
<img alt="Python ≥ 3.10" src="https://img.shields.io/badge/python-%E2%89%A53.10-blue">
<a href="https://github.com/lifekk5666/screenreel/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/lifekk5666/screenreel?style=social"></a>

<img src="./docs/assets/demo.gif" alt="ScreenReel：AI 录制网页 → 自动配音 → 镜头特效 → 导出成片" width="840">

<sub>☝️ 这支 44 秒的课程讲解成片，就是 ScreenReel 自己做的 —— <a href="https://github.com/lifekk5666/screenreel/releases/latest">看完整版</a></sub>

</div>

---

**ScreenReel** 是一个本地运行的「录屏 → 成片」工作台。给它屏幕录制（手动，或让内置 AI 自动录一个网址）+ 每段一句话旁白，它就包办配音、字幕、节拍对齐、响度归一和一整套镜头特效（定点缩放、聚光压暗、矢量光标、标题卡、转场），最后用 Remotion 渲染成可直接发布的视频。

基于 [openvidstudio](https://github.com/AnayDhawan/openvidstudio)（Apache-2.0）与 [Remotion](https://github.com/remotion-dev/remotion) 构建，**全部在你自己的机器上跑**——密钥、素材、成片都不出本机。

## ✨ 它能做什么

- **AI 全自动录制（可选）**：给一个网址和一句话目标，内置 agent 用 Playwright 探索页面、规划章节、逐章录屏（桌面视口 `1280×720 CSS @1.5x → 1920×1080`），导入后自动成片。
- **一句话驱动成片**：每段写一句话，自动 edge-tts 配音，并按真实词时间把字幕和音效钉到动作上（`syncTo`）。
- **专业镜头特效**：点击定点缩放、非焦点聚光压暗、矢量光标 + 点击波纹、章节进度条与计数、下三分之一标题卡、进场转场与轻量运动模糊、章节条与浮层字幕。
- **九步管线**：校验 → 拷贝片段 → 节拍草稿 → edge-tts 配音 → 按实测音频对齐 → 生成场景 → 拼接合成 → Remotion 渲染 → 收尾（-14 LUFS 响度归一、海报、分享文案、DESCRIPTION）。
- **双画幅**：默认桌面 16:9（1920×1080），保留竖屏 9:16（1080×1920）。

> 手动录屏完全可用——AI 录制只是锦上添花的加速项，详见下方 FAQ。

## 🎥 看完整效果

<a href="https://github.com/lifekk5666/screenreel/releases/latest"><img src="./docs/assets/demo-poster.jpg" alt="点击播放完整演示视频" width="640"></a>

上面这支 44 秒的《Learn Octop》课程讲解片，从录屏、旁白、配音到镜头特效，全部由 ScreenReel 生成。

👉 **[下载 / 观看完整成片](https://github.com/lifekk5666/screenreel/releases/latest)**

### 竖屏 9:16 同样支持

<div align="center">
  <img src="./docs/assets/demo-vertical.gif" alt="ScreenReel 竖屏 9:16 成片" width="300">
</div>

同一套管线也能出竖屏 **1080×1920**（适配抖音 / Reels / Shorts 的播放安全区）。👉 **[观看竖屏成片](https://github.com/lifekk5666/screenreel/releases/latest/download/screenreel-demo-learn-octop-vertical.mp4)**

> 想把某个视频切成竖屏？在该视频的 `beats.json`（或 `script.json`）里设 `"layout": "vertical"`，或把 `openvidstudio.config.json` 的 `layout.default` 改为 `vertical` 后重新「生成成片」。

## 🔧 工作原理

```mermaid
flowchart LR
  A[录屏 / AI 自动录制] --> B[每段一句话旁白]
  B --> C[edge-tts 配音]
  C --> D[按实测词时间对齐节拍]
  D --> E[生成场景 + 镜头特效]
  E --> F[Remotion 渲染]
  F --> G[-14 LUFS 响度归一 · 海报 · 成片]
```

## ⚡ 环境要求

| 工具 | 说明 |
|---|---|
| Node.js ≥ 20 | |
| FFmpeg + ffprobe | 在 PATH 上，或放到 `tools/bin/`（见 [`tools/README.md`](./tools/README.md)）；Windows：`winget install Gyan.FFmpeg` |
| Python ≥ 3.10 + `edge-tts` | `pip install edge-tts`，免费微软神经 TTS，用于配音 |
| Chrome | Remotion 渲染用；启动工作台时会自动定位 |
| AI 录制依赖（可选） | `pip install -r agents/requirements.txt`（LangGraph / LangChain / DeepAgents / Playwright） |

## 🚀 快速开始

```bash
git clone https://github.com/lifekk5666/screenreel.git && cd screenreel
npm install
npm run build:web      # 构建 Vue 创作台（一次；改 UI 后重跑）
npm run studio         # 打开 http://127.0.0.1:5188
```

在浏览器里：**创作台** 填标题 / 目标网址 / 一句话目标并「AI 录制」，或手动拖入 mp4 编辑分段 → **草稿预览** → **生成成片**。

首次使用 **AI 录制**还需：

```bash
python -m pip install -r agents/requirements.txt
python -m playwright install chromium
npm run agent:init     # agent-screenplay 自带的 Chromium
```

更多关于 AI 录制 agent 的用法见 [`agents/README.md`](./agents/README.md)。

### 模型设置

「模型设置」里填任意 **OpenAI 兼容**端点与模型，保存在 `studio/config.json`（已 gitignore）；AI 补文案与 AI 录制的规划复用它。示例：

- 火山方舟：`https://ark.cn-beijing.volces.com/api/coding/v3` + `glm-5.3-flash`
- DashScope：`https://dashscope.aliyuncs.com/compatible-mode/v1` + `qwen3-vl-plus`
- DeepSeek / OpenAI 等任意兼容端点同理

## 📁 目录结构

```
studio/server.mjs        零依赖 node:http 服务（API + SSE + 静态 UI）
studio/web/              Vue 3 + Vite 创作台
studio/pipeline.mjs      九步管线与场景模板
agents/                  Python AI 录制 agent（LangGraph + DeepAgents）
src/                     Remotion 入口、品牌、生成的合成（src/videos/<slug>）
public/                  SFX / 音乐（已提交）与每次运行的片段/配音（忽略）
tools/                   可选的本机 FFmpeg / ffprobe
output/                  渲染与收尾产物
```

## ❓ 常见问题

- **需要 GPU 吗？** 不需要。渲染走 Remotion（Chromium）+ FFmpeg，纯 CPU 即可。
- **能完全离线吗？** 核心管线可离线；`edge-tts` 配音需要联网（微软免费神经 TTS）。若需完全离线，可自行替换配音产物。
- **支持哪些模型？** 任意 OpenAI 兼容端点（火山方舟、DashScope、DeepSeek、OpenAI 等），在「模型设置」里填即可。
- **AI 录制靠谱吗？** 它是可选的加速项：需要目标网页可公开访问、不卡人工验证码。失败的章节会留成空段，可手动补录，不影响其它部分。
- **Windows / macOS / Linux 都能用吗？** 都可以；只要把 FFmpeg / ffprobe 放进 PATH 或 `tools/bin/`。
- **成片能商用吗？** 本项目 MIT；但 Remotion 为 source-available（个人与 ≤3 人公司免费），商用前请确认 Remotion 许可。

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=lifekk5666/screenreel&type=Date)](https://star-history.com/#lifekk5666/screenreel&Date)

## 🤝 贡献

欢迎 Issue 和 PR！动手前请先读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。安全相关问题请走 [SECURITY.md](./SECURITY.md)。

## 🔒 隐私与安全

- 不提交任何密钥：`studio/config.json`、`.env` 等已在 `.gitignore`。
- 不提交本机路径与渲染产物：`output/`、`public/video/*`、`public/audio/vo/`、`src/videos/*`（除注册表）、`studio/videos/`、`studio/agents-work/`、`tools/bin/`。
- AI 录制只对**你有权录制**的站点使用；录前请隐藏通知、遮挡敏感信息。

## 📄 许可与致谢

本项目 [MIT](./LICENSE)。依赖各自许可：Remotion 为 source-available（个人与 ≤3 人的公司免费，更大组织需商业许可）；openvidstudio / @openvidstudio/core 为 Apache-2.0。

配音 [edge-tts](https://github.com/rany2/edge-tts)（微软神经 TTS）；字体 Manrope / JetBrains Mono（[@fontsource](https://fontsource.org/)）。
