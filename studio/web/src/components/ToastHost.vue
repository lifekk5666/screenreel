<script setup>
defineProps({ toasts: { type: Array, required: true } });
</script>

<template>
  <div class="toast-host" aria-live="polite">
    <transition-group name="toast">
      <div v-for="t in toasts" :key="t.id" class="toast" :class="{ error: t.isErr }">
        <span class="toast-icon">{{ t.isErr ? "✕" : "✓" }}</span>
        <span class="toast-msg">{{ t.message }}</span>
      </div>
    </transition-group>
  </div>
</template>

<style scoped>
.toast-host {
  position: fixed;
  bottom: 26px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: 10px;
  z-index: 200;
  pointer-events: none;
}
.toast {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 78vw;
  padding: 10px 16px 10px 10px;
  border-radius: 12px;
  background: var(--ink);
  color: var(--bg);
  font-size: 13.5px;
  box-shadow: var(--shadow-3);
}
.toast.error { background: #3f1210; }
.toast-icon {
  width: 22px;
  height: 22px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: #4ade80;
  font-size: 12px;
  font-weight: 700;
}
.toast.error .toast-icon { color: #fca5a5; }
.toast-msg { line-height: 1.5; }
.toast-enter-active { transition: opacity 0.22s, transform 0.24s var(--ease); }
.toast-leave-active { transition: opacity 0.18s, transform 0.18s ease; position: absolute; }
.toast-enter-from { opacity: 0; transform: translateY(10px); }
.toast-leave-to { opacity: 0; transform: translateY(-6px) scale(0.96); }
.toast-move { transition: transform 0.24s var(--ease); }
</style>
