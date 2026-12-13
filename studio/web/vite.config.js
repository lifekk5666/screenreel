import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const BACKEND = process.env.SCREENREEL_API || "http://127.0.0.1:5188";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [vue()],
  base: "/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    port: 5189,
    proxy: {
      "/api": { target: BACKEND, changeOrigin: true },
      "/media": { target: BACKEND, changeOrigin: true },
    },
  },
});
