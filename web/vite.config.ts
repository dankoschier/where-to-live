import { resolve } from "node:path";
import { defineConfig } from "vite";
import { CITIES } from "./src/cities";

// One page per city, from the list in src/cities/index.ts (/london/, /rio/). Each page boots the shared app
// (src/core/boot.ts) with its city config. The root page only sends visitors on to a city (src/root.ts).
const pages = {
  root: resolve(__dirname, "index.html"),
  ...Object.fromEntries(CITIES.map((c) => [c.id, resolve(__dirname, c.path, "index.html")])),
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
