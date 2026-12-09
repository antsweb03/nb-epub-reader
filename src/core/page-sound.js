/**
 * Paper page-turn sound synthesized via Web Audio API.
 * A real sheet is a short flick, a few dry crinkles, then a soft landing.
 * Zero external audio files, zero network requests, CSP-safe.
 */

let sharedCtx = null;

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function pinkSource() {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
    return pink;
  };
}

/**
 * Build one page flip. Each call is a little different, like a real sheet.
 * @param {BaseAudioContext} ctx
 * @param {boolean} forward
 */
function makeFlipBuffer(ctx, forward) {
  const sr = ctx.sampleRate;
  const dur = 0.44;
  const n = Math.floor(sr * dur);
  const buffer = ctx.createBuffer(1, n, sr);
  const data = buffer.getChannelData(0);
  const pink = pinkSource();

  const addBurst = (start, len, amp, hpHz, lpHz) => {
    const i0 = Math.max(0, Math.floor(start * sr));
    const i1 = Math.min(n, i0 + Math.max(8, Math.floor(len * sr)));
    const span = i1 - i0;
    if (span < 4 || amp <= 0) return;
    const dt = 1 / sr;
    const lpA = dt / (dt + 1 / (2 * Math.PI * lpHz));
    const hpA = (1 / (2 * Math.PI * hpHz)) / ((1 / (2 * Math.PI * hpHz)) + dt);
    let lp = 0, prev = 0, hp = 0;
    for (let i = i0; i < i1; i++) {
      const u = (i - i0) / span;
      const attack = u < 0.08 ? u / 0.08 : 1;
      const env = attack * Math.exp(-Math.max(0, u - 0.08) * 7.2);
      const x = pink() * 0.82 + (Math.random() * 2 - 1) * 0.18;
      lp += lpA * (x - lp);
      hp = hpA * (hp + lp - prev);
      prev = lp;
      data[i] += hp * env * amp;
    }
  };

  // Corner leaving the stack: a short dry flick, not a wind swell.
  addBurst(0.004, forward ? 0.02 : 0.026, forward ? 0.72 : 0.5, 1600, 6800);

  // The sheet bends. Paper crinkles in a handful of uneven ticks.
  let t = 0.03;
  const crinkles = 5 + Math.floor(Math.random() * 3);
  for (let k = 0; k < crinkles; k++) {
    t += 0.014 + Math.random() * 0.034;
    if (t > 0.24) break;
    const bright = 1100 + Math.random() * 2600;
    const amp = (0.55 + Math.random() * 0.55) * (forward ? 1 : 0.82);
    addBurst(t, 0.014 + Math.random() * 0.028, amp, bright * 0.45, Math.min(7600, bright * 1.7));
  }

  // Quiet air under the crinkles, kept low so it stays paper and not a whoosh.
  addBurst(0.04, forward ? 0.18 : 0.22, 0.16, 280, 1500);

  // Page meets the other side as the turn eases in (animation is ~460ms).
  const land = (forward ? 0.28 : 0.32) + Math.random() * 0.03;
  addBurst(land, 0.046, forward ? 0.62 : 0.46, 240, 2100);
  addBurst(land + 0.006, 0.016, 0.34, 2200, 7400);

  const f0 = forward ? 168 : 142;
  const i0 = Math.floor(land * sr);
  const i1 = Math.min(n, i0 + Math.floor(sr * 0.055));
  for (let i = i0; i < i1; i++) {
    const u = (i - i0) / (i1 - i0);
    data[i] += Math.sin((2 * Math.PI * f0 * (i - i0)) / sr) * Math.exp(-u * 8) * 0.055;
  }

  const fadeIn = Math.floor(sr * 0.003);
  const fadeOut = Math.floor(sr * 0.02);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let g = 1;
    if (i < fadeIn) g = i / fadeIn;
    else if (i > n - fadeOut) g = (n - i) / fadeOut;
    data[i] *= g;
    peak = Math.max(peak, Math.abs(data[i]));
  }
  const norm = peak > 0.0008 ? 0.86 / peak : 1;
  for (let i = 0; i < n; i++) data[i] = Math.tanh(data[i] * norm);
  return buffer;
}

/**
 * Plays a close, dry paper page turn.
 * @param {boolean} [forward=true] Forward turns are a little quicker and brighter.
 */
export function playPageTurnSound(forward = true) {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = makeFlipBuffer(ctx, forward !== false);

    const tone = ctx.createBiquadFilter();
    tone.type = "highpass";
    tone.frequency.value = 180;
    tone.Q.value = 0.7;

    const air = ctx.createBiquadFilter();
    air.type = "lowpass";
    air.frequency.value = forward !== false ? 6200 : 5200;
    air.Q.value = 0.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(forward !== false ? 0.5 : 0.42, now);

    src.connect(tone);
    tone.connect(air);
    air.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
  } catch {
    /* ignore audio errors if blocked by browser autoplay policy */
  }
}
