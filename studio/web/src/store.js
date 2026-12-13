import { reactive, computed } from "vue";
import { api } from "./api.js";

// Tiny app-wide store: the video library list plus toast/modal UI state.
// Deliberately not Pinia — this workbench has one client and a handful of screens.
export const store = reactive({
  videos: [],
  loaded: false,
  loading: false,
  error: null,
  currentSlug: null,
});

let inflight = null;

export async function refreshVideos({ force = false } = {}) {
  if (inflight) return inflight;
  if (store.loaded && !force) return store.videos;
  store.loading = true;
  store.error = null;
  inflight = api
    .listVideos()
    .then((r) => {
      store.videos = r.videos;
      store.loaded = true;
      return store.videos;
    })
    .catch((e) => {
      store.error = e.message;
      throw e;
    })
    .finally(() => {
      store.loading = false;
      inflight = null;
    });
  return inflight;
}

export function upsertLocal(summary) {
  const i = store.videos.findIndex((v) => v.slug === summary.slug);
  if (i >= 0) store.videos.splice(i, 1, summary);
  else store.videos.unshift(summary);
}

export function removeLocal(slug) {
  const i = store.videos.findIndex((v) => v.slug === slug);
  if (i >= 0) store.videos.splice(i, 1);
}

export const currentVideo = computed(() => store.videos.find((v) => v.slug === store.currentSlug) || null);

// ---------------------------------------------------------------- toasts ---
export const toasts = reactive([]);
let toastId = 0;

export function toast(message, isErr = false, ttl = 3400) {
  const id = ++toastId;
  toasts.push({ id, message, isErr });
  setTimeout(() => {
    const i = toasts.findIndex((t) => t.id === id);
    if (i >= 0) toasts.splice(i, 1);
  }, ttl);
  return id;
}

// -------------------------------------------------------- confirm dialog ---
export const confirmState = reactive({
  open: false,
  title: "确认操作",
  message: "",
  okText: "确定",
  danger: true,
  _resolve: null,
});

export function askConfirm(message, { title = "确认操作", okText = "确定", danger = true } = {}) {
  return new Promise((resolve) => {
    confirmState.open = true;
    confirmState.title = title;
    confirmState.message = message;
    confirmState.okText = okText;
    confirmState.danger = danger;
    confirmState._resolve = resolve;
  });
}

export function resolveConfirm(value) {
  confirmState.open = false;
  const r = confirmState._resolve;
  confirmState._resolve = null;
  if (r) r(value);
}
