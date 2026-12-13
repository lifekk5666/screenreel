# Tools

`tools/bin/` 是 ScreenReel 查找本机 FFmpeg / ffprobe 目录的位置。二进制**不随仓库提交**（会给仓库增加约 158 MB），请自行提供。

## 方案 A — 系统级 FFmpeg（最简单）

装好 FFmpeg，让 `ffmpeg` 和 `ffprobe` 都在 `PATH` 上：

- Windows：`winget install Gyan.FFmpeg`
- macOS：`brew install ffmpeg`
- Debian/Ubuntu：`sudo apt install ffmpeg`

ScreenReel 会直接使用它们，无需其它操作。

## 方案 B — 放进 tools/bin/ 的本机副本

如果你不想动全局 `PATH`，把可执行文件放到这里：

```
tools/bin/ffmpeg.exe
tools/bin/ffprobe.exe     # Windows
tools/bin/ffmpeg
tools/bin/ffprobe         # macOS / Linux
```

服务器启动时若发现这些二进制，会把该目录前置到 `PATH`，因此项目内的副本总是优先于系统安装。

可从 https://ffmpeg.org/download.html 获取（Windows 上常用 "gyan.dev" 构建）。`ffmpeg` 与 `ffprobe` 两个都必须存在。
