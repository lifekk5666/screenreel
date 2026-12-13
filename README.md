# ScreenReel

[English](./README.en.md) · 中文

把**屏幕录制 + 旁白文案**变成成片的本地工作台：录（或让 AI 自动录）→ 写每段一句话 → 自动配音、字幕、节拍对齐、响度归一、渲染成片。默认输出桌面 **16:9（1920×1080）**，也保留竖屏 9:16。

基于 [openvidstudio](https://github.com/AnayDhawan/openvidstudio)（Apache-2.0）与 [Remotion](https://github.com/remotion-dev/remotion)。

## 它能做什么

- **Web 创作台**（`http://127.0.0.1:5188`）：新建视频、按段贴 mp4、拖拽排序、AI 补文案。
- **AI 录制**（可选）：给一个网址和一句话目标，内置 agent 用 Playwright 探索页面、规划章节、逐章录屏；录制端按桌面视口 `1280×720 CSS @1.5x → 1920×1080` 采集，导入后自动成片。
- **九步管线**：校验 → 拷贝片段 → 节拍草稿 → edge-tts 配音 → 按实测音频对齐节拍 → 生成场景 → 拼接合成 → Remotion 渲染 → 收尾（-14 LUFS 响度归一、poster、分享文案、DESCRIPTION）。
- **镜头与特效**：点击**定点缩放**、非焦点**聚光压暗**、**矢量光标 + 点击波纹**、章节进度条与计数、下三分之一标题卡、进场转场与轻量运动模糊、章节条与浮层字幕。
- **时间轴对齐**：用录制产物的 `actionAt` 与旁白词时间把字幕/音效钉到真实动作上（`syncTo`）。

## 环境要求

| 工具 | 说明 |
|---|---|
| Node.js ≥ 20 | |
| FFmpeg + ffprobe | 在 PATH 上，或放到 `tools/bin/`（见 `tools/README.md`）；Windows：`winget install Gyan.FFmpeg` |
| Python ≥ 3.10 + `edge-tts` | `pip install edge-tts`，免费微软神经 TTS，用于配音 |
| Chrome | Remotion 渲染用；启动工作台时会自动定位 |
| AI 录制依赖（可选） | `pip install -r agents/requirements.txt`（LangGraph/LangChain/DeepAgents/Playwright） |

## 快速开始

```bash
git clone <this repo> && cd screenreel
npm install
npm run build:web      # 构建 Vue 创作台（一次；改 UI 后重跑）
npm run studio         # 打开 http://127.0.0.1:5188
```

在浏览器里：**创作台** 填标题/目标网址/一句话目标并「AI 录制」，或手动拖入 mp4 编辑分段 → **草稿预览** → **生成成片**。

首次使用 **AI 录制**还需：

```bash
python -m pip install -r agents/requirements.txt
python -m playwright install chromium
npm run agent:init     # agent-screenplay 自带的 Chromium
```

### 模型设置

「模型设置」里填任意 **OpenAI 兼容**端点与模型，保存在 `studio/config.json`（已 gitignore）；AI 补文案与 AI 录制的规划复用它。示例：

- 火山方舟：`https://ark.cn-beijing.volces.com/api/coding/v3` + `glm-5.3-flash`
- DashScope：`https://dashscope.aliyuncs.com/compatible-mode/v1` + `qwen3-vl-plus`

## 目录结构

```
studio/server.mjs        零依赖 node:http 服务（API + SSE + 静态 UI）
studio/web/              Vue 3 + Vite 创作台
studio/pipeline.mjs      九步管线与场景模板
agents/                  Python AI 录制 agent（LangGraph + DeepAgents）
src/                     Remotion 入口、品牌、生成的合成（src/videos/<slug>）
public/                  SFX/音乐（已提交）与每次运行的片段/配音（忽略）
tools/                   可选的本机 FFmpeg/ffprobe
output/                  渲染与收尾产物
```

## 隐私与安全

- 不提交任何密钥：`studio/config.json`、`.env` 等已在 `.gitignore`。
- 不提交本机路径与渲染产物：`output/`、`public/video/*`、`public/audio/vo/`、`src/videos/*`（除注册表）、`studio/videos/`、`studio/agents-work/`、`tools/bin/`。
- AI 录制只对**你有权录制**的站点使用；录前请隐藏通知、遮挡敏感信息。

## 许可

本项目 MIT。依赖各自许可：Remotion 为 source-available（个人与 ≤3 人的公司免费，更大组织需商业许可）；openvidstudio / @openvidstudio/core 为 Apache-2.0。
