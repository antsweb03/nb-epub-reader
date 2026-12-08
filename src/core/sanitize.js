/**
 * Content, URL, CSS, and SVG sanitization helpers.
 * Zero innerHTML, deny-by-default external host allowlists, strict link/CSS/SVG whitelists.
 */
import { assertSafeXml } from "./zip.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export const SKIP_TAGS = new Set([
  "script", "style", "head", "nav", "title", "audio", "video",
  "object", "embed", "applet", "iframe", "frame", "frameset",
  "canvas", "foreignobject", "template", "noscript",
  "form", "input", "textarea", "select", "button",
  "meta", "link", "base", "svg", "math"
]);

/**
 * Allow ONLY http:, https:, and mailto: links (no javascript:, data:, file:, vbscript:, tel:, credentials).
 */
export function safeHref(v) {
  let s = String(v || "").trim().slice(0, 2048);
  if (!s) return "";
  if (/^www\./i.test(s)) s = "https://" + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    return "";
  }
  if (u.username || u.password) return "";
  return /^(https?:|mailto:)$/.test(u.protocol) ? u.href : "";
}

const NAMED_COLORS = {
  black: "#000000", silver: "#c0c0c0", gray: "#808080", grey: "#808080", white: "#ffffff",
  maroon: "#800000", red: "#ff0000", purple: "#800080", fuchsia: "#ff00ff", magenta: "#ff00ff",
  green: "#008000", lime: "#00ff00", olive: "#808000", yellow: "#ffff00", navy: "#000080",
  blue: "#0000ff", teal: "#008080", aqua: "#00ffff", cyan: "#00ffff", orange: "#ffa500",
  aliceblue: "#f0f8ff", antiquewhite: "#faebd7", aquamarine: "#7fffd4", azure: "#f0ffff",
  beige: "#f5f5dc", bisque: "#ffe4c4", blanchedalmond: "#ffebcd", blueviolet: "#8a2be2",
  brown: "#a52a2a", burlywood: "#deb887", cadetblue: "#5f9ea0", chartreuse: "#7fff00",
  chocolate: "#d2691e", coral: "#ff7f50", cornflowerblue: "#6495ed", cornsilk: "#fff8dc",
  crimson: "#dc143c", darkblue: "#00008b", darkcyan: "#008b8b", darkgoldenrod: "#b8860b",
  darkgray: "#a9a9a9", darkgrey: "#a9a9a9", darkgreen: "#006400", darkkhaki: "#bdb76b",
  darkmagenta: "#8b008b", darkolivegreen: "#556b2f", darkorange: "#ff8c00", darkorchid: "#9932cc",
  darkred: "#8b0000", darksalmon: "#e9967a", darkseagreen: "#8fbc8f", darkslateblue: "#483d8b",
  darkslategray: "#2f4f4f", darkslategrey: "#2f4f4f", darkturquoise: "#00ced1", darkviolet: "#9400d3",
  deeppink: "#ff1493", deepskyblue: "#00bfff", dimgray: "#696969", dimgrey: "#696969",
  dodgerblue: "#1e90ff", firebrick: "#b22222", floralwhite: "#fffaf0", forestgreen: "#228b22",
  gainsboro: "#dcdcdc", ghostwhite: "#f8f8ff", gold: "#ffd700", goldenrod: "#daa520",
  greenyellow: "#adff2f", honeydew: "#f0fff0", hotpink: "#ff69b4", indianred: "#cd5c5c",
  indigo: "#4b0082", ivory: "#fffff0", khaki: "#f0e68c", lavender: "#e6e6fa",
  lavenderblush: "#fff0f5", lawngreen: "#7cfc00", lemonchiffon: "#fffacd", lightblue: "#add8e6",
  lightcoral: "#f08080", lightcyan: "#e0ffff", lightgoldenrodyellow: "#fafad2", lightgray: "#d3d3d3",
  lightgrey: "#d3d3d3", lightgreen: "#90ee90", lightpink: "#ffb6c1", lightsalmon: "#ffa07a",
  lightseagreen: "#20b2aa", lightskyblue: "#87cefa", lightslategray: "#778899", lightslategrey: "#778899",
  lightsteelblue: "#b0c4de", lightyellow: "#ffffe0", limegreen: "#32cd32", linen: "#faf0e6",
  mediumaquamarine: "#66cdaa", mediumblue: "#0000cd", mediumorchid: "#ba55d3", mediumpurple: "#9370db",
  mediumseagreen: "#3cb371", mediumslateblue: "#7b68ee", mediumspringgreen: "#00fa9a", mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585", midnightblue: "#191970", mintcream: "#f5fffa", mistyrose: "#ffe4e1",
  moccasin: "#ffe4b5", navajowhite: "#ffdead", oldlace: "#fdf5e6", olivedrab: "#6b8e23",
  orangered: "#ff4500", orchid: "#da70d6", palegoldenrod: "#eee8aa", palegreen: "#98fb98",
  paleturquoise: "#afeeee", palevioletred: "#db7093", papayawhip: "#ffefd5", peachpuff: "#ffdab9",
  peru: "#cd853f", pink: "#ffc0cb", plum: "#dda0dd", powderblue: "#b0e0e6", rebeccapurple: "#663399",
  rosybrown: "#bc8f8f", royalblue: "#4169e1", saddlebrown: "#8b4513", salmon: "#fa8072",
  sandybrown: "#f4a460", seagreen: "#2e8b57", seashell: "#fff5ee", sienna: "#a0522d",
  skyblue: "#87ceeb", slateblue: "#6a5acd", slategray: "#708090", slategrey: "#708090",
  snow: "#fffafa", springgreen: "#00ff7f", steelblue: "#4682b4", tan: "#d2b48c", thistle: "#d8bfd8",
  tomato: "#ff6347", turquoise: "#40e0d0", violet: "#ee82ee", wheat: "#f5deb3", whitesmoke: "#f5f5f5",
  yellowgreen: "#9acd32"
};

function hexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

function rgbHex(r, g, b) {
  return "#" + hexByte(r) + hexByte(g) + hexByte(b);
}

/**
 * Turn a CSS color into #rrggbb. Rejects urls, keywords like transparent, and anything that is not a color.
 */
export function normalizeCssColor(raw) {
  let v = String(raw || "").trim().toLowerCase().replace(/\s*!important\s*$/, "").trim();
  if (!v || v.length > 80) return "";
  if (/url\s*\(|expression\s*\(|@import|javascript:|data:|var\s*\(|\/\*|[\\{}]/.test(v)) return "";
  if (/^(inherit|initial|unset|revert|revert-layer|currentcolor|transparent)$/.test(v)) return "";
  let hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 4 || h.length === 8) h = h.slice(0, h.length - 1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return h.length === 6 ? "#" + h : "";
  }
  const rgb = /^rgba?\(\s*([0-9.]+%?)\s*[, ]\s*([0-9.]+%?)\s*[, ]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(v);
  if (rgb) {
    if (rgb[4] != null && parseFloat(rgb[4]) === 0) return "";
    const ch = rgb.slice(1, 4).map((p) => p.endsWith("%") ? parseFloat(p) * 2.55 : parseFloat(p));
    if (ch.some((n) => !Number.isFinite(n))) return "";
    return rgbHex(ch[0], ch[1], ch[2]);
  }
  const hsl = /^hsla?\(\s*(-?[0-9.]+)\s*[, ]\s*([0-9.]+)%\s*[, ]\s*([0-9.]+)%(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(v);
  if (hsl) {
    if (hsl[4] != null && parseFloat(hsl[4]) === 0) return "";
    const h = ((parseFloat(hsl[1]) % 360) + 360) % 360;
    const s = Math.max(0, Math.min(100, parseFloat(hsl[2]))) / 100;
    const l = Math.max(0, Math.min(100, parseFloat(hsl[3]))) / 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      return l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    };
    return rgbHex(f(0) * 255, f(8) * 255, f(4) * 255);
  }
  return NAMED_COLORS[v] || "";
}

/**
 * Strict inline CSS allowlist — blocks url(), expression(), @import, and arbitrary properties.
 */
export function safeCss(attr, para = false) {
  const out = [];
  String(attr || "").split(";").forEach((d) => {
    const k = d.indexOf(":");
    if (k < 0) return;
    const p = d.slice(0, k).trim().toLowerCase();
    let v = d.slice(k + 1).trim().toLowerCase().replace(/\s*!important\s*$/, "").trim();
    if (!p || !v || /url\s*\(|expression\s*\(|@import|javascript:|data:/i.test(v)) return;
    if (p === "color" || p === "background-color" || p === "background") {
      const n = normalizeCssColor(v);
      if (n) out.push((p === "background" ? "background-color" : p) + ":" + n);
    } else if (p === "font-weight" && v === "700") {
      out.push("font-weight:700");
    } else if (p === "font-style" && v === "italic") {
      out.push("font-style:italic");
    } else if (p === "text-decoration" && /^(underline|line-through|underline line-through)$/.test(v)) {
      out.push("text-decoration:" + v);
    } else if (p === "font-size" && /^\d(\.\d{1,2})?em$/.test(v) && parseFloat(v) >= 0.5 && parseFloat(v) <= 3) {
      out.push("font-size:" + v);
    } else if (p === "vertical-align" && /^(sub|super)$/.test(v)) {
      out.push("vertical-align:" + v);
    } else if (p === "font-size" && v === "smaller") {
      out.push("font-size:smaller");
    } else if (p === "text-align" && para && /^(left|center|right|justify)$/.test(v)) {
      out.push("text-align:" + v);
    }
  });
  return out.join(";");
}

/**
 * Deny-by-default host allowlist check.
 * Empty list = NO external hosts allowed!
 */
export function hostOk(u, list) {
  if (!Array.isArray(list) || list.length === 0) return false;
  const hostname = String(u.hostname || "").toLowerCase();
  return list.some((h) => {
    const clean = String(h || "").trim().toLowerCase();
    return clean && (hostname === clean || hostname.endsWith("." + clean));
  });
}

/**
 * Validate a remote HTTPS URL against an explicit host allowlist (deny-by-default when hosts is empty).
 */
export function httpsUrl(v, hosts) {
  if (typeof v !== "string" || !v.trim() || v.length > 2048) return "";
  if (!Array.isArray(hosts) || hosts.length === 0) return "";
  let u;
  try {
    u = new URL(v.trim());
  } catch {
    return "";
  }
  if (u.protocol !== "https:" || u.username || u.password) return "";
  if (!hostOk(u, hosts)) return "";
  return u.href;
}

const SVG_ALLOWED_TAGS = new Set([
  "svg", "g", "defs", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "lineargradient", "radialgradient", "stop", "clippath",
  "mask", "title", "desc", "symbol"
]);

const SVG_ALLOWED_ATTRS = new Set([
  "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2",
  "cx", "cy", "r", "rx", "ry", "d", "points", "fill", "fill-opacity", "fill-rule",
  "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "opacity", "transform", "preserveaspectratio",
  "offset", "stop-color", "stop-opacity", "gradientunits", "gradienttransform",
  "clip-path", "mask", "id", "class", "font-family", "font-size", "font-weight",
  "font-style", "text-anchor", "dominant-baseline", "dx", "dy", "xmlns"
]);

const LOCAL_URL_RE = /^url\(\s*#[A-Za-z_][A-Za-z0-9_.:-]*\s*\)$/i;

function isSafeSvgAttrValue(name, val) {
  const s = String(val || "").trim();
  if (/javascript:|data:|vbscript:|expression\s*\(|@import|https?:|\/\//i.test(s)) {
    return false;
  }
  if (/url\s*\(/i.test(s)) {
    return LOCAL_URL_RE.test(s);
  }
  return true;
}

/**
 * Allowlist-based in-place SVG DOM sanitizer.
 * Parses as image/svg+xml, rejects parse errors (no repair), removes disallowed
 * elements/attributes in place, and serializes once with XMLSerializer.
 */
export function sanitizeSvgBytes(bytes, maxDepth = 64) {
  try {
    const raw = new TextDecoder("utf-8").decode(bytes);
    const cleanXml = assertSafeXml(raw);
    const doc = new DOMParser().parseFromString(cleanXml, "image/svg+xml");
    if (doc.getElementsByTagName("parsererror").length) return null;
    const root = doc.documentElement;
    if (!root || root.localName.toLowerCase() !== "svg") return null;

    const sanitizeAttrsInPlace = (el) => {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (
          name.startsWith("on") ||
          name === "href" ||
          name === "xlink:href" ||
          name === "style" ||
          name === "xmlns:xlink" ||
          !SVG_ALLOWED_ATTRS.has(name) ||
          !isSafeSvgAttrValue(name, attr.value)
        ) {
          el.removeAttribute(attr.name);
        }
      }
    };

    const walkInPlace = (node, depth) => {
      if (depth > maxDepth) {
        while (node.firstChild) node.removeChild(node.firstChild);
        return;
      }
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) continue; // safe text node
        if (child.nodeType === 1) {
          const tag = child.localName.toLowerCase();
          if (!SVG_ALLOWED_TAGS.has(tag)) {
            node.removeChild(child);
            continue;
          }
          sanitizeAttrsInPlace(child);
          walkInPlace(child, depth + 1);
        } else {
          // drop comments, processing instructions, CDATA, etc.
          node.removeChild(child);
        }
      }
    };

    sanitizeAttrsInPlace(root);
    root.setAttribute("xmlns", SVG_NS);
    walkInPlace(root, 0);

    const serialized = new XMLSerializer().serializeToString(root);
    return new TextEncoder().encode(serialized);
  } catch {
    return null;
  }
}

/**
 * Build a safe SVG icon element via DOM APIs (zero innerHTML).
 * Each shape in `shapes` is { tag: "path" | "circle", attrs: { ... } }.
 */
export function createSvgIcon(shapes, size = 18, opts = {}) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "eb-i");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", opts.fill || "none");
  if (!opts.noStroke) {
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", String(opts.strokeWidth || 2));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
  }
  svg.setAttribute("aria-hidden", "true");
  for (const s of shapes) {
    const el = document.createElementNS(SVG_NS, s.tag);
    for (const [k, v] of Object.entries(s.attrs)) {
      el.setAttribute(k, String(v));
    }
    svg.appendChild(el);
  }
  return svg;
}

