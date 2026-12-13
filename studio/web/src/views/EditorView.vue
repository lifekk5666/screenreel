<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from "vue";
import { useRouter } from "vue-router";
import { api, jobEvents } from "../api.js";
import { store, refreshVideos, toast, askConfirm } from "../store.js";
import { pad2 } from "../format.js";
import AppIcon from "../components/AppIcon.vue";
import SegmentCard from "../components/SegmentCard.vue";
import StoryboardPreview from "../components/StoryboardPreview.vue";

const props = defineProps({ slug: { type: String, required: true } });
const router = useRouter();

// ------------------------------------------------------------------ state --
const data = reactive({ title: "", segments: [], url: "", jobId: null, outputs: {} });
const loading = ref(true);
const loadError = ref("");
const saveState = ref("saved"); // saved | saving | error
const activeId = ref(null);
const result = ref(null);
const dragFrom = ref(null);
const dropTargetIdx = ref(null);
const railCollapsed = ref(false);
const previewCollapsed = ref(false);

let saveTimer = null;
let jobEs = null;

// ------------------------------------------------------------------- load --
async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    const d = await api.getVideo(props.slug);
    data.title = d.title;
    data.segments = d.segments;
    data.url = d.url || "";
    data.jobId = d.jobId;
    data.outputs = d.outputs;
    store.currentSlug = props.slug;
    if (!activeId.value || !data.segments.some((s) => s.id === activeId.value)) {
      activeId.value = data.segments[0]?.id || null;
    }
    if (data.jobId) {
      const snap = await api.getJob(data.jobId).catch(() => null);
      if (snap && snap.status === "running") {
        router.push({ name: "run", params: { jobId: data.jobId } });
        return;
      }
    }
    await loadResult();
  } catch (e) {
    loadError.value = e.message;
  } finally {
    loading.value = false;
  }
}

async function loadResult() {
  if (!data.outputs?.final && !data.outputs?.draft && !data.outputs?.raw) {
    result.value = null;
    return;
  }
  try {
    result.value = await api.getResult(props.slug);
  } catch {
    result.value = null;
  }
}

onMounted(() => {
  load();
  // The rail is the library; hydrate it even on a deep link straight into the editor.
  refreshVideos().catch(() => {});
});
onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  jobEs?.close();
});
watch(() => props.slug, load);

// ------------------------------------------------------------------ save ---
function scheduleSave() {
  saveState.value = "saving";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveScript, 700);
}

async function saveScript() {
  clearTimeout(saveTimer);
  try {
    await api.saveScript(props.slug, {
      title: data.title,
      segments: data.segments.map((s) => ({ id: s.id, vo: s.vo })),
    });
    saveState.value = "saved";
    // Optimistic local summary update — never re-fetch the whole library here.
    const local = store.videos.find((v) => v.slug === props.slug);
    if (local) {
      local.title = data.title;
      local.segments = data.segments.map((s) => ({ id: s.id, vo: s.vo, hasClip: s.hasClip, clipInfo: s.clipInfo, thumb: s.thumb }));
    }
  } catch (e) {
    saveState.value = "error";
    toast(e.message, true);
  }
}

function onVo(id, vo) {
  const seg = data.segments.find((s) => s.id === id);
  if (!seg) return;
  seg.vo = vo;
  scheduleSave();
}
function onTitle() {
  scheduleSave();
}

// -------------------------------------------------------------- segments ---
function focusSeg(id) {
  activeId.value = id;
}
const activeSeg = computed(() => data.segments.find((s) => s.id === activeId.value) || null);

function nextId() {
  const ids = new Set(data.segments.map((s) => s.id));
  let n = data.segments.length + 1;
  let id = `s${pad2(n)}`;
  while (ids.has(id)) id = `s${pad2(++n)}`;
  return id;
}

async function addSeg() {
  const id = nextId();
  data.segments.push({ id, vo: "", hasClip: false, clipInfo: null, thumb: null, clipVersion: 0 });
  activeId.value = id;
  await saveScript();
}

async function delSeg(id) {
  const yes = await askConfirm(`删除段落 ${id}？其上传的录屏文件不会被删除。`, { title: "删除段落", okText: "删除" });
  if (!yes) return;
  data.segments = data.segments.filter((s) => s.id !== id);
  if (activeId.value === id) activeId.value = data.segments[0]?.id || null;
  await saveScript();
}

async function uploadClip(id, file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".mp4")) return toast("请选择 .mp4 文件", true);
  toast(`正在上传 ${id}.mp4（${(file.size / 1024 / 1024).toFixed(1)} MB）…`);
  try {
    const r = await api.uploadClip(props.slug, id, file);
    const seg = data.segments.find((s) => s.id === id);
    if (seg) {
      seg.hasClip = true;
      seg.clipInfo = r.clipInfo;
      seg.clipVersion = Date.now();
      seg.thumb = `/media/clip/${props.slug}/${id}.jpg?v=${seg.clipVersion}`;
    }
    toast(`${id} 上传完成`);
    const local = store.videos.find((v) => v.slug === props.slug);
    if (local) refreshVideos({ force: true }).catch(() => {});
  } catch (e) {
    toast(e.message, true);
  }
}

// drag reorder
function onDragStart(i, e) {
  dragFrom.value = i;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", String(i));
}
function onDragEnd() {
  dragFrom.value = null;
  dropTargetIdx.value = null;
}
function onDragOver(i) {
  if (dragFrom.value !== null) dropTargetIdx.value = i;
}
function onDragLeave(i) {
  if (dropTargetIdx.value === i) dropTargetIdx.value = null;
}
async function onDrop(i, e) {
  dropTargetIdx.value = null;
  if (e.dataTransfer.files?.length) {
    const f = e.dataTransfer.files[0];
    if (!f.name.toLowerCase().endsWith(".mp4")) return toast("请拖入 .mp4 文件", true);
    return uploadClip(data.segments[i].id, f);
  }
  const from = dragFrom.value;
  dragFrom.value = null;
  if (from === null || from === i) return;
  const segs = data.segments;
  const [moved] = segs.splice(from, 1);
  let to = i;
  if (from < to) to -= 1;
  segs.splice(to, 0, moved);
  await saveScript();
}

// ---------------------------------------------------------------- jobs -----
const job = reactive({ id: null, kind: null, status: null, steps: {}, error: null });
const jobPanelOpen = ref(false);

async function generate() {
  await saveScript();
  const segs = data.segments;
  if (!segs.length) return toast("请先添加段落", true);
  if (segs.some((s) => !s.vo.trim())) return toast("有段落的文案为空", true);
  if (segs.some((s) => !s.hasClip)) return toast("有段落还没上传录屏", true);
  try {
    const r = await api.generate(props.slug, false);
    watchJob(r.jobId);
  } catch (e) {
    toast(e.message, true);
  }
}

async function autofill() {
  await saveScript();
  if (data.segments.some((s) => !s.hasClip)) return toast("有段落还没上传素材，AI 需要看画面才能写", true);
  try {
    const r = await api.autofill(props.slug);
    watchJob(r.jobId);
  } catch (e) {
    toast(e.message, true);
  }
}

function watchJob(jobId) {
  job.id = jobId;
  job.status = "running";
  job.steps = {};
  jobPanelOpen.value = true;
  jobEs?.close();
  jobEs = jobEvents(jobId);
  jobEs.onmessage = (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (d.type === "step" || d.type === "step-meta") applyJobStep(d);
    else if (d.type === "autofill-start") markAutoFill(d.id, "writing");
    else if (d.type === "autofill-seg") markAutoFill(d.id, "landed", d.vo);
    else if (d.type === "autofill-error") markAutoFill(d.id, "failed");
    else if (d.type === "done") finishJob(true);
    else if (d.type === "error") finishJob(false, d.message);
  };
  // hydrate
  api.getJob(jobId).then((snap) => {
    job.kind = snap.kind;
    job.steps = snap.steps || {};
    if (snap.status !== "running") finishJob(snap.status === "done", snap.error);
  });
}

function applyJobStep(d) {
  if (d.type === "step-meta") {
    job.steps[d.id] = { label: d.label, ...(job.steps[d.id] || {}) };
    return;
  }
  const prev = job.steps[d.id] || {};
  job.steps[d.id] = { ...prev, status: d.status, ms: d.status === "done" ? (prev.ms || 0) : prev.ms };
}

function markAutoFill(id, state, vo) {
  const seg = data.segments.find((s) => s.id === id);
  if (!seg) return;
  if (state === "landed" && vo !== undefined) {
    seg.vo = vo;
    seg.aiLanded = true;
  }
  seg.aiState = state;
}

function finishJob(ok, msg) {
  jobEs?.close();
  job.status = ok ? "done" : "failed";
  job.error = msg || null;
  if (ok) {
    if (job.kind === "autofill") {
      toast("AI 文案已填好，请过目");
      load();
    } else {
      toast("生成完成");
      loadResult();
      refreshVideos({ force: true }).catch(() => {});
    }
  } else {
    toast(`任务失败: ${msg}`, true);
  }
}

const jobTitle = computed(() => {
  const kind = job.kind === "autofill" ? "AI 补文案" : job.kind === "agent" ? "AI 录制" : "任务进度";
  const st = job.status === "running" ? "运行中" : job.status === "done" ? "已完成" : job.status === "failed" ? "失败" : "";
  return `${kind}${st ? " · " + st : ""}`;
});
const STEP_ICON = { pending: "·", running: "▶", done: "✔", failed: "✘" };
const jobSteps = computed(() => Object.entries(job.steps).map(([id, st]) => ({ id, ...st })));

// --------------------------------------------------------------- result ----
const resultOpen = computed(() => !!result.value);
function openFolder() {
  api.openFolder(props.slug).catch((e) => toast(e.message, true));
}

const saveLabel = computed(() => ({ saved: "已保存", saving: "保存中…", error: "保存失败" }[saveState.value]));
</script>

<template>
  <div class="editor-shell" :class="{ 'rail-collapsed': railCollapsed, 'preview-collapsed': previewCollapsed }">
    <!-- rail: video library -->
    <aside class="rail" :class="{ collapsed: railCollapsed }">
      <div class="rail-top">
        <router-link to="/" class="back" title="返回创作台"><AppIcon name="chevronLeft" :size="16" /></router-link>
        <span class="rail-title">作品</span>
        <button class="icon-btn" title="收起侧栏" @click="railCollapsed = true"><AppIcon name="panelLeft" :size="15" /></button>
      </div>
      <nav class="rail-list">
        <button
          v-for="v in store.videos"
          :key="v.slug"
          class="rail-item"
          :class="{ active: v.slug === slug }"
          @click="v.slug !== slug && router.push({ name: 'editor', params: { slug: v.slug } })"
        >
          <span class="ri-title">{{ v.title }}</span>
          <span class="ri-meta mono">{{ v.segments.length }} 段</span>
        </button>
        <div v-if="!store.videos.length" class="rail-empty">还没有作品</div>
      </nav>
    </aside>

    <!-- main editor -->
    <section class="editor-main">
      <header class="editor-head">
        <button v-if="railCollapsed" class="icon-btn rail-open" title="展开侧栏" @click="railCollapsed = false"><AppIcon name="panelLeft" :size="15" /></button>
        <input v-model="data.title" class="title-input" placeholder="视频标题" @input="onTitle" />
        <span class="save-state" :class="saveState"><i />{{ saveLabel }}</span>
        <div class="grow" />
        <button class="ghost head-btn" :disabled="job.status === 'running'" @click="autofill"><AppIcon name="sparkles" :size="15" /><span class="btn-label">AI 补文案</span></button>
        <button class="primary head-btn" :disabled="job.status === 'running'" @click="generate">生成成片</button>
        <button v-if="previewCollapsed" class="icon-btn" title="展开预览" @click="previewCollapsed = false"><AppIcon name="panelRight" :size="15" /></button>
      </header>

      <div class="editor-scroll">
        <div v-if="loading" class="loading-block">
          <div v-for="n in 3" :key="n" class="skeleton seg-skel" />
        </div>

        <div v-else-if="loadError" class="load-error">
          <AppIcon name="alert" :size="28" />
          <p>{{ loadError }}</p>
          <button class="ghost" @click="load">重试</button>
        </div>

        <template v-else>
          <div class="segments">
            <SegmentCard
              v-for="(s, i) in data.segments"
              :key="s.id"
              :seg="s"
              :index="i"
              :active="s.id === activeId"
              :dragging="dragFrom === i"
              :drop-target="dropTargetIdx === i"
              @focus="focusSeg(s.id)"
              @update:vo="onVo(s.id, $event)"
              @delete="delSeg(s.id)"
              @upload="uploadClip(s.id, $event)"
              @dragstart="onDragStart(i, $event)"
              @dragend="onDragEnd"
              @dragover="onDragOver(i)"
              @dragleave="onDragLeave(i)"
              @drop="onDrop(i, $event)"
            />
          </div>

          <button class="ghost block add-seg" @click="addSeg"><AppIcon name="plus" :size="15" /> 添加段落</button>

          <!-- job panel -->
          <section v-if="job.id" class="panel job-panel">
            <div class="panel-head">
              <h3>{{ jobTitle }}</h3>
              <button class="ghost small" @click="jobPanelOpen = !jobPanelOpen">{{ jobPanelOpen ? "收起" : "展开" }}</button>
            </div>
            <div v-if="jobPanelOpen">
              <ul class="steps">
                <li v-for="s in jobSteps" :key="s.id" class="step" :class="s.status || 'pending'">
                  <span class="dot">{{ STEP_ICON[s.status || "pending"] }}</span>
                  <span class="lbl">{{ s.label || s.id }}</span>
                  <span class="ms mono">{{ s.ms ? `${(s.ms / 1000).toFixed(0)}s` : "" }}</span>
                </li>
              </ul>
              <p v-if="job.error" class="job-error">{{ job.error }}</p>
            </div>
          </section>

          <!-- result panel -->
          <section v-if="resultOpen" class="panel result-panel">
            <div class="panel-head">
              <h3>成片预览</h3>
              <button class="ghost small" @click="openFolder"><AppIcon name="folder" :size="14" /> 打开文件夹</button>
            </div>
            <video :src="result.url" :poster="result.poster || undefined" controls class="result-video" />
            <div class="result-meta mono">{{ result.file }}<span v-if="result.meta"> · {{ result.meta.width }}×{{ result.meta.height }} · {{ (result.meta.frames / (result.meta.fps || 30)).toFixed(1) }}s</span></div>
            <details v-if="result.description" class="desc-wrap">
              <summary>DESCRIPTION.md</summary>
              <pre class="desc">{{ result.description }}</pre>
            </details>
          </section>
        </template>
      </div>
    </section>

    <!-- preview rail -->
    <aside v-if="!previewCollapsed" class="preview-rail">
      <button class="collapse-preview" title="收起预览" @click="previewCollapsed = true"><AppIcon name="x" :size="14" /></button>
      <StoryboardPreview
        :slug="slug"
        :segments="data.segments"
        :active-id="activeId"
        :result="result"
        @select="focusSeg"
      />
    </aside>
  </div>
</template>

<style scoped>
.editor-shell {
  height: 100%;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr) 340px;
  background: var(--bg);
}
.editor-shell.rail-collapsed { grid-template-columns: 0 minmax(0, 1fr) 340px; }
.editor-shell.preview-collapsed { grid-template-columns: 236px minmax(0, 1fr) 0; }
.editor-shell.rail-collapsed.preview-collapsed { grid-template-columns: 0 minmax(0, 1fr) 0; }

/* rail */
.rail { background: var(--card); border-right: 1px solid var(--line); overflow: hidden; display: flex; flex-direction: column; }
.rail.collapsed { border-right: none; }
.rail-top { display: flex; align-items: center; gap: 8px; padding: 12px 12px; border-bottom: 1px solid var(--line-soft); }
.rail-title { font-weight: 700; font-size: 13px; color: var(--ink-2); letter-spacing: 0.02em; flex: 1; }
.back { display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 8px; color: var(--ink-2); text-decoration: none; }
.back:hover { background: var(--bg-deep); color: var(--accent); }
.icon-btn { width: 30px; height: 30px; padding: 0; display: flex; align-items: center; justify-content: center; border-radius: 8px; }
.rail-list { flex: 1; overflow-y: auto; padding: 6px; }
.rail-item {
  display: flex; flex-direction: column; gap: 3px; width: 100%; text-align: left;
  padding: 9px 11px; border-radius: 9px; border: none; background: transparent; margin-bottom: 2px;
}
.rail-item:hover { background: var(--bg-deep); box-shadow: none; }
.rail-item.active { background: var(--accent-soft); }
.rail-item.active .ri-title { color: var(--accent); }
.ri-title { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.ri-meta { font-size: 11px; color: var(--ink-3); }
.rail-empty { padding: 20px 12px; font-size: 12.5px; color: var(--ink-3); }

/* main */
.editor-main { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
.editor-head {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 22px; border-bottom: 1px solid var(--line); background: var(--card);
}
.title-input {
  font-size: 19px; font-weight: 750; letter-spacing: -0.01em;
  border: none !important; background: transparent !important; padding: 4px 2px !important;
  box-shadow: none !important; max-width: 380px; flex: none;
  border-bottom: 1.5px solid transparent !important; border-radius: 0 !important;
}
.title-input:hover { border-bottom-color: var(--line) !important; }
.title-input:focus { border-bottom-color: var(--accent) !important; }
.save-state { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ink-3); }
.save-state i { width: 6px; height: 6px; border-radius: 50%; background: #c7bfb0; }
.save-state.saving i { background: var(--accent); animation: pulse 1s infinite; }
.save-state.saved i { background: #4ade80; }
.save-state.error { color: var(--bad); }
.save-state.error i { background: var(--bad); }
.editor-head .ghost, .editor-head .primary { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; flex: none; }
.grow { flex: 1; }

.editor-scroll { flex: 1; overflow-y: auto; padding: 22px 26px 60px; }
.segments { max-width: 860px; }
.add-seg { max-width: 860px; display: flex; align-items: center; justify-content: center; gap: 6px; margin-top: 8px; }
.loading-block { max-width: 860px; }
.seg-skel { height: 120px; margin-bottom: 11px; }
.load-error { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 60px; color: var(--ink-3); }
.load-error p { margin: 0; }

/* panels */
.panel { max-width: 860px; margin-top: 20px; background: var(--card); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px 18px; box-shadow: var(--shadow-1); animation: fadeUp 0.25s var(--ease) both; }
.panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.panel-head h3 { margin: 0; font-size: 14.5px; }
.steps { list-style: none; margin: 0; padding: 0; }
.step { display: flex; align-items: center; gap: 10px; padding: 5px 0; font-size: 13px; color: var(--ink-3); }
.step .dot { width: 16px; text-align: center; }
.step.done { color: var(--ink); }
.step.done .dot { color: var(--ok); }
.step.running { color: var(--ink); }
.step.running .dot { color: var(--accent); animation: pulse 1.2s infinite; }
.step.failed .dot { color: var(--bad); }
.step .ms { margin-left: auto; font-size: 11.5px; color: var(--ink-3); }
.job-error { color: var(--bad); font-size: 12.5px; margin: 10px 0 0; }
.result-video { width: 100%; max-height: 480px; background: #000; border-radius: 10px; display: block; }
.result-meta { margin-top: 10px; font-size: 12px; color: var(--ink-3); }
.desc-wrap { margin-top: 12px; font-size: 12px; color: var(--ink-2); }
.desc { max-height: 240px; overflow: auto; font-size: 12px; background: var(--bg-deep); padding: 12px; border-radius: 9px; }

/* preview rail */
.preview-rail { position: relative; min-width: 0; overflow: hidden; }
.collapse-preview {
  position: absolute; top: 16px; right: 16px; z-index: 5;
  width: 26px; height: 26px; padding: 0; display: flex; align-items: center; justify-content: center;
  background: rgba(28, 25, 23, 0.6); border: 1px solid var(--stage-line); color: var(--stage-ink-2); border-radius: 7px;
}
.collapse-preview:hover { color: var(--stage-ink); border-color: var(--accent); box-shadow: none; }

/* responsive */
@media (max-width: 1280px) {
  .editor-shell { grid-template-columns: 220px minmax(0, 1fr) 300px; }
  .editor-shell.rail-collapsed { grid-template-columns: 0 minmax(0, 1fr) 300px; }
  .editor-shell.preview-collapsed { grid-template-columns: 220px minmax(0, 1fr) 0; }
  .editor-shell.rail-collapsed.preview-collapsed { grid-template-columns: 0 minmax(0, 1fr) 0; }
}
/* Below 1080 the rail is gone (display:none removes it from grid flow), so the
   track list collapses to two columns: editor + preview. */
@media (max-width: 1080px) {
  .editor-shell,
  .editor-shell.rail-collapsed,
  .editor-shell.rail-collapsed.preview-collapsed {
    grid-template-columns: minmax(0, 1fr) 290px;
  }
  .editor-shell.preview-collapsed,
  .editor-shell.rail-collapsed.preview-collapsed {
    grid-template-columns: minmax(0, 1fr);
  }
  .rail { display: none; }
  /* Tight header: drop the save label and button text, keep the primary action legible. */
  .save-state { display: none; }
  .editor-head { gap: 8px; padding: 10px 14px; }
  .title-input { font-size: 16px; max-width: 200px; }
  .head-btn .btn-label { display: none; }
  .head-btn { padding: 8px 11px; }
}
/* Below 860 both rails are hidden: single column for the editor. */
@media (max-width: 860px) {
  .editor-shell,
  .editor-shell.rail-collapsed,
  .editor-shell.preview-collapsed,
  .editor-shell.rail-collapsed.preview-collapsed {
    grid-template-columns: minmax(0, 1fr);
  }
  .preview-rail { display: none; }
  .editor-head { flex-wrap: wrap; }
  .title-input { max-width: 100%; }
}
</style>
