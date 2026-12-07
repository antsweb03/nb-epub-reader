/**
 * Strict postMessage bridge for iframe / host-page communication.
 * - Validates BOTH event.origin (exact allowlist, never '*') AND event.source.
 * - Enforces strict message schema with allowlisted actions only.
 * - Ignores unknown, malformed, or untrusted messages silently.
 * - Outgoing messages require an explicit non-wildcard targetOrigin.
 */

export const ALLOWED_ACTIONS = new Set([
  "nextPage",
  "prevPage",
  "goToPage",
  "close",
  "setTheme"
]);

export function normalizeOrigins(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const s = String(item || "").trim();
    if (!s || s === "*") continue;
    try {
      const u = new URL(s);
      if (u.protocol === "https:" || u.protocol === "http:") {
        if (!out.includes(u.origin)) out.push(u.origin);
      }
    } catch {
      // ignore invalid origin
    }
  }
  return out;
}

export function isValidMessagePayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (data.type !== "nb-epub-reader") return false;
  if (typeof data.action !== "string" || !ALLOWED_ACTIONS.has(data.action)) return false;
  if (data.action === "goToPage") {
    if (!Number.isInteger(data.page) || data.page < 0) return false;
  }
  if (data.action === "setTheme") {
    if (data.theme !== "dark" && data.theme !== "light") return false;
  }
  return true;
}

/**
 * Create a strictly validated postMessage bridge.
 * By default (when allowedOrigins is empty), ALL incoming messages are ignored.
 */
export function createMessageBridge({
  allowedOrigins = [],
  trustedSource = null,
  onAction,
  targetWindow = typeof window !== "undefined" ? window : null
} = {}) {
  const origins = new Set(normalizeOrigins(allowedOrigins));

  function handleMessage(event) {
    if (!origins.size) return;
    if (!event || typeof event.origin !== "string" || !origins.has(event.origin)) return;
    if (!event.source) return;
    if (trustedSource && event.source !== trustedSource) return;
    if (!isValidMessagePayload(event.data)) return;

    if (typeof onAction === "function") {
      try {
        onAction(event.data, event);
      } catch {
        // never crash on action dispatch
      }
    }
  }

  if (targetWindow && typeof targetWindow.addEventListener === "function") {
    targetWindow.addEventListener("message", handleMessage);
  }

  return {
    handleMessage,
    send(destWindow, payload, targetOrigin) {
      if (!targetOrigin || targetOrigin === "*" || !origins.has(targetOrigin)) {
        throw new Error("Refusing to postMessage without an explicit allowlisted targetOrigin.");
      }
      if (!destWindow || typeof destWindow.postMessage !== "function") return false;
      destWindow.postMessage({ type: "nb-epub-reader", ...payload }, targetOrigin);
      return true;
    },
    destroy() {
      if (targetWindow && typeof targetWindow.removeEventListener === "function") {
        targetWindow.removeEventListener("message", handleMessage);
      }
    }
  };
}

