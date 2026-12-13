const base = "";

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function request(path, opts = {}) {
  let res;
  try {
    res = await fetch(base + path, opts);
  } catch (e) {
    throw new ApiError("无法连接本地服务，请确认 npm run studio 正在运行", 0, null);
  }
  const isJson = (res.headers.get("content-type") || "").includes("application/json");
  let body = null;
  if (isJson) {
    try {
      body = await res.json();
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const msg = body?.error || `${res.status} ${res.statusText}`;
    throw new ApiError(msg, res.status, body);
  }
  return body ?? {};
}

const jsonHeaders = { "Content-Type": "application/json" };

export const api = {
  listVideos: () => request("/api/videos"),
  getVideo: (slug) => request(`/api/videos/${slug}`),
  createVideo: (payload) => request("/api/videos", { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }),
  deleteVideo: (slug) => request(`/api/videos/${slug}`, { method: "DELETE" }),
  saveScript: (slug, payload) =>
    request(`/api/videos/${slug}/script`, { method: "PUT", headers: jsonHeaders, body: JSON.stringify(payload) }),
  uploadClip: (slug, segId, file) => request(`/api/videos/${slug}/clips/${segId}`, { method: "PUT", body: file }),
  generate: (slug, draft) =>
    request(`/api/videos/${slug}/generate`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ draft }) }),
  autofill: (slug) => request(`/api/videos/${slug}/autofill`, { method: "POST" }),
  startAgent: (payload) =>
    request("/api/videos/agent-run", { method: "POST", headers: jsonHeaders, body: JSON.stringify(payload) }),
  getJob: (id) => request(`/api/jobs/${id}`),
  activeJobs: () => request("/api/jobs/active"),
  listJobs: (slug) => request(`/api/videos/${slug}/jobs`),
  getResult: (slug) => request(`/api/videos/${slug}/result`),
  openFolder: (slug) => request(`/api/videos/${slug}/open-folder`, { method: "POST" }),
  getConfig: () => request("/api/config"),
  saveConfig: (payload) => request("/api/config", { method: "PUT", headers: jsonHeaders, body: JSON.stringify(payload) }),
};

export function jobEvents(jobId) {
  return new EventSource(`/api/jobs/${jobId}/events`);
}
