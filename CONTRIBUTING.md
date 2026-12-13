# 贡献指南

感谢你愿意贡献！请先阅读以下约定。

## 开发环境

```bash
npm install
npm run build:web        # 构建创作台
npm run studio           # 后端 + UI，http://127.0.0.1:5188
npm run dev:web          # UI 热更新（另开终端，Vite 在 5189）
```

可选：`python -m pip install -r agents/requirements.txt` 与 `python -m playwright install chromium` 用于 AI 录制。

## 提交前自检

- `node --check studio/pipeline.mjs` 与 `node --check studio/server.mjs` 通过。
- `npx tsc --noEmit` 不新增错误（生成的 `src/videos/**/scenes/*.tsx` 带 `// @ts-nocheck`，不应手改）。
- Python：`python -m py_compile agents/screenreel_agent/*.py` 通过。
- 不要提交任何密钥、`studio/config.json`、本机路径或渲染产物（见 `.gitignore`）。

## 提交与 PR

- 分支：`feat/…`、`fix/…`、`docs/…`。
- 一个 PR 只做一件事，说明「改了什么、为什么、怎么验证」。
- 涉及镜头/布局的改动，请在 PR 里附上渲染截图或 `ffprobe` 结果。

## 代码风格

- 管线与服务器为纯 JS（`.mjs`），保持零额外运行时依赖。
- 生成的 TSX 由 `studio/pipeline.mjs` 的模板产出，请改模板而不是手改产物。
- 遵循现有命名与注释密度，避免无关重构。
