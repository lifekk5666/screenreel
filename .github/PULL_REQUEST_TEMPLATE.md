## 改了什么

简要说明本次改动及其目的。

## 为什么

背景 / 关联 issue（`#123`）。

## 怎么验证

- [ ] `node --check studio/pipeline.mjs` 与 `node --check studio/server.mjs` 通过
- [ ] `npx tsc --noEmit` 不新增错误
- [ ] `python -m py_compile agents/screenreel_agent/*.py` 通过
- [ ] 若涉及镜头/布局：附渲染截图或 `ffprobe` 结果

## 截图（可选）

## 检查清单

- [ ] 未提交任何密钥、`studio/config.json`、本机路径或渲染产物
- [ ] 改动限定在本次目的范围内
