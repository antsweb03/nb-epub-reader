/**
 * Hardened ZIP extraction & EPUB structural validation.
 * Enforces zip-bomb limits (file size, entry count, uncompressed size, compression ratio),
 * blocks path traversal, validates mimetype / container.xml / OPF, and blocks XXE/entity expansion.
 */

export class UErr extends Error {
  constructor(message) {
    super(message);
    this.name = "UErr";
  }
}

export const DEFAULT_LIMITS = Object.freeze({
  file: 50 << 20,              // 50 MB max EPUB archive size
  plain: 100 << 20,            // 100 MB max total uncompressed bytes read
  entries: 5000,               // max ZIP entries
  maxRatio: 100,               // max uncompressed/compressed ratio (for entries >= 1024 B)
  chapterBytes: 5 << 20,       // 5 MB max single XHTML/XML chapter
  totalChapterBytes: 20 << 20, // 20 MB cumulative max parsed XHTML/XML across all spine items
  spine: 2000,                 // max spine items
  pages: 5000,                 // max generated pages
  media: 15 << 20,             // 15 MB max single image/audio asset
  mediaTotal: 100 << 20,       // 100 MB max total media bytes
  maxImagePixels: 25_000_000,  // 25 MP max decoded image dimensions (e.g. 5000x5000)
  text: 100000,                // max chars per translation block
  html: 300000,                // max HTML chars per page
  spans: 2000,
  nodes: 20000,                // max DOM nodes per page
  maxDepth: 64,                // max HTML/XML recursion depth
  langs: 40
});

const dec = new TextDecoder("utf-8");
const u16 = (d, o) => d.getUint16(o, true);
const u32 = (d, o) => d.getUint32(o, true);

/**
 * Merge user-supplied limits with defaults while keeping positive finite numbers.
 */
export function resolveLimits(custom) {
  const lim = { ...DEFAULT_LIMITS };
  if (custom && typeof custom === "object") {
    for (const k of Object.keys(DEFAULT_LIMITS)) {
      const v = Number(custom[k]);
      if (Number.isFinite(v) && v > 0) lim[k] = Math.trunc(v);
    }
  }
  return lim;
}

/**
 * Reject path traversal, absolute paths, backslashes, drive letters, and control chars.
 */
export function validateZipEntryPath(rawName) {
  const name = String(rawName || "");
  if (!name || name.length > 1024) {
    throw new UErr("This EPUB contains an invalid file path.");
  }
  if (/[\u0000-\u001F\u007F]/.test(name) || name.includes("\\")) {
    throw new UErr("This EPUB contains an invalid file path.");
  }
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
    throw new UErr("This EPUB contains an invalid file path.");
  }
  const segments = name.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === ".") {
      throw new UErr("This EPUB contains an invalid file path.");
    }
  }
  return name;
}

/**
 * Resolve a relative href inside an EPUB archive and ensure it cannot traverse outside.
 */
export function resolveArchivePath(base, href) {
  const raw = String(href || "").trim();
  if (!raw || raw.includes("\\") || /[\u0000-\u001F\u007F]/.test(raw)) return "";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith("/")) return "";
  try {
    const resolved = decodeURIComponent(new URL(raw, "http://z/" + base).pathname.slice(1));
    // Verify the resolved path is clean and had no out-of-root escape
    const baseParts = base.split("/").slice(0, -1);
    const relParts = raw.split("/");
    let depth = baseParts.length;
    for (const part of relParts) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        depth -= 1;
        if (depth < 0) return "";
      } else {
        depth += 1;
      }
    }
    validateZipEntryPath(resolved);
    return resolved;
  } catch {
    return "";
  }
}

/**
 * Reject XXE / external DOCTYPE / internal entity expansion payloads before XML parsing.
 */
export function assertSafeXml(src) {
  const s = String(src || "").replace(/^\uFEFF/, "");
  if (/<!\s*ENTITY\b/i.test(s)) {
    throw new UErr("This EPUB contains disallowed XML entities.");
  }
  if (/<!\s*DOCTYPE\b[^>]*\b(?:SYSTEM|PUBLIC)\b/i.test(s)) {
    throw new UErr("This EPUB contains disallowed external XML references.");
  }
  return s;
}

/**
 * Parse XML safely with XXE/entity rejection and parsererror check.
 */
export function parseSafeXml(src) {
  const clean = assertSafeXml(src);
  const doc = new DOMParser().parseFromString(clean, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new UErr("This EPUB contains malformed XML.");
  }
  return doc;
}

/**
 * Decompress raw DEFLATE bytes with strict uncompressed size and compression ratio caps.
 */
export async function inflateRaw(bytes, cap, maxRatio = DEFAULT_LIMITS.maxRatio) {
  const rd = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const parts = [];
  let n = 0;
  const compressedSize = Math.max(1, bytes.length);
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.length;
    if (n > cap) {
      try { await rd.cancel(); } catch {}
      throw new UErr("This book is too large to open.");
    }
    if (n >= 1024 && n / compressedSize > maxRatio) {
      try { await rd.cancel(); } catch {}
      throw new UErr("This EPUB exceeds safe compression limits.");
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Open a ZIP buffer with strict bounds, entry count, path traversal, size, and ratio enforcement.
 */
export function unzip(buf, limits = DEFAULT_LIMITS) {
  const lim = resolveLimits(limits);
  if (!(buf instanceof ArrayBuffer) && !ArrayBuffer.isView(buf)) {
    throw new UErr("This is not a valid EPUB file.");
  }
  const b = buf instanceof Uint8Array ? buf : ArrayBuffer.isView(buf)
    ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    : new Uint8Array(buf);
  if (b.byteLength < 22) throw new UErr("This is not a valid EPUB file.");
  if (b.byteLength > lim.file) throw new UErr("This file is too large to open.");

  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (u32(d, i) === 0x06054b50) {
      e = i;
      break;
    }
  }
  if (e < 0) throw new UErr("This is not a valid EPUB file.");

  const n = u16(d, e + 10);
  const nDisk = u16(d, e + 8);
  const cdSize = u32(d, e + 12);
  let p = u32(d, e + 16);

  if (n === 0xffff || nDisk === 0xffff || p === 0xffffffff || cdSize === 0xffffffff) {
    throw new UErr("ZIP64 EPUB files are not supported.");
  }
  if (n > lim.entries) {
    throw new UErr("This EPUB contains too many files to open safely.");
  }
  if (p > b.length || p + cdSize > b.length) {
    throw new UErr("The EPUB file is damaged.");
  }

  const map = new Map();
  let declaredTotal = 0;

  for (let i = 0; i < n; i++) {
    if (p + 46 > b.length || u32(d, p) !== 0x02014b50) {
      throw new UErr("The EPUB file is damaged.");
    }
    const m = u16(d, p + 10);
    const cs = u32(d, p + 20);
    const us = u32(d, p + 24);
    const nl = u16(d, p + 28);
    const xl = u16(d, p + 30);
    const cl = u16(d, p + 32);
    const lo = u32(d, p + 42);

    if (p + 46 + nl + xl + cl > b.length) {
      throw new UErr("The EPUB file is damaged.");
    }
    const rawName = dec.decode(b.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;

    // Validate EVERY entry path (including directories) for traversal
    const cleanName = rawName.endsWith("/") ? rawName.slice(0, -1) : rawName;
    if (cleanName) validateZipEntryPath(cleanName);
    if (rawName.endsWith("/")) continue;

    if (us > lim.plain || (declaredTotal += us) > lim.plain) {
      throw new UErr("This book is too large to open.");
    }
    if (us >= 1024 && cs > 0 && us / cs > lim.maxRatio) {
      throw new UErr("This EPUB exceeds safe compression limits.");
    }
    if (lo + 30 > b.length) {
      throw new UErr("The EPUB file is damaged.");
    }
    map.set(rawName, { m, cs, us, lo });
  }

  let total = 0;
  return {
    has: (k) => map.has(k),
    entryCount: map.size,
    async read(k, maxEntryBytes) {
      const f = map.get(k);
      if (!f) return null;
      const entryCap = maxEntryBytes != null ? Math.min(maxEntryBytes, lim.plain - total) : lim.plain - total;
      if (f.us > lim.plain || total + f.us > lim.plain || (maxEntryBytes != null && f.us > maxEntryBytes)) {
        throw new UErr("This book is too large to open.");
      }
      if (f.lo + 30 > b.length || u32(d, f.lo) !== 0x04034b50) {
        throw new UErr("The EPUB file is damaged.");
      }
      const lnl = u16(d, f.lo + 26);
      const lxl = u16(d, f.lo + 28);
      const s = f.lo + 30 + lnl + lxl;
      if (s > b.length || s + f.cs > b.length) {
        throw new UErr("The EPUB file is damaged.");
      }
      const raw = b.subarray(s, s + f.cs);
      let out;
      if (f.m === 0) {
        if (f.cs !== f.us || raw.length > entryCap) throw new UErr("This book is too large to open.");
        out = raw;
      } else if (f.m === 8) {
        out = await inflateRaw(raw, entryCap, lim.maxRatio);
      } else {
        throw new UErr("This EPUB uses an unsupported compression method.");
      }
      if (out.length >= 1024 && f.cs > 0 && out.length / f.cs > lim.maxRatio) {
        throw new UErr("This EPUB exceeds safe compression limits.");
      }
      if ((total += out.length) > lim.plain) {
        throw new UErr("This book is too large to open.");
      }
      return out;
    }
  };
}

function byLocalTag(doc, name) {
  const ns = doc.getElementsByTagNameNS("*", name);
  if (ns && ns.length) return ns;
  return doc.getElementsByTagName(name);
}

/**
 * Validate EPUB mimetype, META-INF/container.xml, and OPF root structure.
 */
export async function validateEpubStructure(zip) {
  const mimeBytes = await zip.read("mimetype", 256);
  if (!mimeBytes) {
    throw new UErr("This is not a valid EPUB file (missing mimetype).");
  }
  const mime = dec.decode(mimeBytes).trim();
  if (mime !== "application/epub+zip") {
    throw new UErr("This is not a valid EPUB file (invalid mimetype).");
  }

  const contBytes = await zip.read("META-INF/container.xml", 256 * 1024);
  if (!contBytes) {
    throw new UErr("This is not a valid EPUB file.");
  }
  const contDoc = parseSafeXml(dec.decode(contBytes));
  if (!contDoc.documentElement || contDoc.documentElement.localName !== "container") {
    throw new UErr("This is not a valid EPUB file.");
  }
  const rf = byLocalTag(contDoc, "rootfile")[0];
  const rawOpfPath = rf && rf.getAttribute("full-path");
  if (!rawOpfPath) {
    throw new UErr("This is not a valid EPUB file.");
  }
  const opfPath = validateZipEntryPath(rawOpfPath.trim());
  const opfBytes = await zip.read(opfPath, 2 * 1024 * 1024);
  if (!opfBytes) {
    throw new UErr("This is not a valid EPUB file.");
  }
  const opfDoc = parseSafeXml(dec.decode(opfBytes));
  if (!opfDoc.documentElement || opfDoc.documentElement.localName !== "package") {
    throw new UErr("This is not a valid EPUB file.");
  }
  const manifestEl = byLocalTag(opfDoc, "manifest")[0];
  const spineEl = byLocalTag(opfDoc, "spine")[0];
  if (!manifestEl || !spineEl) {
    throw new UErr("This is not a valid EPUB file.");
  }
  return { opfPath, opfDoc, spineEl };
}
