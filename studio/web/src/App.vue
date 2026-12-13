<script setup>
import { toasts, confirmState, resolveConfirm } from "./store.js";
import ToastHost from "./components/ToastHost.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
</script>

<template>
  <router-view v-slot="{ Component }">
    <transition name="fade" mode="out-in">
      <component :is="Component" />
    </transition>
  </router-view>
  <ToastHost :toasts="toasts" />
  <ConfirmDialog
    :open="confirmState.open"
    :title="confirmState.title"
    :message="confirmState.message"
    :ok-text="confirmState.okText"
    :danger="confirmState.danger"
    @resolve="resolveConfirm"
  />
</template>
