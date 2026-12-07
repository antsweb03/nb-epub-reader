#!/usr/bin/env node
/**
 * Post-build script:
 * 1. Emits versioned copies of built bundles (nb-epub-reader-v<version>.js / .iife.js).
 * 2. Computes SHA-384 Subresource Integrity (SRI) hashes for all dist artifacts
 *    and writes dist/sri-manifest.json.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = String(pkg.version || "1.0.0").replace(/[^0-9A-Za-z._-]/g, "");
const distDir = join(root, "dist");

const pairs = [
  ["nb-epub-reader.js", `nb-epub-reader-v${version}.js`],
  ["nb-epub-reader.iife.js", `nb-epub-reader-v${version}.iife.js`]
];

const manifest = {
  version,
  algorithm: "sha384",
  files: {}
};

for (const [base, versioned] of pairs) {
  const srcPath = join(distDir, base);
  if (!existsSync(srcPath)) continue;
  const dstPath = join(distDir, versioned);
  copyFileSync(srcPath, dstPath);

  const buf = readFileSync(srcPath);
  const hash = "sha384-" + createHash("sha384").update(buf).digest("base64");
  manifest.files[base] = { integrity: hash, bytes: buf.length };
  manifest.files[versioned] = { integrity: hash, bytes: buf.length };
}

writeFileSync(
  join(distDir, "sri-manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
  "utf8"
);

console.log("Generated versioned bundles and dist/sri-manifest.json for v" + version);

