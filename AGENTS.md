# ScreenReel — Agent Notes

- 设计与实现规格见 `docs/desktop-16x9-spec.md`。改横屏/布局前先读它，并按其中「范围」限制改动。
- 渲染只在本机进行：先 `conda activate screenreel`，再 `npm run studio`。LoopForge 沙箱内不安装依赖、不渲染。
- 提交前先 `node --check` 改动文件；不要手改生成的 `src/Root.tsx`、`src/videos/*`（由 pipeline 生成）。
- 除非当前轮次明确要求，否则不要改 `agents/screenreel_agent/graph.py`（录制器）。
- 本仓库为私有；不要开源、不要推送到公开远端。
- LoopForge 沙箱里：只在**当前已检出的工作分支**上修改并 commit；**不要新建分支、不要 git fetch/clone、不要 git push**（平台负责推送该工作分支）。安装依赖、tsc、渲染一律在本机做。
- 评审角色只按 `docs/desktop-16x9-spec.md` 对照 diff 并跑 `node --check`；不要因沙箱无 GitHub 凭据或未渲染而判失败——这些在「人工验收」阶段由本机完成。
