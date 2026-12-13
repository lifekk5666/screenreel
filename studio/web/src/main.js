import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import App from "./App.vue";
import StudioView from "./views/StudioView.vue";
import EditorView from "./views/EditorView.vue";
import RunView from "./views/RunView.vue";
import "./styles/base.css";

const router = createRouter({
  history: createWebHistory("/"),
  routes: [
    { path: "/", name: "studio", component: StudioView },
    { path: "/v/:slug", name: "editor", component: EditorView, props: true },
    { path: "/run/:jobId", name: "run", component: RunView, props: true },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
  scrollBehavior: () => ({ top: 0 }),
});

createApp(App).use(router).mount("#app");
