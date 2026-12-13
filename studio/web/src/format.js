// Formatting helpers shared across views.
export const pad2 = (n) => String(n).padStart(2, "0");

export function fmtDuration(info) {
  if (!info) return "";
  const fps = info.fps || 30;
  return `${(info.frames / fps).toFixed(1)}s`;
}

// Chinese speech runs ≈ 4.08 chars/sec (measured for zh-CN-XiaoxiaoNeural).
export const CHARS_PER_SEC = 4.08;

export function estimateSeconds(vo) {
  return (vo || "").length / CHARS_PER_SEC;
}

export function fmtSeconds(sec) {
  if (!sec && sec !== 0) return "—";
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${pad2(s)}s`;
}

export function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtRelative(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}
