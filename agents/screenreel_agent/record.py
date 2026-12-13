"""Invoke the pinned agent-screenplay CLI to film one chapter -> one mp4."""
import glob
import os
import re
import subprocess

# screenplay prints its per-step progress (and the failing step) to stdout; keep both
# streams so callers can see "✗ Step N (target) failed" even when stderr has noise.
_STEP_RE = re.compile(r"Step\s+(\d+)\s*\(", re.IGNORECASE)


def failed_step_index(message):
    """1-based index of the step screenplay reported as failing, or None."""
    m = _STEP_RE.search(message or "")
    return int(m.group(1)) if m else None


def screenplay_command(project_root):
    bin_dir = os.path.join(project_root, "node_modules", ".bin")
    for name in ("screenplay.cmd", "screenplay.exe", "screenplay"):
        path = os.path.join(bin_dir, name)
        if os.path.exists(path):
            # A .cmd shim must go through cmd.exe on Windows.
            if path.lower().endswith(".cmd"):
                return ["cmd", "/c", path]
            return [path]
    # Last resort: let npx resolve the pinned dependency.
    return ["npx", "agent-screenplay"]


def record_chapter(project_root, scenario_path, timeout=600):
    cmd = screenplay_command(project_root) + ["record", scenario_path]
    workdir = os.path.dirname(scenario_path)
    proc = subprocess.run(
        cmd,
        cwd=workdir,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"},
    )
    if proc.returncode != 0:
        # Prefer the line that names the failing step; fall back to the tail of both streams.
        combined = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
        step_line = next((ln for ln in reversed(combined.splitlines()) if "Step" in ln and "failed" in ln.lower()), "")
        tail = step_line or combined[-600:]
        raise RuntimeError(tail.strip() or f"screenplay 退出码 {proc.returncode}")

    stem = os.path.splitext(os.path.basename(scenario_path))[0]
    matches = glob.glob(os.path.join(workdir, "**", stem + ".mp4"), recursive=True)
    if not matches:
        matches = glob.glob(os.path.join(workdir, "*.mp4"))
    if not matches:
        raise RuntimeError("录制完成但未找到 mp4 输出")
    return max(matches, key=os.path.getmtime)


def take_for_clip(clip_path):
    """The take.json that owns a recorded clip, or None.

    screenplay writes per-take manifests next to the clips (`.screenplay/takes/<id>/take.json`)
    carrying the real start/actionAt/actionEnd of every step. Those timestamps are what let
    sound effects land on the moment a click or keystroke actually happened, instead of an
    even spread over the beat.
    """
    if not clip_path:
        return None
    workdir = os.path.dirname(clip_path)
    stem = os.path.splitext(os.path.basename(clip_path))[0]
    for cand in (
        os.path.join(workdir, ".screenplay", "takes", stem, "take.json"),
        os.path.join(workdir, "takes", stem, "take.json"),
    ):
        if os.path.exists(cand):
            return cand
    hits = glob.glob(os.path.join(workdir, "**", "take.json"), recursive=True)
    return hits[0] if len(hits) == 1 else None
