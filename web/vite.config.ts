import { resolve } from "node:path";
import { defineConfig } from "vite";

// One page per city. Each page boots the shared app (src/core/boot.ts) with its city config.
// London stays at the site root so its URL never changes. Add a city to the build once its data
// is published (web/public/data/<city>/), e.g. rio: resolve(__dirname, "rio/index.html").
const pages = {
  london: resolve(__dirname, "index.html"),
};

export default defineConfig({
  // relative asset paths so the built site works from any folder or static host
  base: "./",
  build: {
    // MapLibre alone is ~1 MB; it is one dependency, not something to split
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: pages },
  },
});
