import { resolve } from "node:path";
import { defineConfig } from "vite";
import { CITIES } from "./src/cities";

// One page per city, from the list in src/cities/index.ts. Each page boots the shared app (src/core/boot.ts)
// with its city config. London stays at the site root so its URL never changes; other cities get a folder (/rio/).
const pages = Object.fromEntries(CITIES.map((c) => [c.id, resolve(__dirname, c.path, "index.html")]));

export default defineConfig({
  // relative asset paths so the built site works from any folder or static host
  base: "./",
  build: {
    // MapLibre alone is ~1 MB; it is one dependency, not something to split
    chunkSizeWarningLimit: 1500,
    rollupOptions: { input: pages },
  },
});
