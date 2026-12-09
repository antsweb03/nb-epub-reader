/**
 * Page-turn sound from the bundled paper-flip recording.
 * Decoded in memory and played with Web Audio, so no extra file request
 * and no media URL (safe under media-src 'self' blob:).
 */
import flipDataUrl from "../assets/page-flip.mp3?inline";

let sharedCtx = null;
let cached = null;

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    try {
      sharedCtx = new Ctor();
      cached = null;
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function clipBytes() {
  const comma = String(flipDataUrl).indexOf(",");
  const b64 = comma >= 0 ? String(flipDataUrl).slice(comma + 1) : String(flipDataUrl);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function loadBuffer(ctx) {
  if (cached && cached.ctx === ctx) return cached.promise;
  const promise = ctx.decodeAudioData(clipBytes()).catch((err) => {
    if (cached && cached.ctx === ctx) cached = null;
    throw err;
  });
  cached = { ctx, promise };
  return promise;
}

/**
 * Plays the paper page-flip recording.
 * @param {boolean} [_forward=true] Kept so callers can pass turn direction. The same clip plays either way.
 */
export function playPageTurnSound(_forward = true) {
  const ctx = getAudioContext();
  if (!ctx) return;

  loadBuffer(ctx).then((buffer) => {
    if (ctx.state === "closed") return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = 0.85;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }).catch(() => {
    /* ignore audio errors if blocked by browser autoplay policy */
  });
}
