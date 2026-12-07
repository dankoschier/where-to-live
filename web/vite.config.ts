import { resolve } from "node:path";
import { defineConfig } from "vite";

// One page per city. Each page boots the shared app (src/core/boot.ts) with its city config.
// London stays at the site root so its URL never changes; other cities get a folder (/rio/).
// Add a city here once its data is published (web/public/data/<city>/).
const pages = {
  london: resolve(__dirname, "index.html"),
  rio: resolve(__dirname, "rio/index.html"),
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
