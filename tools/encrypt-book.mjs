#!/usr/bin/env node
/**
 * Encrypt an EPUB into NB-EPUB-Reader protected format (.nbe).
 *
 * Usage:
 *   node tools/encrypt-book.mjs path/to/book.epub
 *   node tools/encrypt-book.mjs path/to/book.epub --out path/to/book.nbe
 *
 * Prints the per-book key (hex + base64url). Store the key with the book
 * record on netbook.lk and pass it only to allowed readers.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, basename, dirname, join } from "node:path";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const MAGIC = new TextEncoder().encode("NBE1");

const args = process.argv.slice(2);
if (!args.length || args.includes("-h") || args.includes("--help")) {
  console.log(`Usage: node tools/encrypt-book.mjs <book.epub> [--out book.nbe]

Creates an encrypted .nbe file and prints the key.
`);
  process.exit(args.length ? 0 : 1);
}

const inPath = resolve(args[0]);
let outPath = null;
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--out") outPath = resolve(args[++i]);
}
if (!outPath) {
  const base = basename(inPath).replace(/\.epub$/i, "");
  outPath = join(dirname(inPath), base + ".nbe");
}

const epub = new Uint8Array(readFileSync(inPath));
const key = webcrypto.getRandomValues(new Uint8Array(32));
const iv = webcrypto.getRandomValues(new Uint8Array(12));
const cryptoKey = await webcrypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt"]);
const cipher = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, epub));
const out = new Uint8Array(4 + 12 + cipher.length);
out.set(MAGIC, 0);
out.set(iv, 4);
out.set(cipher, 16);
writeFileSync(outPath, out);

const hex = [...key].map((b) => b.toString(16).padStart(2, "0")).join("");
let b64 = Buffer.from(key).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

console.log("Wrote:", outPath);
console.log("Key (hex):", hex);
console.log("Key (base64url):", b64);
console.log("");
console.log("Keep this key private. Pass it to the reader only for allowed users.");
