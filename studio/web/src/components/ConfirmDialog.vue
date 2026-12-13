<script setup>
import { computed } from "vue";

const props = defineProps({
  open: Boolean,
  title: String,
  message: String,
  okText: { type: String, default: "确定" },
  danger: { type: Boolean, default: true },
});
const emit = defineEmits(["resolve"]);

const icon = computed(() => (props.danger ? "!" : "?"));
</script>

<template>
  <transition name="fade">
    <div v-if="open" class="backdrop" @click.self="emit('resolve', false)">
      <div class="dialog" role="dialog" aria-modal="true">
        <div class="dlg-head">
          <span class="dlg-icon" :class="{ danger }">{{ icon }}</span>
          <h3>{{ title }}</h3>
        </div>
        <p class="dlg-note">{{ message }}</p>
        <div class="dlg-actions">
          <button class="ghost" @click="emit('resolve', false)">取消</button>
          <button :class="danger ? 'danger' : 'primary'" @click="emit('resolve', true)">{{ okText }}</button>
        </div>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 210;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(28, 25, 23, 0.42);
  backdrop-filter: blur(4px);
}
.dialog {
  width: min(520px, 92vw);
  background: var(--card);
  border-radius: 18px;
  padding: 26px 28px;
  box-shadow: var(--shadow-3);
  animation: dlgIn 0.2s var(--ease);
}
@keyframes dlgIn { from { opacity: 0; transform: translateY(10px) scale(0.975); } to { opacity: 1; transform: none; } }
.dlg-head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.dlg-icon {
  width: 38px; height: 38px; flex: none;
  display: flex; align-items: center; justify-content: center;
  border-radius: 11px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 18px; font-weight: 700;
}
.dlg-icon.danger { background: var(--bad-soft); color: var(--bad); }
.dlg-head h3 { margin: 0; font-size: 16.5px; }
.dlg-note { margin: 0 0 20px; font-size: 13px; line-height: 1.7; color: var(--ink-2); }
.dlg-actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
