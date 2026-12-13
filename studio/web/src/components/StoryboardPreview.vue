<script setup>
import { ref, computed, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import { fmtDuration } from "../format.js";

const props = defineProps({
  slug: { type: String, required: true },
  segments: { type: Array, required: true },
  activeId: { type: String, default: null },
  result: { type: Object, default: null },
});
const emit = defineEmits(["select"]);

const showFinal = ref(false);
const videoEl = ref(null);
const muted = ref(true);
const playing = ref(false);

const active = computed(() => props.segments.find((s) => s.id === props.activeId) || props.segments[0] || null);
const activeIndex = computed(() => props.segments.findIndex((s) => s.id === active.value?.id));

const clipUrl = computed(() => {
  const s = active.value;
  if (!s || !s.hasClip) return "";
  return `/media/clip/${props.slug}/${s.id}.mp4?v=${s.clipVersion || 0}`;
});

// The real render wraps clips in a browser frame + karaoke caption. This is an
// approximation for the editing stage, not a promise of exact fidelity.
const captionText = computed(() => (active.value?.vo || "").slice(0, 42));

watch(clipUrl, () => {
  playing.value = false;
});

function togglePlay() {
  const v = videoEl.value;
  if (!v) return;
  if (v.paused) v.play();
  else v.pause();
}
function onPlay() {
  playing.value = true;
}
function onPause() {
  playing.value = false;
}
function onMuted() {
  muted.value = videoEl.value?.muted ?? true;
}

const finalUrl = computed(() => props.result?.url || "");
const finalPoster = computed(() => props.result?.poster || "");
</script>

<template>
  <div class="preview-stage">
    <div class="stage-head">
      <div class="seg-title">
        <span v-if="active" class="cur mono">{{ active.id }}</span>
        <span class="pos">{{ activeIndex + 1 }} / {{ segments.length }}</span>
      </div>
      <div class="seg-tabs">
        <button :class="{ on: !showFinal }" @click="showFinal = false">故事板</button>
        <button v-if="result" :class="{ on: showFinal }" @click="showFinal = true">成片</button>
      </div>
    </div>

    <div class="device">
      <div class="device-notch" />
      <div class="device-screen">
        <template v-if="showFinal && finalUrl">
          <video :src="finalUrl" :poster="finalPoster" controls class="final-video" />
        </template>
        <template v-else>
          <video
            v-if="clipUrl"
            ref="videoEl"
            :key="clipUrl"
            :src="clipUrl"
            muted
            playsinline
            loop
            preload="metadata"
            class="clip-video"
            @play="onPlay"
            @pause="onPause"
            @volumechange="onMuted"
          />
          <div v-else class="clip-empty">
            <AppIcon name="video" :size="34" />
            <p>{{ active ? "这一段还没上传录屏" : "还没有段落" }}</p>
          </div>

          <div v-if="captionText" class="caption-overlay">
            <span>{{ captionText }}</span>
          </div>

          <button v-if="clipUrl" class="play-btn" :class="{ active: playing }" @click="togglePlay">
            <AppIcon :name="playing ? 'pause' : 'play'" :size="20" />
          </button>
        </template>
      </div>
    </div>

    <div class="filmstrip">
      <button
        v-for="(s, i) in segments"
        :key="s.id"
        class="strip-cell"
        :class="{ active: s.id === active?.id, missing: !s.hasClip }"
        :title="`${s.id}${s.label ? ' · ' + s.label : ''}`"
        @click="emit('select', s.id)"
      >
        <img v-if="s.thumb" :src="s.thumb" alt="" />
        <span v-else class="strip-num mono">{{ i + 1 }}</span>
        <span class="strip-idx mono">{{ s.id }}</span>
      </button>
      <div v-if="!segments.length" class="strip-empty">分镜会出现在这里</div>
    </div>

    <p class="stage-note">示意预览 · 真实渲染由 Remotion 完成</p>
  </div>
</template>

<style scoped>
.preview-stage {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--stage);
  border-left: 1px solid var(--stage-line);
  padding: 16px 16px 14px;
  gap: 12px;
  overflow: hidden;
}
.stage-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.seg-title { display: flex; align-items: baseline; gap: 9px; }
.cur { font-size: 13px; font-weight: 700; color: #fdba74; }
.pos { font-size: 11.5px; color: var(--stage-ink-2); }
.seg-tabs { display: flex; background: #1a1613; border-radius: 8px; padding: 2px; }
.seg-tabs button { background: transparent; border: none; color: var(--stage-ink-2); font-size: 12px; padding: 4px 11px; border-radius: 6px; }
.seg-tabs button.on { background: var(--stage-2); color: var(--stage-ink); }
.seg-tabs button:hover { box-shadow: none; color: var(--stage-ink); }

.device {
  flex: 1;
  min-height: 0;
  margin: 0 auto;
  width: 100%;
  max-width: 300px;
  background: #0c0a09;
  border-radius: 26px;
  padding: 10px;
  border: 1px solid var(--stage-line);
  box-shadow: 0 24px 60px -30px rgba(0, 0, 0, 0.9);
  position: relative;
  display: flex;
}
.device-notch { position: absolute; top: 15px; left: 50%; transform: translateX(-50%); width: 62px; height: 5px; border-radius: 3px; background: #292524; z-index: 3; }
.device-screen { flex: 1; border-radius: 18px; overflow: hidden; background: #171412; position: relative; aspect-ratio: 9 / 16; display: flex; }
.clip-video, .final-video { width: 100%; height: 100%; object-fit: cover; display: block; }
.final-video { object-fit: contain; background: #000; }
.clip-empty { margin: auto; display: flex; flex-direction: column; align-items: center; gap: 10px; color: #57534e; }
.clip-empty p { margin: 0; font-size: 12px; }

.caption-overlay {
  position: absolute; left: 10px; right: 10px; bottom: 46px;
  display: flex; justify-content: center; pointer-events: none;
}
.caption-overlay span {
  background: rgba(28, 25, 23, 0.82); border: 1px solid #44403c; border-radius: 11px;
  padding: 7px 13px; font-size: 12.5px; line-height: 1.45; color: #faf8f3; text-align: center;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5); backdrop-filter: blur(2px);
}
.play-btn {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 52px; height: 52px; border-radius: 50%; padding: 0;
  display: flex; align-items: center; justify-content: center;
  background: rgba(28, 25, 23, 0.6); border: 1px solid rgba(255, 255, 255, 0.25); color: #fff;
  opacity: 0; transition: opacity 0.18s, background 0.18s;
  backdrop-filter: blur(3px);
}
.device:hover .play-btn, .play-btn.active { opacity: 1; }
.play-btn:hover { background: rgba(194, 65, 12, 0.85); box-shadow: none; }

.filmstrip { display: flex; gap: 7px; overflow-x: auto; padding-bottom: 2px; flex: none; }
.strip-cell {
  position: relative; flex: none; width: 58px; height: 40px; padding: 0;
  border-radius: 7px; overflow: hidden; border: 1.5px solid var(--stage-line);
  background: #221e1b; transition: border-color 0.15s, transform 0.15s;
}
.strip-cell img { width: 100%; height: 100%; object-fit: cover; display: block; }
.strip-cell.missing { background: repeating-linear-gradient(45deg, #221e1b, #221e1b 6px, #1a1613 6px, #1a1613 12px); }
.strip-cell.active { border-color: var(--accent); transform: translateY(-2px); }
.strip-cell:hover { border-color: #57534e; box-shadow: none; }
.strip-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #78716c; font-size: 12px; }
.strip-idx { position: absolute; left: 3px; bottom: 1px; font-size: 8.5px; color: #e7e5e4; background: rgba(0,0,0,0.5); padding: 0 3px; border-radius: 3px; }
.strip-empty { display: flex; align-items: center; padding: 0 8px; font-size: 11.5px; color: var(--stage-ink-2); }
.stage-note { margin: 0; text-align: center; font-size: 10.5px; color: #57534e; flex: none; }
</style>
