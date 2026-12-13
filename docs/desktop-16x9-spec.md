# Desktop 16:9 Layout Spec (ScreenReel)

本文件是「把成片从竖屏 1080×1920 改为桌面 16:9 横屏」的单一事实源。实现、评审、验收都以它为准。
改动横屏/布局之前先读这里；每一轮只在本文「范围」允许的范围内改。

## 目标

把成片从「竖屏 1080×1920 手机录屏风」改为「桌面 16:9 横屏全屏」：桌面宽度的网页录制 + 16:9 全屏成片。

## 关键参数

- 成片：**1920×1080，30fps**。
- 录制视口（CSS）：**1280×720，deviceScaleFactor=1.5** → 设备像素 1920×1080，1:1 铺满。
- layout profile：`desktop`（默认）| `vertical`（保留）。
  - `desktop`：FRAME 1920×1080，无手机安全区。
  - `vertical`：保持现状 1080×1920 与手机安全区不变。
- layout 粒度：**按单个视频设置**（registry/beats 层）；项目级 `openvidstudio.config.json` 只提供默认值（desktop）。

## desktop 布局

- 画面：**全屏铺满**（cover，1:1，不缩放不裁切；1920×1080 桌面素材直接铺满）。
- 顶部：半透明**章节条**浮层。
- 底部：居中圆角**浮层字幕**，左右留约 64px；**去掉手机 UI 安全区**（原底部 22%、侧边 18%）。
- 字幕：按 1920 宽自适应字号/最大宽度/最大行数，完整不裁切。

## 第一轮范围（仅渲染侧）

允许改：

- `openvidstudio.config.json`：加入 layout/profile（默认 desktop）。
- `studio/pipeline.mjs`：帧尺寸按 profile、去掉桌面安全区、ClipBeat 全屏铺满、字幕与章节条按 1920 适配、stitch 尺寸。
- 生成物 `src/videos/.registry.json` / `src/Root.tsx` 的尺寸由配置驱动（不手改生成文件）。

禁止：

- 不改 `agents/screenreel_agent/graph.py`（录制器，留到第二轮）。
- 不在 LoopForge 沙箱里安装依赖或渲染（沙箱只改代码 + `node --check`）。

## 验收（第一轮，本机 `screenreel` conda 环境）

1. `conda activate screenreel` → `npm run studio` 渲染 `rea` → 输出 1920×1080/30fps，时长≈旧版，响度 -14 LUFS，生成 poster。
2. `rea` 视觉：全屏无黑边；顶部章节条存在；底部字幕完整不裁切。
3. `learn-octop` 竖屏回归：仍能渲染 1080×1920，无报错。
4. 代码：改动文件 `node --check` 通过；`tsc --noEmit` 不新增错误。
5. 范围：未改 `graph.py`。

## 后续轮次（不在第一轮）

- Round 2 观感：`graph.py` 改为桌面视口 1280×720@1.5，重录 `learn-octop`（或一小段）；在人工反馈下迭代字幕字号/对比度/行数、章节条信息、光标/缩放强调、节奏转场。
- Round 3 工程：把残留的 1080/1920 硬编码收进 profile；渲染耗时不超过基线（先量 `rea` 基线）；`tsc` 干净；可维护性清理。

## 沙箱 Git 约定（所有轮次）

- 只在**当前已检出的工作分支**上修改并 commit；不要新建分支、不要 `git fetch`/`clone`、不要 `git push`。
- 平台负责推送工作分支。GitHub 凭据由平台注入，沙箱内的手动推送通常会失败，属预期，不视为缺陷。
- 安装依赖、`tsc`、真实渲染都在本机 `screenreel` 环境做；沙箱只做代码修改 + `node --check`。

## 第二轮范围（观感 + 录制器）

- `agents/screenreel_agent/graph.py`：录制视口改为桌面 **1280×720 CSS、deviceScaleFactor 1.5**（输出 1920×1080），不再从 `videoConfig` 反推出竖屏视口。
- 修复增量渲染缓存：把逐视频 layout 纳入失效条件，或 layout 变化时清 `output/segments/<slug>` 缓存。
- 字幕：实现最大行数约束（或按短语拆卡），保证不裁切、不压章节条。
- desktop 画面：对非 16:9 素材用 contain 兜底或明确裁切策略，避免硬 cover 裁内容。
- 更新过时注释（“portrait 是常态”）；profile `fps` 贯通到 beats/composition，或校验拒绝非 30fps。
