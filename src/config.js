const DEFAULTS = Object.freeze({
  bookPrefixes: ["/books/", "/demo/books/"],
  remoteImageHosts: [],
  remoteAudioHosts: [],
  allowYoutube: false,
  allowFilePicker: true,
  loadExternalFonts: false,
  setDocumentTitle: true,
  allowedOrigins: [],
  trustedMessageSource: null,
  limits: null,
  ttsEndpoint: ""
});

export function createConfig(options = {}) {
  const cfg = {
    bookPrefixes: normalizePrefixes(options.bookPrefixes ?? DEFAULTS.bookPrefixes),
    remoteImageHosts: normalizeHosts(options.remoteImageHosts ?? DEFAULTS.remoteImageHosts),
    remoteAudioHosts: normalizeHosts(options.remoteAudioHosts ?? DEFAULTS.remoteAudioHosts),
    allowYoutube: options.allowYoutube === true,
    allowFilePicker: options.allowFilePicker !== false,
    loadExternalFonts: options.loadExternalFonts === true,
    setDocumentTitle: options.setDocumentTitle !== false,
    allowedOrigins: normalizeOrigins(options.allowedOrigins ?? DEFAULTS.allowedOrigins),
    trustedMessageSource: options.trustedMessageSource ?? null,
    limits: options.limits || null,
    ttsEndpoint: normalizeEndpoint(options.ttsEndpoint ?? DEFAULTS.ttsEndpoint)
  };
  return cfg;
}

export function mergeConfig(target, options = {}) {
  if (options.bookPrefixes) target.bookPrefixes = normalizePrefixes(options.bookPrefixes);
  if (options.remoteImageHosts) target.remoteImageHosts = normalizeHosts(options.remoteImageHosts);
  if (options.remoteAudioHosts) target.remoteAudioHosts = normalizeHosts(options.remoteAudioHosts);
  if ("allowYoutube" in options) target.allowYoutube = options.allowYoutube === true;
  if ("allowFilePicker" in options) target.allowFilePicker = !!options.allowFilePicker;
  if ("loadExternalFonts" in options) target.loadExternalFonts = options.loadExternalFonts === true;
  if ("setDocumentTitle" in options) target.setDocumentTitle = !!options.setDocumentTitle;
  if (options.allowedOrigins) target.allowedOrigins = normalizeOrigins(options.allowedOrigins);
  if ("trustedMessageSource" in options) target.trustedMessageSource = options.trustedMessageSource ?? null;
  if (options.limits) target.limits = options.limits;
  if ("ttsEndpoint" in options) target.ttsEndpoint = normalizeEndpoint(options.ttsEndpoint);
  return target;
}

function normalizeEndpoint(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  if (s.startsWith("/") || /^https?:\/\//i.test(s)) return s;
  return "";
}

function normalizePrefixes(list) {
  if (!Array.isArray(list) || !list.length) return [...DEFAULTS.bookPrefixes];
  return list.map((p) => String(p || "").trim()).filter(Boolean);
}

function normalizeHosts(list) {
  if (!Array.isArray(list)) return [];
  return list.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean);
}

function normalizeOrigins(list) {
  if (!Array.isArray(list)) return [];
  return list.map((o) => String(o || "").trim()).filter((o) => o && o !== "*");
}
