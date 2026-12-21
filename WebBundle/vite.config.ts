import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: path.resolve(__dirname, "../CompanionKit/Resources/SimpleIntelligentUI"),
    emptyOutDir: true,
    sourcemap: false,
    target: ["safari17"],
    rollupOptions: {
      input: path.resolve(__dirname, "host.html"),
      output: {
        entryFileNames: "assets/host.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
});
