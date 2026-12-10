/**
 * Bends one page into strips hinged at the spine.
 * Each strip turns a little further than the one beside it, so the sheet
 * curves instead of spinning as a flat card. Past halfway the back face shows.
 */

const STRIPS = 12;

function easeInOut(u) {
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/** Absolute bend at the outer edge of each strip, in degrees. 0 = flat, 180 = turned over. */
function bendAngles(t, n) {
  const settle = t < 0.84 ? 0 : (t - 0.84) / 0.16;
  const abs = new Array(n);
  // The curl starts at the free edge and walks back toward the spine.
  const reach = Math.min(1, 0.22 + t * 0.95);
  const strength = Math.min(1, 0.15 + t * 1.15);
  for (let i = 0; i < n; i++) {
    const u = (i + 1) / n;
    const along = Math.max(0, (u - (1 - reach)) / reach);
    const curved = Math.min(180, 175 * Math.pow(Math.min(1, along), 0.8) * strength);
    abs[i] = curved * (1 - settle) + 180 * t * settle;
  }
  return abs;
}

function makeSlice(source, shiftX) {
  const slice = document.createElement("div");
  slice.className = "page-curl-slice";
  if (source) {
    const node = source.cloneNode(true);
    node.style.transform = shiftX ? `translateX(${shiftX}px)` : "";
    slice.appendChild(node);
  } else {
    slice.classList.add("page-curl-paper");
  }
  return slice;
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.parent
 * @param {number} opts.x
 * @param {number} opts.y
 * @param {number} opts.w
 * @param {number} opts.h
 * @param {"left"|"right"} opts.hinge
 * @param {HTMLElement|null} opts.front Face filling the page (spine at the hinge side).
 * @param {HTMLElement|null} opts.back
 * @param {number} [opts.grip] 0 = top corner leads, 1 = bottom corner leads.
 */
export function mountPageCurl(opts) {
  const n = STRIPS;
  const hingeLeft = opts.hinge !== "right";
  const w = Math.max(1, opts.w);
  const sw = w / n;
  const root = document.createElement("div");
  root.className = "page-curl";
  root.setAttribute("aria-hidden", "true");
  root.style.left = opts.x + "px";
  root.style.top = opts.y + "px";
  root.style.width = w + "px";
  root.style.height = opts.h + "px";
  root.style.setProperty("--curl-w", w + "px");
  root.style.perspective = "1400px";
  root.style.perspectiveOrigin = hingeLeft ? "0% 50%" : "100% 50%";

  const shadow = document.createElement("div");
  shadow.className = "page-curl-shadow";
  const sheet = document.createElement("div");
  sheet.className = "page-curl-sheet";
  root.append(shadow, sheet);

  const segs = [];
  for (let i = 0; i < n; i++) {
    const seg = document.createElement("div");
    seg.className = "page-curl-seg";
    seg.style.width = (sw + 1) + "px";
    seg.style.transformOrigin = hingeLeft ? "left center" : "right center";
    const fromHinge = hingeLeft ? -i * sw : -(w - (i + 1) * sw);
    const front = makeSlice(opts.front, fromHinge);
    front.classList.add("is-front");
    const backShift = hingeLeft ? -(w - (i + 1) * sw) : -i * sw;
    const back = makeSlice(opts.back, backShift);
    back.classList.add("is-back");
    back.hidden = true;
    const shade = document.createElement("div");
    shade.className = "page-curl-shade";
    seg.append(front, back, shade);
    sheet.appendChild(seg);
    segs.push({ seg, front, back, shade });
  }

  opts.parent.appendChild(root);

  let t = 0;
  let grip = typeof opts.grip === "number" ? opts.grip : 0.72;
  let raf = 0;
  let dead = false;
  let settleAnim = null;

  function layout() {
    const abs = bendAngles(t, n);
    let x = hingeLeft ? 0 : w;
    let z = 0;
    for (let i = 0; i < n; i++) {
      const prev = i === 0 ? 0 : abs[i - 1];
      const mid = (prev + abs[i]) / 2;
      const showBack = mid > 92;
      const faceDeg = showBack ? 180 - mid : mid;
      const rot = hingeLeft ? -faceDeg : faceDeg;
      const physical = (hingeLeft ? -mid : mid) * Math.PI / 180;
      segs[i].seg.style.transform = `translate3d(${x}px,0px,${z}px) rotateY(${rot}deg)`;
      segs[i].front.hidden = showBack;
      segs[i].back.hidden = !showBack;
      const edge = Math.sin((mid * Math.PI) / 180);
      segs[i].shade.style.opacity = String(0.03 + edge * (showBack ? 0.2 : 0.32));
      const dir = hingeLeft ? 1 : -1;
      x += dir * sw * Math.cos(physical);
      z += dir * -sw * Math.sin(physical) * 0.62;
    }
    const lift = Math.sin(Math.PI * t);
    const tilt = (grip - 0.5) * 12 * lift;
    sheet.style.transform = `rotateX(${tilt}deg)`;
    shadow.style.opacity = String(0.08 + 0.42 * lift);
    const slide = (hingeLeft ? -1 : 1) * w * t * 0.42;
    shadow.style.transform = `translateX(${slide}px) scaleX(${1 - 0.35 * t})`;
  }

  function set(next, nextGrip) {
    if (dead) return;
    t = Math.max(0, Math.min(1, next));
    if (typeof nextGrip === "number") grip = Math.max(0, Math.min(1, nextGrip));
    layout();
  }

  function animateTo(target, ms) {
    if (raf) cancelAnimationFrame(raf);
    if (dead) return Promise.resolve();
    const from = t;
    const dur = Math.max(180, ms || 700);
    const t0 = performance.now();
    return new Promise((resolve) => {
      settleAnim = resolve;
      const step = (now) => {
        if (dead) { resolve(); return; }
        const u = Math.min(1, (now - t0) / dur);
        set(from + (target - from) * easeInOut(u));
        if (u < 1) raf = requestAnimationFrame(step);
        else { raf = 0; resolve(); }
      };
      raf = requestAnimationFrame(step);
    });
  }

  function destroy() {
    dead = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (settleAnim) { const done = settleAnim; settleAnim = null; done(); }
    root.remove();
  }

  set(0);
  return { set, animateTo, destroy, root };
}
