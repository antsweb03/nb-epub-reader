const DEFAULTS = Object.freeze({
  bookPrefixes: ["/books/", "/demo/books/"],
  remoteImageHosts: [],
  remoteAudioHosts: [],
  allowYoutube: true,
  allowFilePicker: true,
  setDocumentTitle: true,
  limits: null
});

export function createConfig(options = {}) {
  const cfg = {
    bookPrefixes: normalizePrefixes(options.bookPrefixes ?? DEFAULTS.bookPrefixes),
    remoteImageHosts: normalizeHosts(options.remoteImageHosts ?? DEFAULTS.remoteImageHosts),
    remoteAudioHosts: normalizeHosts(options.remoteAudioHosts ?? DEFAULTS.remoteAudioHosts),
    allowYoutube: options.allowYoutube !== false,
    allowFilePicker: options.allowFilePicker !== false,
    setDocumentTitle: options.setDocumentTitle !== false,
    limits: options.limits || null
  };
  return cfg;
}

export function mergeConfig(target, options = {}) {
  if (options.bookPrefixes) target.bookPrefixes = normalizePrefixes(options.bookPrefixes);
  if (options.remoteImageHosts) target.remoteImageHosts = normalizeHosts(options.remoteImageHosts);
  if (options.remoteAudioHosts) target.remoteAudioHosts = normalizeHosts(options.remoteAudioHosts);
  if ("allowYoutube" in options) target.allowYoutube = !!options.allowYoutube;
  if ("allowFilePicker" in options) target.allowFilePicker = !!options.allowFilePicker;
  if ("setDocumentTitle" in options) target.setDocumentTitle = !!options.setDocumentTitle;
  if (options.limits) target.limits = options.limits;
  return target;
}

function normalizePrefixes(list) {
  if (!Array.isArray(list) || !list.length) return [...DEFAULTS.bookPrefixes];
  return list.map((p) => String(p || "").trim()).filter(Boolean);
}

function normalizeHosts(list) {
  if (!Array.isArray(list)) return [];
  return list.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean);
}
