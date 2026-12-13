"""Entry point: python -m screenreel_agent --input <input.json>

Reads the run config, drives the LangGraph pipeline, and prints one JSON event
per line on stdout. All diagnostics go to stderr so stdout stays parseable.
"""
import argparse
import json
import logging
import os
import subprocess
import sys
import traceback

try:  # Windows pipes default to GBK; force UTF-8 so diagnostics never crash on glyphs.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

os.environ["PYTHONIOENCODING"] = "utf-8"
os.environ["PYTHONUTF8"] = "1"

# Any child Python (e.g. the DeepAgents shell/sandbox helper, which runs `python -`) must
# speak UTF-8 too. Libraries sometimes spawn with their own env, so wrap Popen and force it.
_OrigPopen = subprocess.Popen


class _Utf8Popen(_OrigPopen):
    def __init__(self, *args, **kwargs):
        env = kwargs.get("env")
        base = dict(env) if env is not None else dict(os.environ)
        base["PYTHONIOENCODING"] = "utf-8"
        base["PYTHONUTF8"] = "1"
        kwargs["env"] = base
        super().__init__(*args, **kwargs)


subprocess.Popen = _Utf8Popen

from .events import emit


def main():
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    parser = argparse.ArgumentParser(prog="screenreel_agent")
    parser.add_argument("--input", required=True, help="path to the run input JSON")
    args = parser.parse_args()

    with open(args.input, encoding="utf-8") as f:
        data = json.load(f)

    try:
        from .graph import run

        run(data)
    except Exception as exc:  # noqa: BLE001 - surface every failure to the UI
        emit("error", message=str(exc))
        traceback.print_exc(file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
