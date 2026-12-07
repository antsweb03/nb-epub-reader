/**
 * Namespaced & schema-validated localStorage wrapper.
 * Writes under "nb-epub:" prefix with transparent read-fallback to legacy "eb-*" keys.
 * All reads are guarded with try/catch and strict schema validation against tampering.
 */

export const STORAGE_PREFIX = "nb-epub:";
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeStorageKeyPart(raw, maxLen = 80) {
  return String(raw || "book")
    .replace(/[^A-Za-z0-9._:-]/g, "_")
    .slice(0, maxLen) || "book";
}

export function storageGet(key, legacyKey = null) {
  try {
    const val = localStorage.getItem(STORAGE_PREFIX + key);
    if (val !== null) return val;
    if (legacyKey) return localStorage.getItem(legacyKey);
    return null;
  } catch {
    return null;
  }
}

export function storageSet(key, value) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function storageGetJson(key, legacyKey = null) {
  const raw = storageGet(key, legacyKey);
  if (!raw || raw.length > 2 * 1024 * 1024) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function isForbiddenKey(k) {
  return FORBIDDEN_KEYS.has(String(k));
}

export function readValidatedTheme() {
  const raw = storageGet("theme", "eb-theme");
  return raw === "dark" || raw === "light" ? raw : "";
}

export function readValidatedFontSize(min = 0.8, max = 2.0, fallback = 1) {
  const raw = storageGet("fs", "eb-fs");
  const v = parseFloat(raw);
  return Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 10) / 10 : fallback;
}

export function readValidatedBool(key, legacyKey, defaultVal = true) {
  const raw = storageGet(key, legacyKey);
  if (raw === "0") return false;
  if (raw === "1") return true;
  return defaultVal;
}

export function readValidatedOverrides() {
  const s = storageGetJson("ov", "eb-ov");
  if (!s || Array.isArray(s)) {
    return { align: "", font: "", italic: false, color: "", bg: "" };
  }
  return {
    align: ["left", "center", "right", "justify"].includes(s.align) ? s.align : "",
    font: ["serif", "sans"].includes(s.font) ? s.font : "",
    italic: Boolean(s.italic),
    color: typeof s.color === "string" && HEX_RE.test(s.color) ? s.color : "",
    bg: typeof s.bg === "string" && HEX_RE.test(s.bg) ? s.bg : ""
  };
}

export function readValidatedPosition(bookId, pages) {
  const safeId = sanitizeStorageKeyPart(bookId, 80);
  const raw = storageGet("pos:" + safeId, "eb-pos-" + bookId) || "";
  const m = /^i(\d+)$/.exec(raw);
  if (m) {
    const idx = parseInt(m[1], 10);
    if (Number.isFinite(idx) && idx >= 0) {
      return Math.min(Math.max(0, pages.length - 1), idx);
    }
  } else if (/^\d+$/.test(raw)) {
    const pn = parseInt(raw, 10);
    const k = pages.findIndex((q) => q.pageNumber === pn);
    return k > 0 ? k : 0;
  }
  return 0;
}

export function saveValidatedPosition(bookId, idx) {
  if (!bookId || !Number.isInteger(idx) || idx < 0) return false;
  const safeId = sanitizeStorageKeyPart(bookId, 80);
  return storageSet("pos:" + safeId, "i" + idx);
}

