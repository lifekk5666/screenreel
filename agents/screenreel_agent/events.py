"""One JSON object per stdout line, consumed by studio/server.mjs as SSE."""
import json
import sys

# Windows consoles and pipes default to the locale codec (GBK on zh-CN). Our JSON
# carries non-GBK glyphs (arrows, emoji inside page selectors), so a single stray
# character would raise UnicodeEncodeError and abort the run. Force UTF-8, and fall
# back to ASCII escapes if the stream cannot be reconfigured.
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def emit(type_, message=None, **data):
    obj = {"type": type_}
    if message is not None:
        obj["message"] = message
    obj.update(data)
    # Always ASCII-escape. The JSON stays valid (server decodes \uXXXX) and the write can
    # never raise UnicodeEncodeError on a GBK console/pipe, whatever the page text holds.
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()
