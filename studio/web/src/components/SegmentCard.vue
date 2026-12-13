<script setup>
import { computed } from "vue";
import AppIcon from "./AppIcon.vue";
import { fmtDuration, estimateSeconds } from "../format.js";

const props = defineProps({
  seg: { type: Object, required: true },
  index: { type: Number, required: true },
  active: { type: Boolean, default: false },
  dragging: { type: Boolean, default: false },
  dropTarget: { type: Boolean, default: false },
});
const emit = defineEmits(["focus", "update:vo", "delete", "upload", "dragstart", "dragend", "drop", "dragover", "dragleave"]);

const estSec = computed(() => estimateSeconds(props.seg.vo));
const durSec = computed(() => (props.seg.clipInfo ? props.seg.clipInfo.frames / (props.seg.clipInfo.fps || 30) : 0));

function onFile(e) {
  const f = e.target.files?.[0];
  if (f) emit("upload", f);
  e.target.value = "";
}
</script>

<template>
  <div
    class="seg"
    :class="{ active, dragging, 'drop-target': dropTarget }"
    :data-id="seg.id"
    @click="emit('focus')"
    @dragover.prevent="emit('dragover')"
    @dragleave="emit('dragleave')"
    @drop.prevent="emit('drop', $event)"
  >
    <div class="seg-head">
      <span
        class="drag"
        title="拖拽排序"
        draggable="true"
        @click.stop
        @dragstart="emit('dragstart', $event)"
        @dragend="emit('dragend')"
      ><AppIcon name="menu" :size="15" /></span>
      <span class="seg-id mono">{{ seg.id }}</span>
      <span class="seg-label" v-if="seg.label">{{ seg.label }}</span>
      <div class="grow" />
      <button class="mini ghost" title="删除此段" @click.stop="emit('delete')"><AppIcon name="trash" :size="14" /></button>
    </div>

    <div class="seg-body">
      <div class="thumb" :class="{ empty: !seg.thumb }">
        <img v-if="seg.thumb" :src="seg.thumb" alt="" />
        <template v-else>
          <span class="thumb-plus">＋</span>
          <span class="thumb-hint">拖入 mp4</span>
        </template>
        <span v-if="seg.hasClip && seg.clipInfo" class="dur mono">{{ fmtDuration(seg.clipInfo) }}</span>
      </div>

      <div class="seg-main">
        <textarea
          :value="seg.vo"
          placeholder="这一段口播文案（留空可点「AI 补文案」）"
          @focus="emit('focus')"
          @input="emit('update:vo', $event.target.value)"
        />
        <div class="clip-row">
          <template v-if="seg.hasClip">
            <span class="clip-ok"><AppIcon name="check" :size="13" /> 已上传
              <span v-if="seg.clipInfo" class="mono">{{ seg.clipInfo.width }}×{{ seg.clipInfo.height }}</span>
            </span>
            <span v-if="durSec" class="clip-dur mono">片段 {{ durSec.toFixed(1) }}s</span>
          </template>
          <span v-else class="clip-missing"><AppIcon name="alert" :size="13" /> 未上传录屏</span>

          <span class="est mono" :class="{ over: durSec && estSec > durSec }">
            <AppIcon name="clock" :size="12" /> 约 {{ estSec.toFixed(1) }}s
          </span>

          <div class="grow" />
          <label class="btn">
            <AppIcon name="upload" :size="13" /> {{ seg.hasClip ? "替换" : "选择 mp4" }}
            <input type="file" accept="video/mp4" @change="onFile" />
          </label>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.seg {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 13px 15px;
  margin-bottom: 11px;
  box-shadow: var(--shadow-1);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s, opacity 0.15s, transform 0.12s;
}
.seg:hover { box-shadow: var(--shadow-2); border-color: #ddd6c9; }
.seg.active { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.seg.dragging { opacity: 0.4; }
.seg.drop-target { border-color: var(--accent); border-style: dashed; background: var(--accent-soft); }

.seg-head { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
.drag { cursor: grab; color: var(--ink-3); display: flex; align-items: center; padding: 2px 3px; border-radius: 5px; }
.drag:hover { color: var(--accent); background: var(--accent-soft); }
.drag:active { cursor: grabbing; }
.seg-id { font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; color: var(--accent); background: var(--accent-soft); padding: 2px 8px; border-radius: 7px; }
.seg-label { font-size: 12px; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
.grow { flex: 1; }
button.mini { padding: 4px 7px; display: flex; align-items: center; }

.seg-body { display: flex; gap: 13px; align-items: flex-start; }
.thumb {
  width: 132px; height: 74px; flex: none; position: relative;
  border-radius: 9px; overflow: hidden; background: var(--stage); border: 1px solid var(--line-soft);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
}
.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thumb.empty { background: repeating-linear-gradient(45deg, #2a2521, #2a2521 8px, #241f1c 8px, #241f1c 16px); color: #78716c; }
.thumb-plus { font-size: 20px; line-height: 1; color: #a8a29e; }
.thumb-hint { font-size: 10.5px; color: #78716c; }
.dur { position: absolute; right: 5px; bottom: 5px; background: rgba(28,25,23,0.78); color: #faf8f3; font-size: 10px; padding: 1px 6px; border-radius: 5px; }

.seg-main { flex: 1; min-width: 0; }
textarea { width: 100%; min-height: 60px; font-size: 14px; padding: 9px 12px; }
.clip-row { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 12px; color: var(--ink-2); flex-wrap: wrap; }
.clip-ok { display: inline-flex; align-items: center; gap: 4px; color: var(--ok); }
.clip-dur { color: var(--ink-3); }
.clip-missing { display: inline-flex; align-items: center; gap: 4px; color: var(--accent); font-weight: 550; }
.est { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-3); }
.est.over { color: var(--bad); }
.btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--line); border-radius: 8px; padding: 4px 11px;
  cursor: pointer; background: var(--card); font-size: 12px; font-weight: 500;
  transition: border-color 0.15s, color 0.15s;
}
.btn:hover { border-color: var(--accent); color: var(--accent); }
.btn input[type="file"] { display: none; }

@media (max-width: 560px) {
  .seg-body { flex-direction: column; }
  .thumb { width: 100%; height: 130px; }
}
</style>
