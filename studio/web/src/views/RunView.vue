<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { api, jobEvents } from "../api.js";
import { toast } from "../store.js";
import { fmtSeconds } from "../format.js";
import AppIcon from "../components/AppIcon.vue";

const props = defineProps({ jobId: { type: String, required: true } });
const router = useRouter();

const STEP_ICON = { pending: "·", running: "▶", done: "✔", failed: "✘" };

const job = reactive({
  id: props.jobId,
  kind: null,
  status: "running",
  steps: {},
  logs: [],
  logStages: [],
  progress: null,
  error: null,
  result: null,
});

// Chapters stream in as thumbnail cards (agent recordings, pre-import).
const chapters = ref([]); // { id, label, clipPath?, status }
const chapterUrl = (clipPath) => {
  // clipPath is absolute on disk: …/studio/agents-work/<jobId>/<name>.mp4
  const base = String(clipPath).split(/[\\/]/).pop();
  return `/media/agent/${props.jobId}/${encodeURIComponent(base)}`;
};

const elapsed = ref(0);
let timer = null;
let es = null;
let doneRedirect = null;
const expanded = reactive({}); // stage id -> show its log slice

// Pipeline stages in their declared order. The recording agent reports phases under
// the same keys, plus chNN children during recording.
const stages = computed(() => {
  const out = [];
  for (const [id, st] of Object.entries(job.steps)) {
    if (/^ch\d+$/.test(id)) continue;
    out.push({ id, ...st, status: st.status || "pending" });
  }
  return out;
});

const chapterSteps = computed(() =>
  Object.entries(job.steps)
    .filter(([id]) => /^ch\d+$/.test(id))
    .map(([id, st]) => ({ id, ...st, status: st.status || "pending" }))
);

// Weight of each stage defaults to 1; the backend sends real ones (render is ~90%
// of the wall clock). Progress = finished weights + current stage's own sub-progress.
const totalWeight = computed(() => stages.value.reduce((n, s) => n + (Number(s.weight) || 1), 0));

const percent = computed(() => {
  const all = stages.value;
  if (!all.length) return 0;
  const total = totalWeight.value || 1;
  let acc = 0;
  for (const s of all) {
    const w = Number(s.weight) || 1;
    if (s.status === "done") acc += w;
    else if (s.status === "running") {
      // A stage reports done/total when it has meaningful sub-steps; render also
      // reports real frames. Either way, progress only ever climbs.
      const bySub = s.total ? s.done / s.total : 0;
      const byFrames = s.id === "render" && job.progress?.percent ? job.progress.percent / 100 : 0;
      acc += w * Math.max(bySub, byFrames);
    }
  }
  return Math.min(100, Math.round((acc / total) * 100));
});

const currentStage = computed(() => stages.value.find((s) => s.status === "running") || null);
const isDone = computed(() => job.status === "done");
const isFailed = computed(() => job.status === "failed");

function applySnapshot(snap) {
  job.kind = snap.kind;
  job.status = snap.status;
  job.steps = snap.steps || {};
  job.logs = snap.logs || [];
  job.logStages = snap.logStages || [];
  job.progress = snap.progress || null;
  job.error = snap.error || null;
  job.result = snap.result || null;
  if (snap.startedAt) elapsed.value = Math.floor(((snap.endedAt || Date.now()) - snap.startedAt) / 1000);
  hydrateChaptersFromSteps();
}

function hydrateChaptersFromSteps() {
  // Rebuild chapter cards from a snapshot (e.g. page reload mid-run).
  for (const [id, st] of Object.entries(job.steps)) {
    if (!/^ch\d+$/.test(id)) continue;
    const existing = chapters.value.find((c) => c.id === id);
    const status = st.status === "done" ? "done" : st.status === "failed" ? "failed" : st.status === "running" ? "running" : "pending";
    const clipPath = st.out?.clipPath;
    if (existing) {
      existing.status = status;
      if (clipPath) existing.clipPath = clipPath;
    } else {
      chapters.value.push({ id, label: st.label || id, status, clipPath });
    }
  }
}

function onEvent(d) {
  if (d.type === "step" || d.type === "step-meta" || d.type === "step-progress") {
    applyStepEvent(d);
  } else if (d.type === "log") {
    job.logs.push(d.message);
    job.logStages.push(d.stage ?? null);
    if (job.logs.length > 1000) {
      job.logs.splice(0, job.logs.length - 1000);
      job.logStages.splice(0, job.logStages.length - 1000);
    }
  } else if (d.type === "progress") {
    job.progress = d;
  } else if (d.type === "chapter-start") {
    if (!chapters.value.find((c) => c.id === d.id)) chapters.value.push({ id: d.id, label: d.label || d.id, status: "running" });
    else Object.assign(chapters.value.find((c) => c.id === d.id), { status: "running", label: d.label });
  } else if (d.type === "chapter-done") {
    const c = chapters.value.find((x) => x.id === d.id);
    if (c) Object.assign(c, { status: "done", clipPath: d.clipPath });
  } else if (d.type === "chapter-failed") {
    const c = chapters.value.find((x) => x.id === d.id);
    if (c) Object.assign(c, { status: "failed" });
  } else if (d.type === "done") {
    job.status = "done";
    // The redirect needs a slug. It normally rides on this event, but a job that finished
    // never carried result through the stream, so fall back to one snapshot read rather
    // than sitting on "正在进入编辑器…" forever.
    if (d.slug) {
      job.result = { ...(job.result || {}), slug: d.slug };
      scheduleRedirect();
    } else {
      api.getJob(props.jobId).then((snap) => {
        job.result = snap.result || null;
        scheduleRedirect();
      }).catch(() => {
        job.error = "成片已完成，但读取视频信息失败，请从创作台打开";
      });
    }
  } else if (d.type === "error") {
    job.status = "failed";
    job.error = d.message;
  }
}

function applyStepEvent(d) {
  const id = d.id;
  if (d.type === "step-meta") {
    job.steps[id] = {
      ...(job.steps[id] || {}),
      label: d.label ?? job.steps[id]?.label,
      hint: d.hint ?? job.steps[id]?.hint,
      weight: d.weight ?? job.steps[id]?.weight,
    };
    return;
  }
  if (d.type === "step-progress") {
    job.steps[id] = { ...(job.steps[id] || {}), done: d.done, total: d.total, item: d.item ?? null };
    return;
  }
  const prev = job.steps[id] || {};
  const patch = { ...prev, status: d.status };
  if (d.status === "running") patch.startedAt = Date.now();
  if (d.status === "done" || d.status === "failed") patch.ms = Date.now() - (prev.startedAt || Date.now());
  if (d.out) patch.out = d.out;
  job.steps[id] = patch;
}

function scheduleRedirect() {
  if (doneRedirect) return;
  // Give the finished state a beat, then land in the editor. If the job somehow finished
  // without a slug there is nothing to open, so go back to the library instead of stalling.
  doneRedirect = setTimeout(() => {
    const slug = job.result?.slug;
    if (slug) router.replace({ name: "editor", params: { slug } });
    else router.replace({ name: "studio" });
  }, 1400);
}

async function load() {
  try {
    const snap = await api.getJob(props.jobId);
    applySnapshot(snap);
    if (snap.status === "running") {
      connect();
    } else if (snap.status === "done") {
      // Same redirect as the live stream; the snapshot carries the whole result, so a page
      // loaded after the job finished still lands in the editor.
      const slug = snap.result?.slug;
      if (slug) router.replace({ name: "editor", params: { slug } });
    }
  } catch (e) {
    job.status = "failed";
    job.error = e.message || "任务不存在或已过期";
    toast(job.error, true);
  }
}

function connect() {
  es = jobEvents(props.jobId);
  es.onmessage = (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (d.type === "hello") return;
    onEvent(d);
  };
  es.onerror = () => {
    // EventSource retries automatically; surface a hint once.
    if (job.status === "running") job.logs.push("（事件流中断，正在重连…）");
  };
}

onMounted(() => {
  timer = setInterval(() => {
    if (job.status === "running") elapsed.value++;
  }, 1000);
  load();
});

onBeforeUnmount(() => {
  clearInterval(timer);
  clearTimeout(doneRedirect);
  es?.close();
});

const title = computed(() => {
  const slug = job.result?.slug;
  if (slug) return slug;
  return job.kind === "agent" ? "自动出片" : "任务运行";
});

const visibleLogs = computed(() => job.logs.slice(-120));

// Per-stage log slice: the server tags every line with the stage it came from.
function logsFor(stageId) {
  return job.logs
    .map((line, i) => ({ line, stage: job.logStages?.[i] }))
    .filter((e) => e.stage === stageId)
    .slice(-40)
    .map((e) => e.line);
}

const chapterCount = computed(() => {
  const list = chapters.value.length ? chapters.value : chapterSteps.value;
  return list.length;
});
const doneChapters = computed(() => {
  const list = chapters.value.length ? chapters.value : chapterSteps.value;
  return list.filter((c) => c.status === "done").length;
});
</script>

<template>
  <div class="run">
    <header class="run-top">
      <router-link to="/" class="back"><AppIcon name="chevronLeft" :size="16" /> 创作台</router-link>
      <span class="jobid mono">job {{ job.id }}</span>
    </header>

    <main class="run-main">
      <div class="run-head">
        <div class="pulse-ring" :class="{ done: isDone, failed: isFailed }">
          <span v-if="isDone"><AppIcon name="check" :size="26" /></span>
          <span v-else-if="isFailed"><AppIcon name="x" :size="24" /></span>
          <span v-else class="ring" />
        </div>
        <h1>{{ isDone ? "成片已就绪" : isFailed ? "任务失败" : currentStage?.label || "正在自动出片…" }}</h1>
        <p class="sub">
          <template v-if="isDone">正在进入编辑器…</template>
          <template v-else-if="isFailed">{{ job.error }}</template>
          <template v-else>{{ currentStage?.hint || "打开页面 · 探索 · 分章 · 逐章录制 · 配音渲染，全程无需干预" }}</template>
        </p>
        <p class="elapsed mono"><AppIcon name="clock" :size="13" /> {{ fmtSeconds(elapsed) }}</p>
      </div>

      <!-- overall progress: weighted, so it crawls through the long render stage
           instead of sitting at 66% and then jumping to 100 -->
      <div class="overall">
        <div class="overall-bar"><div class="overall-fill" :style="{ width: percent + '%' }" /></div>
        <div class="overall-meta">
          <span class="mono">{{ percent }}%</span>
          <span v-if="job.progress?.totalFrames" class="mono">
            渲染 {{ job.progress.framesRendered || 0 }}/{{ job.progress.totalFrames }} 帧
            <template v-if="job.progress.currentBeat"> · {{ job.progress.currentBeat }}</template>
          </span>
          <span v-else-if="currentStage?.total" class="mono">{{ currentStage.done }}/{{ currentStage.total }} {{ currentStage.id === "narration" ? "段配音" : "步" }}</span>
        </div>
      </div>

      <!-- chapter thumbnails stream in live and double as the per-chapter progress grid -->
      <section v-if="chapters.length || chapterSteps.length" class="chapters">
        <div class="chapters-head">
          <h3>章节</h3>
          <span class="mono">{{ doneChapters }}/{{ chapterCount }} 章</span>
        </div>
        <div class="chapter-grid">
          <div v-for="c in (chapters.length ? chapters : chapterSteps)" :key="c.id" class="chapter" :class="c.status">
            <div class="ch-thumb">
              <video
                v-if="c.clipPath && c.status === 'done'"
                :src="chapterUrl(c.clipPath)"
                muted
                playsinline
                preload="metadata"
                @mouseenter="$event.target.play?.()"
                @mouseleave="$event.target.pause?.()"
              />
              <div v-else-if="c.status === 'running'" class="ch-rec"><span class="rec-dot" />录制中</div>
              <div v-else-if="c.status === 'failed'" class="ch-fail"><AppIcon name="x" :size="18" />失败</div>
              <div v-else class="ch-pending" />
              <span class="ch-badge">{{ c.id }}</span>
            </div>
            <p class="ch-label">{{ c.label || c.id }}</p>
          </div>
        </div>
      </section>

      <!-- stage cards: what each stage does, its state, and its own log tail -->
      <section class="stages">
        <article
          v-for="s in stages"
          :key="s.id"
          class="stage"
          :class="[s.status, { open: expanded[s.id] }]"
          @click="expanded[s.id] = !expanded[s.id]"
        >
          <div class="stage-top">
            <span class="stage-dot">{{ STEP_ICON[s.status] }}</span>
            <div class="stage-title">
              <h4>{{ s.label || s.id }}</h4>
              <p v-if="s.hint" class="hint">{{ s.hint }}</p>
            </div>
            <span class="stage-ms mono">{{ s.ms ? `${(s.ms / 1000).toFixed(0)}s` : s.total ? `${s.done}/${s.total}` : "" }}</span>
          </div>
          <div v-if="s.status === 'running' && s.total" class="stage-bar">
            <div class="stage-fill" :style="{ width: Math.round((s.done / s.total) * 100) + '%' }" />
          </div>
          <transition name="fade">
            <pre v-if="expanded[s.id]" class="stage-log">{{ logsFor(s.id).join("\n") || "（该阶段暂无日志）" }}</pre>
          </transition>
        </article>
      </section>

      <!-- full log tail -->
      <section class="panel log-panel">
        <div class="panel-head"><h3>日志</h3><span class="log-count mono">{{ job.logs.length }} 行</span></div>
        <pre class="log">{{ visibleLogs.join("\n") || "等待输出…" }}</pre>
      </section>

      <div v-if="isDone && job.result?.slug" class="done-actions">
        <router-link :to="{ name: 'editor', params: { slug: job.result.slug } }" class="primary btn">进入编辑器</router-link>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* The run page used to drop into a dark "stage" palette that was darker than the video it
   was about to produce, so the workbench looked like a different product the moment you hit
   generate. It now stays inside the light editorial shell; only the real preview surface
   (StoryboardPreview) keeps a dark stage, because footage needs that contrast. */
.run { min-height: 100%; background: var(--bg-deep); color: var(--ink); display: flex; flex-direction: column; }
.run-top { display: flex; align-items: center; justify-content: space-between; padding: 14px 26px; border-bottom: 1px solid var(--line); }
.back { display: flex; align-items: center; gap: 4px; color: var(--ink-2); text-decoration: none; font-size: 13px; }
.back:hover { color: var(--ink); }
.jobid { font-size: 11.5px; color: var(--ink-3); }

.run-main { width: min(880px, 100%); margin: 0 auto; padding: 44px 24px 80px; }
.run-head { text-align: center; margin-bottom: 34px; }
.pulse-ring { width: 68px; height: 68px; margin: 0 auto 18px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--accent-soft); color: var(--accent); position: relative; }
.pulse-ring.done { background: var(--ok-soft); color: var(--ok); }
.pulse-ring.failed { background: var(--bad-soft); color: var(--bad); }
.ring { width: 26px; height: 26px; border: 3px solid var(--accent-line); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
.run-head h1 { margin: 0 0 10px; font-size: 26px; font-weight: 750; letter-spacing: -0.01em; }
.run-head .sub { margin: 0 auto; max-width: 460px; font-size: 13.5px; line-height: 1.7; color: var(--ink-2); }
.elapsed { display: inline-flex; align-items: center; gap: 6px; margin-top: 14px; font-size: 12.5px; color: var(--ink-2); }

/* overall weighted progress: the accent bar is what carries "work is happening" now that
   the page is no longer dark */
.overall { margin-bottom: 24px; }
.overall-bar { height: 10px; border-radius: 8px; background: var(--line-soft); overflow: hidden; border: 1px solid var(--line); }
.overall-fill { height: 100%; background: linear-gradient(90deg, var(--accent), #f59e0b); transition: width 0.5s var(--ease); }
.overall-meta { display: flex; justify-content: space-between; gap: 12px; margin-top: 8px; font-size: 11.5px; color: var(--ink-2); }

/* chapters */
.chapters { margin-bottom: 24px; }
.chapters-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.chapters-head h3 { margin: 0; font-size: 13.5px; color: var(--ink); }
.chapters-head span { font-size: 11.5px; color: var(--ink-2); }
.chapter-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.chapter { border-radius: 12px; overflow: hidden; background: var(--card); border: 1px solid var(--line); }
.ch-thumb { position: relative; aspect-ratio: 16 / 10; background: var(--bg-deep); }
.ch-thumb video { width: 100%; height: 100%; object-fit: cover; display: block; }
.ch-rec { display: flex; align-items: center; gap: 8px; height: 100%; justify-content: center; color: var(--accent); font-size: 12px; }
.rec-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--bad); animation: pulse 1s infinite; }
.ch-fail { display: flex; align-items: center; gap: 7px; height: 100%; justify-content: center; color: var(--bad); font-size: 12px; }
.ch-pending { height: 100%; background: linear-gradient(90deg, var(--bg-deep), var(--line-soft), var(--bg-deep)); background-size: 200% 100%; animation: shimmer 1.4s infinite; }
.ch-badge { position: absolute; left: 7px; top: 7px; font-size: 10px; font-family: var(--mono); background: rgba(28,25,23,0.72); color: #faf8f3; padding: 1px 6px; border-radius: 6px; }
.ch-label { margin: 0; padding: 8px 10px; font-size: 12px; line-height: 1.4; color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* stage cards */
.stages { display: flex; flex-direction: column; gap: 8px; margin-bottom: 16px; }
.stage {
  background: var(--card); border: 1px solid var(--line); border-radius: 12px;
  padding: 12px 14px; cursor: pointer; transition: border-color 0.15s, background 0.15s;
}
.stage:hover { border-color: #d8d1c4; }
.stage.open { border-color: var(--accent); }
.stage.running { border-color: var(--accent-line); background: var(--accent-soft); }
.stage.failed { border-color: #f0b9b6; background: var(--bad-soft); }
.stage-top { display: flex; align-items: center; gap: 11px; }
.stage-dot { width: 18px; text-align: center; font-size: 12px; color: var(--ink-3); flex: none; }
.stage.running .stage-dot { color: var(--accent); animation: pulse 1.2s infinite; }
.stage.done .stage-dot { color: var(--ok); }
.stage.failed .stage-dot { color: var(--bad); }
.stage-title { flex: 1; min-width: 0; }
.stage-title h4 { margin: 0; font-size: 13.5px; color: var(--ink); font-weight: 650; }
.stage.done .stage-title h4 { color: var(--ink-2); }
.stage .hint { margin: 3px 0 0; font-size: 11.5px; line-height: 1.5; color: var(--ink-3); }
.stage-ms { font-size: 11.5px; color: var(--ink-2); }
.stage-bar { height: 4px; margin-top: 9px; border-radius: 3px; background: var(--line-soft); overflow: hidden; }
.stage-fill { height: 100%; background: var(--accent); transition: width 0.4s var(--ease); }
.stage-log {
  margin: 10px 0 0; max-height: 160px; overflow-y: auto; font-family: var(--mono);
  font-size: 11px; line-height: 1.55; color: var(--ink-2); white-space: pre-wrap; word-break: break-word;
}

/* panels */
.panel { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px 18px; margin-bottom: 16px; }
.panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.panel-head h3 { margin: 0; font-size: 14px; color: var(--ink); }
.log-count { font-size: 11.5px; color: var(--ink-2); }
.log { margin: 0; max-height: 210px; overflow-y: auto; font-family: var(--mono); font-size: 11.5px; line-height: 1.6; color: var(--ink-2); white-space: pre-wrap; word-break: break-word; }
.log-panel .panel-head h3 { color: var(--ink); }

.done-actions { text-align: center; margin-top: 26px; }
.btn { display: inline-block; padding: 11px 26px; border-radius: 10px; font-weight: 650; text-decoration: none; background: var(--accent); color: #fff; }
.btn:hover { background: var(--accent-hover); }
</style>
