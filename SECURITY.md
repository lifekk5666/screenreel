# 安全策略

## 报告漏洞

请**不要**在公开 Issue 中披露安全细节。优先使用 GitHub 的 **Private vulnerability reporting / Security Advisories** 私密报告；若不适用，请通过仓库维护者的 GitHub 主页联系并说明影响面与复现步骤。

## 敏感数据

- 本仓库不包含任何 API Key、令牌或个人路径；`studio/config.json`、`.env` 等已被 `.gitignore`。
- 本地运行会在 `studio/config.json` 保存你自己的模型端点与密钥（仅本机，未提交）。请勿在 Issue/PR 中粘贴密钥或完整配置。
- 渲染产物、录制落盘与配音文件默认忽略，不会进入版本库。

## 支持范围

仅对默认分支的最新版本提供安全修复；依赖（Remotion、openvidstudio 等）的安全问题请同时参考各自上游。
