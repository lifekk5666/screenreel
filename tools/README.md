# Tools

`tools/bin/` is where ScreenReel looks for a local FFmpeg/ffprobe pair. The binaries
are **not committed** (they add ~158 MB to the repo) — provide your own.

## Option A — system FFmpeg (simplest)

Install FFmpeg so `ffmpeg` and `ffprobe` are on your `PATH`:

- Windows: `winget install Gyan.FFmpeg`
- macOS: `brew install ffmpeg`
- Debian/Ubuntu: `sudo apt install ffmpeg`

ScreenReel uses them as-is; nothing else to do.

## Option B — local copy in tools/bin/

If you would rather not touch your global `PATH`, drop the executables here:

```
tools/bin/ffmpeg.exe
tools/bin/ffprobe.exe     # Windows
tools/bin/ffmpeg
tools/bin/ffprobe         # macOS / Linux
```

The server prepends this directory to `PATH` at startup when it finds the binaries,
so a project-local copy always wins over a system install.

Get a build from https://ffmpeg.org/download.html (Windows: the "gyan.dev" builds are
the common choice). Both `ffmpeg` and `ffprobe` must be present.
