import { defineConfig } from "vite";

export default defineConfig({
  // relative asset paths so the built site works from any folder or static host
  base: "./",
  // MapLibre alone is ~1 MB; it is one dependency, not something to split
  build: { chunkSizeWarningLimit: 1500 },
});
