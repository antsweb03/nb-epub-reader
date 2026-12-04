import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.js"),
      name: "NBEpubReader",
      formats: ["es", "iife"],
      fileName: (format) =>
        format === "es" ? "nb-epub-reader.js" : "nb-epub-reader.iife.js"
    },
    sourcemap: true,
    target: "es2022",
    minify: "esbuild",
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        assetFileNames: "nb-epub-reader.[ext]"
      }
    }
  },
  server: {
    open: "/demo/index.html",
    port: 5173,
    strictPort: true
  },
  preview: {
    open: "/demo/index.html",
    port: 4173
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.js"]
  }
});
