/**
 * Natural paper page-turn sound synthesized via Web Audio API.
 * Zero external audio files, zero network requests, CSP-safe.
 */

let sharedCtx = null;
let noiseBuffer = null;

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    try {
      sharedCtx = new Ctor();
      noiseBuffer = null;
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

/**
 * Generates a pink-tinted noise buffer (warmer and more papery than white noise).
 */
function getPaperNoiseBuffer(ctx) {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  const duration = 0.5;
  const length = Math.floor(ctx.sampleRate * duration);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  // Paul Kellet pink-noise approximation for warm organic paper texture
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
    data[i] = Math.max(-1, Math.min(1, pink));
  }
  noiseBuffer = buffer;
  return buffer;
}

/**
 * Plays a realistic, subtle paper page-turn sound.
 * @param {boolean} [forward=true] - Slight acoustic variation between forward and backward turns.
 */
export function playPageTurnSound(forward = true) {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const jitter = 0.94 + Math.random() * 0.12; // subtle organic variation per turn
    const buf = getPaperNoiseBuffer(ctx);

    // Master low-pass shelf to keep the paper sound warm and never harsh
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.32, now);

    const warmth = ctx.createBiquadFilter();
    warmth.type = "lowpass";
    warmth.frequency.setValueAtTime(4600 * jitter, now);
    warmth.Q.setValueAtTime(0.7, now);
    master.connect(warmth);
    warmth.connect(ctx.destination);

    // 1. Paper lift & slide swoosh (bandpass sweeping across paper friction frequencies)
    const src1 = ctx.createBufferSource();
    src1.buffer = buf;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.setValueAtTime(1.35, now);
    if (forward) {
      bp.frequency.setValueAtTime(1050 * jitter, now);
      bp.frequency.exponentialRampToValueAtTime(2500 * jitter, now + 0.085);
      bp.frequency.exponentialRampToValueAtTime(720 * jitter, now + 0.27);
    } else {
      bp.frequency.setValueAtTime(900 * jitter, now);
      bp.frequency.exponentialRampToValueAtTime(2150 * jitter, now + 0.095);
      bp.frequency.exponentialRampToValueAtTime(640 * jitter, now + 0.28);
    }

    const g1 = ctx.createGain();
    g1.gain.setValueAtTime(0.0001, now);
    g1.gain.linearRampToValueAtTime(0.65, now + 0.032);
    g1.gain.linearRampToValueAtTime(0.38, now + 0.11);
    g1.gain.linearRampToValueAtTime(0.55, now + 0.17);
    g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);

    src1.connect(bp);
    bp.connect(g1);
    g1.connect(master);
    src1.start(now, Math.random() * 0.12, 0.32);

    // 2. Crisp paper edge rustle (short high-mid shimmer right at the lift)
    const src2 = ctx.createBufferSource();
    src2.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = "bandpass";
    hp.frequency.setValueAtTime(3200 * jitter, now + 0.02);
    hp.frequency.exponentialRampToValueAtTime(1800 * jitter, now + 0.14);
    hp.Q.setValueAtTime(2.0, now + 0.02);

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.0001, now + 0.015);
    g2.gain.linearRampToValueAtTime(0.24, now + 0.045);
    g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);

    src2.connect(hp);
    hp.connect(g2);
    g2.connect(master);
    src2.start(now + 0.015, Math.random() * 0.15, 0.16);

    // 3. Soft page settle onto the opposite sheet
    const src3 = ctx.createBufferSource();
    src3.buffer = buf;

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(480 * jitter, now + 0.21);
    lp.frequency.exponentialRampToValueAtTime(210 * jitter, now + 0.34);
    lp.Q.setValueAtTime(0.9, now + 0.21);

    const g3 = ctx.createGain();
    g3.gain.setValueAtTime(0.0001, now + 0.20);
    g3.gain.linearRampToValueAtTime(0.26, now + 0.245);
    g3.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    src3.connect(lp);
    lp.connect(g3);
    g3.connect(master);
    src3.start(now + 0.20, Math.random() * 0.1, 0.17);
  } catch {
    /* ignore audio errors if blocked by browser autoplay policy */
  }
}

