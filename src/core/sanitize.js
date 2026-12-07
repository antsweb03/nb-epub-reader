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

/**
 * Strict inline CSS allowlist — blocks url(), expression(), @import, and arbitrary properties.
 */
export function safeCss(attr, para = false) {
  const out = [];
  String(attr || "").split(";").forEach((d) => {
    const k = d.indexOf(":");
    if (k < 0) return;
    const p = d.slice(0, k).trim().toLowerCase();
    const v = d.slice(k + 1).trim().toLowerCase();
    if (!p || !v || /url\s*\(|expression\s*\(|@import|javascript:|data:/i.test(v)) return;
    if ((p === "color" || p === "background-color") && /^#[0-9a-f]{6}$/.test(v)) {
      out.push(p + ":" + v);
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

