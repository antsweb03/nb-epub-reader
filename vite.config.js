import { defineConfig } from "vite";
import { resolve, join } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { createTtsVitePlugin } from "./tools/tts-server.mjs";

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8"));
const banner = `/*! ${pkg.name} v${pkg.version} | (c) ${pkg.author} | ${pkg.license} License */`;

function freshDistPlugin() {
  return {
    name: "nb-fresh-dist",
    configureServer(server) {
      server.middlewares.use("/dist", (req, res, next) => {
        const cleanUrl = (req.url || "").split("?")[0].replace(/^\/+/, "");
        const filePath = resolve(__dirname, "dist", cleanUrl);
        if (!filePath.startsWith(resolve(__dirname, "dist")) || !existsSync(filePath)) {
          return next();
        }
        res.statusCode = 200;
        res.setHeader(
          "Content-Type",
          filePath.endsWith(".json") ? "application/json" : "application/javascript; charset=utf-8"
        );
        res.setHeader("Cache-Control", "no-store");
        res.end(readFileSync(filePath));
      });
    }
  };
}

export default defineConfig({
  plugins: [freshDistPlugin(), createTtsVitePlugin()],
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.js"),
      name: "NBEpubReader",
      formats: ["es", "iife"],
      fileName: (format) =>
        format === "es" ? "nb-epub-reader.js" : "nb-epub-reader.iife.js"
    },
    sourcemap: false,
    target: "es2022",
    minify: "esbuild",
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        banner,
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
    include: ["tests/**/*.test.js", "security-tests/security.test.js"]
  }
});
