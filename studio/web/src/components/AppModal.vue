<script setup>
import { watch, onBeforeUnmount } from "vue";

const props = defineProps({
  open: Boolean,
  width: { type: String, default: "520px" },
});
const emit = defineEmits(["close"]);

function onKey(e) {
  if (e.key === "Escape") emit("close");
}
watch(
  () => props.open,
  (v) => {
    if (v) window.addEventListener("keydown", onKey);
    else window.removeEventListener("keydown", onKey);
  }
);
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <transition name="fade">
    <div v-if="open" class="backdrop" @click.self="emit('close')">
      <div class="dialog" :style="{ width: `min(${width}, 92vw)` }" role="dialog" aria-modal="true">
        <slot />
      </div>
    </div>
  </transition>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 190;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(28, 25, 23, 0.4);
  backdrop-filter: blur(4px);
  padding: 20px;
}
.dialog {
  max-height: 90vh;
  overflow-y: auto;
  background: var(--card);
  border-radius: 18px;
  padding: 26px 28px;
  box-shadow: var(--shadow-3);
  animation: dlgIn 0.2s var(--ease);
}
@keyframes dlgIn { from { opacity: 0; transform: translateY(10px) scale(0.975); } to { opacity: 1; transform: none; } }
</style>
