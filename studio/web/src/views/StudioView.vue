<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { useRouter } from "vue-router";
import { api } from "../api.js";
import { store, refreshVideos, toast, askConfirm, removeLocal } from "../store.js";
import { fmtRelative } from "../format.js";
import AppIcon from "../components/AppIcon.vue";
import AppModal from "../components/AppModal.vue";

const router = useRouter();

// --------------------------------------------------------- record form -----
// A run may walk several sites in order ("analyse this repo, then demo the app it
// ships"), so the URL field is a list. The first one seeds the title placeholder.
const form = ref({ title: "", goal: "" });
const urls = ref([""]);
const advanced = ref(false);
const authFile = ref("");
const autoGenerate = ref(true);
const submitting = ref(false);
const formError = ref("");

const filledUrls = computed(() => urls.value.map((u) => u.trim()).filter(Boolean));

const canSubmit = computed(
  () =>
    form.value.title.trim() &&
    filledUrls.value.length > 0 &&
    filledUrls.value.every((u) => /^https?:\/\//.test(u)) &&
    form.value.goal.trim() &&
    !submitting.value
);

function fillFromSearch() {
  if (!form.value.title && filledUrls.value[0]) {
    try {
      form.value.title = new URL(filledUrls.value[0]).hostname.replace(/^www\./, "");
    } catch {}
  }
}

async function submit() {
  formError.value = "";
  const title = form.value.title.trim();
  const goal = form.value.goal.trim();
  const list = filledUrls.value;
  if (!title) return (formError.value = "请填写标题");
  if (!list.length) return (formError.value = "请至少填写一个目标网址");
  const bad = list.find((u) => !/^https?:\/\//.test(u));
  if (bad) return (formError.value = `目标网址必须 http(s) 开头：${bad}`);
  if (!goal) return (formError.value = "请填写一句话目标");
  submitting.value = true;
  try {
    const r = await api.startAgent({
      title,
      urls: list,
      goal,
      storageState: authFile.value.trim() || undefined,
      autoGenerate: autoGenerate.value,
    });
    router.push({ name: "run", params: { jobId: r.jobId } });
  } catch (e) {
    formError.value = e.message;
    submitting.value = false;
  }
}

// --------------------------------------------------------------- library ---
// A run can outlive the page that started it (the agent records for minutes, then
// renders). Poll the active jobs so the home screen always shows that work is in
// flight, and refresh the library the moment a run ends.
const activeJobs = ref([]);
let activeTimer = null;
const ACTIVE_POLL_MS = 4000;

async function pollActive() {
  const before = activeJobs.value.length;
  try {
    const r = await api.activeJobs();
    activeJobs.value = r.jobs || [];
    // A job that just disappeared finished: its video (or output) is now on disk.
    if (before > 0 && activeJobs.value.length < before) refreshVideos({ force: true }).catch(() => {});
  } catch {
    activeJobs.value = [];
  }
}

onMounted(() => {
  refreshVideos().catch(() => {});
  pollActive();
  activeTimer = setInterval(pollActive, ACTIVE_POLL_MS);
});
onBeforeUnmount(() => clearInterval(activeTimer));

const jobLabel = (j) => {
  if (j.kind === "agent") return j.chapters ? `录制中 · 已完成 ${j.chapters} 章` : "录制中";
  if (j.kind === "autofill") return "补文案中";
  // Render reports real frame progress; other stages report done/total. Show whichever
  // this job actually has, never a mix of the two.
  if (j.progress != null) return `正在渲染 · ${j.progress}%`;
  if (j.total) return `${j.current || "生成中"} · ${j.done}/${j.total}`;
  return "生成中";
};

const search = ref("");
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return store.videos;
  return store.videos.filter(
    (v) => v.title.toLowerCase().includes(q) || v.slug.includes(q)
  );
});

function statusOf(v) {
  if (v.jobId) return { label: "生成中", kind: "running" };
  if (v.outputs.final) return { label: "成片", kind: "final" };
  if (v.outputs.draft) return { label: "草稿", kind: "draft" };
  return { label: "未生成", kind: "empty" };
}

function open(v) {
  router.push({ name: "editor", params: { slug: v.slug } });
}

async function remove(v) {
  const yes = await askConfirm(`删除「${v.title}」？文案、素材、中间产物和输出成片都会一并移除，且无法恢复。`, {
    title: "删除视频",
    okText: "删除",
  });
  if (!yes) return;
  try {
    await api.deleteVideo(v.slug);
    removeLocal(v.slug);
    toast(`已删除 ${v.title}`);
  } catch (e) {
    toast(e.message, true);
  }
}

// --------------------------------------------------------------- config ----
const cfgOpen = ref(false);
const cfg = ref({ baseUrl: "", model: "", apiKey: "", hasKey: false, apiKeyMasked: "" });
const cfgSaving = ref(false);
async function openConfig() {
  try {
    const c = await api.getConfig();
    cfg.value = { baseUrl: c.baseUrl || "", model: c.model || "", apiKey: "", hasKey: c.hasKey, apiKeyMasked: c.apiKeyMasked };
    cfgOpen.value = true;
  } catch (e) {
    toast(e.message, true);
  }
}
async function saveConfig() {
  cfgSaving.value = true;
  try {
    await api.saveConfig({ baseUrl: cfg.value.baseUrl, apiKey: cfg.value.apiKey, model: cfg.value.model });
    cfgOpen.value = false;
    toast("模型配置已保存");
  } catch (e) {
    toast(e.message, true);
  } finally {
    cfgSaving.value = false;
  }
}
</script>

<template>
  <div class="studio">
    <header class="topbar">
      <div class="brand"><span class="mark"><AppIcon name="film" :size="16" /></span> ScreenReel<span class="sub">录屏成片工作台</span></div>
      <div class="head-actions">
        <button class="ghost" @click="openConfig"><AppIcon name="settings" :size="15" /><span>模型设置</span></button>
        <button class="ghost" @click="refreshVideos({ force: true }).catch(() => {})"><AppIcon name="refresh" :size="15" /><span>刷新</span></button>
      </div>
    </header>

    <main class="hero-wrap">
      <section class="hero">
        <p class="eyebrow">一句话 → 自动出片</p>
        <h1>给个网址和一句话，<br /><span>剩下的交给它。</span></h1>
        <p class="lead">填写标题、目标网址和一句目标，agent 会打开页面、探索、分章、逐段录屏，再自动配音、配字幕、渲染成竖屏成片。</p>

        <form class="card" @submit.prevent="submit">
          <label class="field">
            <span class="lbl">视频标题</span>
            <input v-model="form.title" placeholder="例如：我的 Agent 工作台演示" @blur="fillFromSearch" />
          </label>
          <div class="field">
            <span class="lbl">目标网址<span class="lbl-hint">按顺序，可多个：先分析再演示</span></span>
            <div v-for="(_, i) in urls" :key="i" class="url-row">
              <span class="url-idx mono">{{ i + 1 }}</span>
              <input v-model="urls[i]" type="url" :placeholder="i === 0 ? 'https://github.com/user/repo' : 'https://它下载运行后的网站.com'" />
              <button
                v-if="urls.length > 1"
                type="button"
                class="url-del"
                title="移除这个网址"
                @click="urls.splice(i, 1)"
              ><AppIcon name="x" :size="14" /></button>
            </div>
            <button type="button" class="url-add" @click="urls.push('')"><AppIcon name="plus" :size="14" /> 再加一个网址</button>
          </div>
          <label class="field">
            <span class="lbl">一句话目标</span>
            <textarea v-model="form.goal" rows="2" placeholder="例如：展示如何邀请一位队友加入工作区"></textarea>
          </label>

          <button type="button" class="advanced-toggle" @click="advanced = !advanced">
            <AppIcon :name="advanced ? 'chevronDown' : 'chevronLeft'" :size="14" />
            <span>高级选项</span>
          </button>
          <transition name="slide">
            <div v-if="advanced" class="advanced">
              <label class="field">
                <span class="lbl">登录态文件（可选，相对工程根）</span>
                <input v-model="authFile" placeholder="例如 .screenplay/auth.json，留空则录公开页面" />
              </label>
              <label class="chk">
                <input v-model="autoGenerate" type="checkbox" />
                <span>录制完成后自动生成成片</span>
              </label>
            </div>
          </transition>

          <p v-if="formError" class="form-error"><AppIcon name="alert" :size="14" /> {{ formError }}</p>

          <button type="submit" class="primary submit" :disabled="!canSubmit">
            <span v-if="submitting" class="dot-spin" />{{ submitting ? "提交中…" : "开始自动出片" }}
            <AppIcon v-if="!submitting" name="sparkles" :size="16" />
          </button>
        </form>
      </section>
    </main>

    <!-- runs still in flight, visible even if you left the run page -->
    <transition name="slide">
      <section v-if="activeJobs.length" class="running-panel">
        <div class="running-head">
          <span class="live-dot" />
          <h3>进行中的任务</h3>
          <span class="running-count mono">{{ activeJobs.length }} 个</span>
        </div>
        <div class="running-list">
          <button v-for="j in activeJobs" :key="j.id" class="running-row" @click="router.push({ name: 'run', params: { jobId: j.id } })">
            <span class="running-title">{{ j.title || j.slug || j.id }}</span>
            <span class="running-state">{{ jobLabel(j) }}</span>
            <span class="running-go">查看 ›</span>
          </button>
        </div>
      </section>
    </transition>

    <section class="library">
      <div class="lib-head">
        <h2>最近作品</h2>
        <div class="search">
          <AppIcon name="search" :size="15" />
          <input v-model="search" placeholder="搜索标题或 slug" />
        </div>
      </div>

      <div v-if="store.loading && !store.loaded" class="grid">
        <div v-for="n in 4" :key="n" class="v-card skeleton-card"><div class="skeleton thumb-skel" /><div class="skeleton line-skel" /></div>
      </div>

      <div v-else-if="store.error" class="empty-state">
        <AppIcon name="alert" :size="30" />
        <p>{{ store.error }}</p>
        <button class="ghost" @click="refreshVideos({ force: true })">重试</button>
      </div>

      <div v-else-if="!filtered.length" class="empty-state">
        <AppIcon name="film" :size="30" />
        <p>{{ search ? "没有匹配的作品" : "还没有作品，从上面开始第一条吧" }}</p>
      </div>

      <div v-else class="grid">
        <article v-for="v in filtered" :key="v.slug" class="v-card" @click="open(v)">
          <div class="thumb">
            <img v-if="v.segments.find((s) => s.thumb)?.thumb" :src="v.segments.find((s) => s.thumb).thumb" alt="" />
            <div v-else class="thumb-fallback"><AppIcon name="video" :size="26" /></div>
            <span class="status" :class="statusOf(v).kind">{{ statusOf(v).label }}</span>
            <button class="del" title="删除" @click.stop="remove(v)"><AppIcon name="trash" :size="14" /></button>
          </div>
          <div class="v-body">
            <h3>{{ v.title }}</h3>
            <p class="meta">
              <span class="mono">{{ v.slug }}</span>
              <span class="dot">·</span>
              <span>{{ v.segments.length }} 段</span>
              <span class="dot">·</span>
              <span>{{ v.segments.filter((s) => s.hasClip).length }} 段素材</span>
            </p>
            <p class="meta time">
              <template v-if="v.finishedAt">
                <AppIcon name="clock" :size="11" />
                <span>成片 {{ fmtRelative(v.finishedAt) }}</span>
              </template>
              <template v-else>
                <span>编辑于 {{ fmtRelative(v.updatedAt) }}</span>
              </template>
            </p>
          </div>
        </article>
      </div>
    </section>

    <AppModal :open="cfgOpen" @close="cfgOpen = false">
      <div class="dlg-head"><span class="dlg-icon"><AppIcon name="settings" :size="18" /></span><h3>补文案模型设置</h3></div>
      <p class="dlg-note">配置一个 OpenAI 兼容的视觉模型接口，AI 会看每段素材的画面自动起草口播文案。配置保存在本机 studio/config.json。</p>
      <label class="field"><span class="lbl">接口地址（Base URL）</span><input v-model="cfg.baseUrl" placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" /></label>
      <label class="field"><span class="lbl">API Key</span><input v-model="cfg.apiKey" type="password" :placeholder="cfg.hasKey ? `留空沿用已保存（${cfg.apiKeyMasked}）` : '必填'" /></label>
      <label class="field"><span class="lbl">模型名称</span><input v-model="cfg.model" placeholder="qwen-vl-max" /></label>
      <div class="dlg-actions">
        <button class="ghost" @click="cfgOpen = false">取消</button>
        <button class="primary" :disabled="cfgSaving" @click="saveConfig">保存</button>
      </div>
    </AppModal>
  </div>
</template>

<style scoped>
.studio { min-height: 100%; display: flex; flex-direction: column; background: var(--bg); }

/* topbar */
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 28px; background: var(--ink); color: var(--bg);
  position: sticky; top: 0; z-index: 20;
}
.brand { display: flex; align-items: center; gap: 9px; font-weight: 800; letter-spacing: 0.03em; font-size: 15px; }
.mark { display: flex; width: 26px; height: 26px; align-items: center; justify-content: center; border-radius: 8px; background: var(--accent); color: #fff; }
.brand .sub { margin-left: 10px; font-weight: 400; font-size: 12px; color: #a8a29e; letter-spacing: 0.1em; }
.head-actions { display: flex; gap: 10px; }
.head-actions button { display: flex; align-items: center; gap: 6px; }
.head-actions .ghost { background: transparent; border-color: var(--stage-line); color: var(--bg); }
.head-actions .ghost:hover { border-color: var(--accent); color: #fdba74; }

/* hero */
.hero-wrap { display: flex; justify-content: center; padding: 64px 24px 24px; }
.hero { width: min(680px, 100%); }
.eyebrow { margin: 0 0 16px; font-size: 12.5px; font-weight: 600; letter-spacing: 0.16em; color: var(--accent); text-transform: uppercase; }
.hero h1 { margin: 0 0 18px; font-size: clamp(30px, 4.6vw, 46px); line-height: 1.14; font-weight: 800; letter-spacing: -0.02em; }
.hero h1 span { color: var(--ink-3); }
.lead { margin: 0 0 30px; font-size: 15px; line-height: 1.75; color: var(--ink-2); max-width: 580px; }
.card {
  background: var(--card); border: 1px solid var(--line); border-radius: var(--radius-lg);
  padding: 24px; box-shadow: var(--shadow-2); display: flex; flex-direction: column; gap: 16px;
}
.field { display: flex; flex-direction: column; gap: 7px; }
.lbl { font-size: 12.5px; font-weight: 600; color: var(--ink-2); letter-spacing: 0.02em; }
.lbl-hint { margin-left: 8px; font-weight: 400; color: var(--ink-3); font-size: 11.5px; }
.url-row { display: flex; align-items: center; gap: 8px; }
.url-row + .url-row { margin-top: 7px; }
.url-idx {
  flex: none; width: 20px; height: 20px; line-height: 20px; text-align: center;
  font-size: 10.5px; border-radius: 6px; background: var(--accent-soft); color: var(--accent);
}
.url-del {
  flex: none; width: 28px; height: 28px; padding: 0; display: flex; align-items: center;
  justify-content: center; border-radius: 8px; color: var(--ink-3);
}
.url-del:hover { border-color: var(--bad); color: var(--bad); }
.url-add {
  align-self: flex-start; margin-top: 4px; padding: 5px 10px; font-size: 12px;
  display: flex; align-items: center; gap: 5px; border-style: dashed; color: var(--ink-2);
}
.url-add:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.advanced-toggle {
  align-self: flex-start; display: flex; align-items: center; gap: 6px;
  border: none; background: transparent; padding: 0; color: var(--ink-2); font-size: 13px;
}
.advanced-toggle:hover { color: var(--accent); box-shadow: none; }
.advanced { display: flex; flex-direction: column; gap: 14px; padding-top: 4px; }
.chk { display: flex; align-items: center; gap: 9px; font-size: 13.5px; color: var(--ink-2); cursor: pointer; }
.chk input { width: auto; }
.form-error { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 13px; color: var(--bad); }
.submit { display: flex; align-items: center; justify-content: center; gap: 9px; padding: 12px; font-size: 15px; font-weight: 650; margin-top: 2px; }
.dot-spin { width: 15px; height: 15px; border: 2px solid rgba(255,255,255,0.4); border-top-color: #fff; border-radius: 50%; animation: spin 0.8s linear infinite; }

/* running jobs */
.running-panel {
  width: min(1100px, 100%); margin: 0 auto; padding: 0 24px 4px;
}
.running-head { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
.running-head h3 { margin: 0; font-size: 14px; letter-spacing: 0.01em; }
.live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: pulse 1.2s infinite; flex: none; }
.running-count { margin-left: auto; font-size: 11.5px; color: var(--ink-3); }
.running-list { display: flex; flex-direction: column; gap: 7px; }
.running-row {
  display: flex; align-items: center; gap: 12px; width: 100%; text-align: left;
  padding: 11px 15px; border-radius: 11px; border: 1px solid var(--accent-line);
  background: var(--accent-soft); font-size: 13px; cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.1s;
}
.running-row:hover { border-color: var(--accent); box-shadow: var(--shadow-2); transform: translateY(-1px); }
.running-title { font-weight: 650; color: var(--ink); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.running-state { font-size: 12px; color: var(--accent); font-weight: 550; white-space: nowrap; }
.running-pct { font-size: 12px; color: var(--ink-2); min-width: 38px; text-align: right; }
.running-go { font-size: 12px; color: var(--ink-3); flex: none; white-space: nowrap; }

/* library */
.library { width: min(1100px, 100%); margin: 0 auto; padding: 30px 24px 80px; }
.lib-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; gap: 16px; }
.lib-head h2 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
.search { position: relative; display: flex; align-items: center; }
.search svg { position: absolute; left: 11px; color: var(--ink-3); }
.search input { width: 240px; padding-left: 34px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 18px; }
.v-card {
  background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
  overflow: hidden; cursor: pointer; box-shadow: var(--shadow-1);
  transition: box-shadow 0.18s, transform 0.18s var(--ease), border-color 0.18s;
}
.v-card:hover { box-shadow: var(--shadow-2); transform: translateY(-2px); border-color: #ddd6c9; }
.thumb { position: relative; aspect-ratio: 16 / 9; background: var(--stage); }
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb-fallback { display: flex; align-items: center; justify-content: center; height: 100%; color: #57534e; }
.status {
  position: absolute; left: 10px; bottom: 10px; font-size: 11px; font-weight: 600;
  padding: 3px 9px; border-radius: 20px; backdrop-filter: blur(4px);
}
.status.final { background: var(--ok-soft); color: var(--ok); }
.status.draft { background: rgba(253, 241, 234, 0.95); color: var(--accent); }
.status.running { background: rgba(28,25,23,0.8); color: #fdba74; animation: pulse 1.3s infinite; }
.status.empty { background: rgba(28,25,23,0.7); color: #d6d3d1; }
.del {
  position: absolute; right: 9px; top: 9px; width: 28px; height: 28px; padding: 0;
  display: flex; align-items: center; justify-content: center;
  border-radius: 8px; border: none; background: rgba(28,25,23,0.55); color: #e7e5e4;
  opacity: 0; transition: opacity 0.15s, background 0.15s, color 0.15s;
}
.v-card:hover .del { opacity: 1; }
.del:hover { background: var(--bad); color: #fff; box-shadow: none; }
.v-body { padding: 12px 14px 15px; }
.v-body h3 { margin: 0 0 6px; font-size: 14.5px; font-weight: 700; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { margin: 0; display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ink-3); }
.meta .dot { color: #d6d0c4; }
.meta.time { margin-top: 6px; gap: 5px; font-size: 11px; color: var(--ink-3); }

/* skeleton + empty */
.skeleton-card { cursor: default; box-shadow: none; }
.thumb-skel { aspect-ratio: 16 / 9; border-radius: 0; }
.line-skel { height: 14px; margin: 14px; width: 60%; }
.empty-state {
  display: flex; flex-direction: column; align-items: center; gap: 12px;
  padding: 60px 20px; color: var(--ink-3); text-align: center;
}
.empty-state p { margin: 0; font-size: 14px; }

/* dialog bits (shared look inside AppModal) */
.dlg-head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.dlg-icon { width: 38px; height: 38px; display: flex; align-items: center; justify-content: center; border-radius: 11px; background: var(--accent-soft); color: var(--accent); }
.dlg-head h3 { margin: 0; font-size: 16.5px; }
.dlg-note { margin: 0 0 18px; font-size: 12.5px; line-height: 1.7; color: var(--ink-2); }
.dlg-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }

@media (max-width: 640px) {
  .hero-wrap { padding: 40px 16px 16px; }
  .search input { width: 160px; }
  .brand .sub { display: none; }
  .head-actions button span { display: none; }
}
</style>
