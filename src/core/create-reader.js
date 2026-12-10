/* Hardened NB-EPUB-Reader core engine */
import { decryptProtectedBook } from "./protected-book.js";
import { playPageTurnSound } from "./page-sound.js";
import { mountPageCurl } from "./page-curl.js";
import {
  UErr,
  resolveLimits,
  unzip,
  validateEpubStructure,
  resolveArchivePath,
  parseSafeXml,
  assertSafeXml
} from "./zip.js";
import {
  SKIP_TAGS,
  safeHref,
  safeCss,
  normalizeCssColor,
  httpsUrl,
  sanitizeSvgBytes,
  createSvgIcon
} from "./sanitize.js";
import {
  storageGet,
  storageSet,
  storageGetJson,
  isForbiddenKey,
  sanitizeStorageKeyPart,
  readValidatedTheme,
  readValidatedFontSize,
  readValidatedBool,
  readValidatedOverrides,
  readValidatedPosition,
  saveValidatedPosition
} from "./storage.js";
import { createMessageBridge } from "./messaging.js";

export function createReader(ctx) {
  const root = ctx.root;
  const host = ctx.host;
  const cfg = ctx.config;
  const emit = (name, detail) => host.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  const BASE_TITLE = document.title;
  const ac = new AbortController();
  const sig = ac.signal;
  const observers = [];
  const onDoc = (type, fn, opts) => document.addEventListener(type, fn, typeof opts === "boolean" ? { capture: opts, signal: sig } : { ...(opts || {}), signal: sig });
  const onWin = (type, fn, opts) => window.addEventListener(type, fn, typeof opts === "boolean" ? { capture: opts, signal: sig } : { ...(opts || {}), signal: sig });

  const getBookPrefixes = () => cfg.bookPrefixes;
  const getRemoteImgHosts = () => cfg.remoteImageHosts;
  const getRemoteAudioHosts = () => cfg.remoteAudioHosts;
  const isYoutubeAllowed = () => cfg.allowYoutube === true;
  const dec = new TextDecoder("utf-8");
  const LIM = resolveLimits(cfg.limits);
  let book = null, urls = [], idx = 0, rendered = false, pending = null, queued = null, opening = false, mediaBytes = 0;
  let flipPref = readValidatedBool("flip", "eb-flip", true);
  const reduceMotion = { get matches() { return !flipPref; } };
  const noFrames = n => { n.querySelectorAll("iframe,video").forEach(x => x.remove()); n.querySelectorAll(".eb-vid").forEach(x => { x.style.pointerEvents = "none"; }); return n; };   // frozen copies never reload videos
  const $ = id => root.getElementById(id);
  const R = $("reader-container");
  const themeRoot = host;
  const tgt = ev => (ev.composedPath && ev.composedPath()[0]) || ev.target;
  const getSel = () => (root.getSelection ? root.getSelection() : window.getSelection());

  async function dataUrlToObjectUrl(d, mime) {   // decodes base64 locally: book data can never trigger a network request
    const m = /^data:([\w.+\/-]+)(?:;[^,;]*)*;base64,([A-Za-z0-9+\/]+={0,2})$/i.exec(String(d));
    if (!m || (mime && !mime.test(m[1])) || m[2].length > LIM.media * 1.4) throw new UErr("Invalid media in this book.");
    let bin; try { bin = atob(m[2]); } catch { throw new UErr("Invalid media in this book."); }
    if ((mediaBytes += bin.length) > LIM.mediaTotal) throw new UErr("The media in this book is too large to open.");
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([u8], { type: m[1].toLowerCase() }));
  }
  function release() {
    urls.forEach(u => URL.revokeObjectURL(u)); urls = []; audOwn.clear();
    book = null; idx = 0; rendered = false; mediaBytes = 0; clearVid();
  }

  /* ---------- EPUB 3 reader: zip -> mimetype -> container.xml -> OPF -> nav/ncx -> spine -> pages ---------- */
  const rp = resolveArchivePath;
  const hrefKey = (base, href) => { const [h, f] = String(href || "").split("#"); let fr = f || ""; try { fr = decodeURIComponent(fr); } catch {} return (h ? rp(base, h) : base) + (fr ? "#" + fr : ""); };
  const xmlDoc = parseSafeXml;
  const htmlDoc = s => { s = assertSafeXml(s); const d = new DOMParser().parseFromString(s, "application/xhtml+xml"); return d.getElementsByTagName("parsererror").length ? new DOMParser().parseFromString(s, "text/html") : d; };
  const EXT = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml" };
  const IMG_T = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/i;
  const BLK = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "dt", "dd", "tr", "pre", "figcaption", "caption", "summary"]);
  /* YouTube helpers: a page's video comes from <div data-eb-yt="ID"> (written by EPUB Packer), a youtube iframe, or a youtube link */
  const YT_ID = /^[\w-]{11}$/;
  function ytOf(v) {
    v = String(v || "").trim(); if (!v || v.length > 2048) return "";
    if (YT_ID.test(v)) return v;
    let u; try { u = new URL(v); } catch { return ""; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, ""), seg = u.pathname.split("/").filter(Boolean); let id = "";
    if (h === "youtu.be") id = seg[0] || "";
    else if (h === "youtube.com" || h === "youtube-nocookie.com") { if (seg[0] === "watch") id = u.searchParams.get("v") || ""; else if (/^(embed|shorts|live|v)$/.test(seg[0] || "")) id = seg[1] || ""; }
    return YT_ID.test(id) ? id : "";
  }
  const vidOf = el => {
    const m = el.getAttribute("data-eb-yt"); if (m) return ytOf(m);
    const t = el.localName; return t === "iframe" ? ytOf(el.getAttribute("src")) : t === "a" ? ytOf(el.getAttribute("href")) : "";
  };
  const audOwn = new Set();   // blob: URLs this reader created from audio files packed inside the book
  const SKIP = SKIP_TAGS;
  const SPN = { b: "font-weight:700", strong: "font-weight:700", i: "font-style:italic", em: "font-style:italic", cite: "font-style:italic", u: "text-decoration:underline", ins: "text-decoration:underline",
    s: "text-decoration:line-through", del: "text-decoration:line-through", strike: "text-decoration:line-through", sup: "vertical-align:super;font-size:smaller", sub: "vertical-align:sub;font-size:smaller" };
  const HEAD = { h1: "font-weight:700;font-size:1.6em;text-align:center", h2: "font-weight:700;font-size:1.4em;text-align:center", h3: "font-weight:700;font-size:1.2em", h4: "font-weight:700;font-size:1.1em", h5: "font-weight:700", h6: "font-weight:700" };
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = s => esc(s).replace(/"/g, "&quot;");
  let colorRules = [];
  const cssColors = css => {
    const c = /(?:^|;)color:(#[0-9a-f]{6})/.exec(css || "");
    const b = /(?:^|;)background-color:(#[0-9a-f]{6})/.exec(css || "");
    return { color: c ? c[1] : "", bg: b ? b[1] : "" };
  };
  const selSpec = sel => {
    const ids = (sel.match(/#[a-z0-9_-]+/g) || []).length;
    const classes = (sel.match(/\.[a-z0-9_-]+/g) || []).length;
    const tags = (sel.replace(/[#.][a-z0-9_-]+/g, "").match(/[a-z][a-z0-9-]*/g) || []).length;
    return ids * 100 + classes * 10 + tags;
  };
  const matchSimple = (el, sel) => {
    const m = /^(?:([a-z][a-z0-9-]*)|\*)?(#[a-z0-9_-]+)?((?:\.[a-z0-9_-]+)*)$/.exec(sel);
    if (!m || (!m[1] && !m[2] && !m[3])) return false;
    if (m[1] && m[1] !== "*" && el.localName !== m[1]) return false;
    if (m[2] && (el.getAttribute("id") || "").toLowerCase() !== m[2].slice(1)) return false;
    if (m[3]) {
      const have = new Set((el.getAttribute("class") || "").toLowerCase().split(/\s+/).filter(Boolean));
      for (const c of m[3].split(".").filter(Boolean)) if (!have.has(c)) return false;
    }
    return true;
  };
  const selectorMatches = (el, sel) => {
    const parts = sel.split(/\s+/).filter(Boolean);
    if (!parts.length || parts.length > 4 || !matchSimple(el, parts[parts.length - 1])) return false;
    let node = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (node && !matchSimple(node, parts[i])) node = node.parentElement;
      if (!node) return false;
      node = node.parentElement;
    }
    return true;
  };
  const rulePaint = el => {
    let color = "", bg = "", cs = -1, bs = -1;
    for (let i = 0; i < colorRules.length; i++) {
      const r = colorRules[i];
      if (!selectorMatches(el, r.sel)) continue;
      const sp = r.spec * 10000 + i;
      if (r.color && sp >= cs) { color = r.color; cs = sp; }
      if (r.bg && sp >= bs) { bg = r.bg; bs = sp; }
    }
    return { color, bg };
  };
  const paintAt = el => {
    const inline = cssColors(safeCss(el.getAttribute("style") || ""));
    if (!inline.color && el.localName === "font") inline.color = normalizeCssColor(el.getAttribute("color") || "");
    const rule = rulePaint(el);
    return { color: inline.color || rule.color, bg: inline.bg || rule.bg };
  };
  const nearestPaint = el => {
    let color = "", bg = "";
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const p = paintAt(n);
      if (!color && p.color) color = p.color;
      if (!bg && p.bg) bg = p.bg;
      if ((color && bg) || n.localName === "body") break;
    }
    return { color, bg };
  };
  const withPaint = (el, css) => {
    const parts = css ? [css] : [];
    const near = nearestPaint(el);
    const joined = parts.join(";");
    if (near.color && !/(?:^|;)color:/.test(joined)) parts.push("color:" + near.color);
    if (near.bg && !/(?:^|;)background-color:/.test(joined)) parts.push("background-color:" + near.bg);
    return parts.join(";");
  };
  function parseColorRules(css) {
    css = String(css || "").slice(0, 300000).replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [];
    let i = 0;
    while (i < css.length && rules.length < 500) {
      while (i < css.length && /\s/.test(css[i])) i++;
      if (i >= css.length) break;
      if (css[i] === "}") { i++; continue; }
      if (css[i] === "@") {
        const semi = css.indexOf(";", i), brace = css.indexOf("{", i);
        if (brace < 0 || (semi >= 0 && semi < brace)) { i = semi < 0 ? css.length : semi + 1; continue; }
        i = brace + 1;
        continue;
      }
      const brace = css.indexOf("{", i);
      if (brace < 0) break;
      const end = css.indexOf("}", brace + 1);
      if (end < 0) break;
      const body = safeCss(css.slice(brace + 1, end), true);
      const paint = cssColors(body);
      const selText = css.slice(i, brace);
      i = end + 1;
      if (!paint.color && !paint.bg) continue;
      for (const part of selText.split(",")) {
        const sel = part.trim().toLowerCase().replace(/\s+/g, " ");
        if (!sel || sel.length > 120 || /[>+~[\]:]/.test(sel) || !selSpec(sel)) continue;
        rules.push({ sel, spec: selSpec(sel), color: paint.color, bg: paint.bg });
      }
    }
    return rules;
  }
  function inl(n, pre, depth = 0) {   // inline content -> the small HTML subset richInto() accepts (p / span style / br / a)
    if (depth > LIM.maxDepth) return "";
    let o = "";
    for (const c of n.childNodes) {
      if (c.nodeType === 3) o += esc(pre ? c.nodeValue : c.nodeValue.replace(/\s+/g, " ")).replace(/\n/g, "<br>");
      else if (c.nodeType === 1) {
        const t = c.localName; if (SKIP.has(t) || t === "img" || t === "image") continue;
        if (t === "br") { o += "<br>"; continue; }
        const s = inl(c, pre, depth + 1);
        const bits = [];
        if (SPN[t]) bits.push(SPN[t]);
        const safe = safeCss(c.getAttribute("style") || "");
        if (safe) bits.push(safe);
        let css = bits.join(";");
        const own = paintAt(c);
        if (own.color && !/(?:^|;)color:/.test(css)) css = css ? css + ";color:" + own.color : "color:" + own.color;
        if (own.bg && !/(?:^|;)background-color:/.test(css)) css = css ? css + ";background-color:" + own.bg : "background-color:" + own.bg;
        const wrapped = css ? '<span data-s="' + escAttr(css) + '">' + s + "</span>" : s;
        if (t === "a") { const h = safeHref(c.getAttribute("href") || ""); o += h ? '<a href="' + escAttr(h) + '">' + wrapped + "</a>" : wrapped; }
        else o += wrapped;
      }
    }
    return o;
  }
  const byTag = (el, name) => { const ns = el.getElementsByTagNameNS("*", name); return ns && ns.length ? ns : el.getElementsByTagName(name); };
  const first = (opf, t) => { const ns = opf.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", t); const x = ns && ns.length ? ns : opf.getElementsByTagName("dc:" + t); return [...x].map(e => e.textContent.replace(/\s+/g, " ").trim()).filter(Boolean); };
  async function parseEpub(buf) {
    let totalChapterBytes = 0;
    const zip = unzip(buf, LIM), txt = async (p, cap = LIM.chapterBytes) => {
      const b = await zip.read(p, cap);
      if (!b) return null;
      if ((totalChapterBytes += b.byteLength) > LIM.totalChapterBytes) {
        throw new UErr("This book is too large to open.");
      }
      return dec.decode(b);
    };
    const { opfPath, opfDoc: opf, spineEl } = await validateEpubStructure(zip);
    const items = {}, byPath = {};
    for (const it of byTag(opf, "item")) {
      const resolved = rp(opfPath, it.getAttribute("href") || "");
      if (!resolved) continue;
      const o = { path: resolved, type: it.getAttribute("media-type") || "", props: it.getAttribute("properties") || "" };
      items[it.getAttribute("id")] = byPath[o.path] = o;
    }
    const spine = [...byTag(opf, "itemref")]
      .slice(0, LIM.spine)
      .map(r => items[r.getAttribute("idref")])
      .filter(i => i && /html|xml/.test(i.type) && zip.has(i.path));
    if (!spine.length) throw new UErr("This EPUB has no readable chapters.");
    const blobs = new Map();
    async function blobOf(path, type) {
      if (!path) return "";
      if (blobs.has(path)) return blobs.get(path);
      let u = "";
      try {
        const t = (type || EXT[(path.split(".").pop() || "").toLowerCase()] || "").toLowerCase();
        let bytes = IMG_T.test(t) ? await zip.read(path, LIM.media) : null;
        if (bytes && t === "image/svg+xml") {
          bytes = sanitizeSvgBytes(bytes, LIM.maxDepth);
        }
        if (bytes && bytes.length <= LIM.media && (mediaBytes += bytes.length) <= LIM.mediaTotal) {
          u = URL.createObjectURL(new Blob([bytes], { type: t }));
          urls.push(u);
        }
      } catch {}
      blobs.set(path, u); return u;
    }
    // table of contents: EPUB 3 nav document first, NCX as a fallback
    let tocList = [];
    try {
      const nav = Object.values(items).find(i => /(^|\s)nav(\s|$)/.test(i.props)), ncx = spineEl && items[spineEl.getAttribute("toc")];
      if (nav && zip.has(nav.path)) {
        const navs = [...byTag(htmlDoc(await txt(nav.path)), "nav")];
        const n = navs.find(x => /(^|\s)toc(\s|$)/.test(x.getAttribute("epub:type") || x.getAttributeNS("http://www.idpf.org/2007/ops", "type") || "")) || navs[0];
        if (n) tocList = [...byTag(n, "a")].map(a => [hrefKey(nav.path, a.getAttribute("href")), a.textContent.replace(/\s+/g, " ").trim()]);
      }
      if (!tocList.length && ncx && zip.has(ncx.path)) tocList = [...byTag(xmlDoc(await txt(ncx.path)), "navPoint")].map(p => {
        const l = byTag(p, "text")[0], c = byTag(p, "content")[0];
        return [hrefKey(ncx.path, c && c.getAttribute("src")), l ? l.textContent.replace(/\s+/g, " ").trim() : ""]; });
    } catch { tocList = []; }
    tocList = tocList.filter(x => x[1]);
    // spine -> pages (chapters are cut into pages of about MAXC characters)
    const MAXC = 1800, pages = [], ids = {}, firstOf = {};
    let cur, pend = [], path = "", fileTr = {}, maxc = MAXC;
    const fresh = () => { cur = { html: "", text: "", len: 0, url: "", ch: "", imageUrl: "", video: null }; };
    const setVid = id => { if (cur.video && cur.video.id !== id) flush(); cur.video = { type: "youtube", id }; };
    const flush = () => { if (cur.html || cur.url || cur.imageUrl || cur.video) pages.push({ pageNumber: pages.length + 1, text: cur.text, spans: [], html: cur.html, links: [], chapter: tocList.length ? "" : cur.ch, url: cur.url || null, imageUrl: cur.imageUrl || "", video: cur.video || null, style: { align: "left" }, tr: null }); fresh(); };
    const place = () => { pend.forEach(k => { if (!(k in ids)) ids[k] = pages.length; }); pend = []; };
    fresh();
    function walk(n, imgs, depth = 0) {
      if (depth > LIM.maxDepth || pages.length >= LIM.pages) return;
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        const t = c.localName;
        const yv = vidOf(c); if (yv) setVid(yv);                    // YouTube marker / iframe / link -> this page's video
        if (c.hasAttribute("data-eb-tr")) { const ln = (c.getAttribute("data-eb-tr") || "").trim().slice(0, 40); if (ln && !isForbiddenKey(ln) && (ln in fileTr || Object.keys(fileTr).length < LIM.langs)) fileTr[ln] = trOf(c); continue; }
        if (c.hasAttribute("data-eb-yt") || SKIP.has(t)) continue;
        if (c.id) pend.push(path + "#" + c.id);
        if (t === "img" || t === "image") { addImg(c, imgs); continue; }
        if (BLK.has(t)) block(c, t, imgs); else walk(c, imgs, depth + 1);
      }
    }
    function addImg(c, imgs) {
      const o = imgs.get(c); if (!o || (!o.u && !o.ext)) return;
      if (cur.len || cur.url || cur.imageUrl) flush();
      place(); cur.url = o.u; cur.imageUrl = o.ext;
    }
    const pCss = (c, t) => withPaint(c, /^h[1-6]$/.test(t) ? [HEAD[t], safeCss(c.getAttribute("style") || "", true)].filter(Boolean).join(";") : safeCss(c.getAttribute("style") || "", true));
    function trOf(sec) {   // one hidden translation block -> { text, html, spans, links, chapter } in the reader's small HTML subset
      let html = "", text = "", n = 0;
      (function w(x, depth) {
        if (depth > LIM.maxDepth) return;
        for (const c of x.childNodes) {
          if (c.nodeType !== 1 || ++n > LIM.nodes) continue;
          const t = c.localName; if (SKIP.has(t)) continue;
          if (BLK.has(t)) { const tx = c.textContent.replace(/\s+/g, " ").trim(); if (!tx) continue; const css = pCss(c, t); html += "<p" + (css ? ' data-s="' + css + '"' : "") + ">" + (t === "li" ? "• " : "") + inl(c, t === "pre") + "</p>"; text += (text ? "\n" : "") + tx; }
          else w(c, depth + 1);
        }
      })(sec, 0);
      return { text: text.slice(0, LIM.text), html: html.slice(0, LIM.html), spans: [], links: [], chapter: (sec.getAttribute("data-eb-ch") || "").slice(0, 200) };
    }
    function block(c, t, imgs) {
      const text = c.textContent.replace(/\s+/g, " ").trim(), head = /^h[1-6]$/.test(t);
      c.querySelectorAll("[id]").forEach(x => pend.push(path + "#" + x.id));
      if (text) { if ((cur.len && maxc !== Infinity && /^h[12]$/.test(t)) || (cur.len && cur.len + text.length > maxc)) flush(); }
      c.querySelectorAll("img,image").forEach(x => addImg(x, imgs));
      c.querySelectorAll("a[href],iframe,[data-eb-yt]").forEach(x => { const y = vidOf(x); if (y) setVid(y); });
      if (!text) return;
      place();
      if (head && !cur.ch && /^h[1-3]$/.test(t)) cur.ch = text.slice(0, 120);
      const css = pCss(c, t);
      cur.html += "<p" + (css ? ' data-s="' + css + '"' : "") + ">" + (t === "li" ? "• " : "") + inl(c, t === "pre") + "</p>";
      cur.text += (cur.text ? "\n" : "") + text; cur.len += text.length;
    }
    async function chapterColorRules(doc, basePath) {
      let css = "";
      for (const s of byTag(doc, "style")) css += "\n" + (s.textContent || "");
      for (const l of byTag(doc, "link")) {
        const rel = (l.getAttribute("rel") || "").toLowerCase();
        const type = (l.getAttribute("type") || "").toLowerCase();
        const href = (l.getAttribute("href") || "").trim();
        if (!href || /^(https?:|\/\/|data:)/i.test(href)) continue;
        if (rel && !/(^|\s)stylesheet(\s|$)/.test(rel) && type !== "text/css") continue;
        if (!rel && type !== "text/css") continue;
        const p = rp(basePath, href);
        if (!p || !zip.has(p)) continue;
        try {
          const b = await zip.read(p, LIM.chapterBytes);
          if (b) css += "\n" + dec.decode(b);
        } catch {}
      }
      return parseColorRules(css);
    }
    for (const it of spine) {
      if (pages.length >= LIM.pages) break;
      path = it.path; pend = [path]; firstOf[path] = pages.length;
      let doc; try { doc = htmlDoc(await txt(path)); } catch (e) { if (e instanceof UErr) throw e; continue; }
      const body = doc.body || doc.documentElement; if (!body) continue;
      const imgs = new Map();   // load this chapter's pictures first, so the walk below stays synchronous
      for (const im of body.querySelectorAll("img,image")) { const h = im.getAttribute("src") || im.getAttribute("href") || im.getAttribute("xlink:href"); if (!h) continue;
        const ext = httpsUrl(im.getAttribute("data-eb-img-src") || "", getRemoteImgHosts());   // remote picture recorded by EPUB Packer
        if (/^https?:\/\//i.test(h.trim())) { imgs.set(im, { u: "", ext: ext || httpsUrl(h, getRemoteImgHosts()) }); continue; }   // external <img src="https://...">
        const p = rp(path, h); imgs.set(im, { u: await blobOf(p, (byPath[p] || {}).type), ext }); }
      fileTr = {}; maxc = body.querySelector("[data-eb-tr]") ? Infinity : MAXC;   // a multi-language page file stays ONE page, so every language lines up
      colorRules = await chapterColorRules(doc, path);
      try { walk(body, imgs); flush(); }
      finally { colorRules = []; }
      const fp = pages[firstOf[path]];
      if (fp && Object.keys(fileTr).length && firstOf[path] < pages.length) fp.tr = Object.assign(fp.tr || {}, fileTr);
    }
    if (!pages.length) throw new UErr("No readable text was found in this EPUB.");
    tocList.forEach(([k, label]) => {
      let i = k in ids ? ids[k] : firstOf[k.split("#")[0]];
      if (i === undefined) return; i = Math.min(i, pages.length - 1);
      if (!pages[i].chapter) pages[i].chapter = label.slice(0, 200);
    });
    // multi-language / audio / author photo / watermark written by EPUB Packer (<meta property="eb:...">)
    const eb = {};
    for (const m of byTag(opf, "meta")) { const k = m.getAttribute("property") || ""; if (k.startsWith("eb:") && !(k in eb)) eb[k] = (m.textContent || "").trim(); }
    const jsonOf = k => { try { return eb[k] && eb[k].length < 400000 ? JSON.parse(eb[k]) : null; } catch { return null; } };
    const cl = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, 40);
    let ebLangs = jsonOf("eb:langs"); ebLangs = Array.isArray(ebLangs) ? ebLangs.map(cl).filter((n, i, a) => n && n !== "__proto__" && a.findIndex(z => z.toLowerCase() === n.toLowerCase()) === i).slice(0, LIM.langs) : [];   // case-insensitive: "English" and "english" share one bookmark slice, so they must be one language
    if (ebLangs.length < 2) ebLangs = [];
    const ebTitles = {}; { const T = jsonOf("eb:titles"); if (T && typeof T === "object") ebLangs.forEach(n => { if (Object.hasOwn(T, n) && typeof T[n] === "string") ebTitles[n] = T[n].trim().slice(0, 300); }); }
    const ebCur = ebLangs.includes(cl(eb["eb:lang"])) ? cl(eb["eb:lang"]) : "";
    const ebWm = (eb["eb:watermark"] || "").slice(0, 60);
    let ebAuth = ""; if (eb["eb:author-image"]) { const ap = rp(opfPath, eb["eb:author-image"]); ebAuth = await blobOf(ap, (byPath[ap] || {}).type); }
    const audBlobs = new Map();
    async function audioOf(ref) {   // https link, or a file inside the EPUB -> a playable URL ("" if unusable)
      ref = String(ref || "").trim(); if (!ref) return "";
      if (/^https?:\/\//i.test(ref)) return httpsUrl(ref, getRemoteAudioHosts());
      const ap = zip.has(ref) ? ref : rp(opfPath, ref);   // manifest paths are already inside the book; eb:audio paths are relative to the OPF
      if (!ap) return "";
      if (audBlobs.has(ap)) return audBlobs.get(ap);
      let u = "";
      try {
        const it = byPath[ap], t = ((it && it.type) || AUD_EXT[(ap.split(".").pop() || "").toLowerCase()] || "").toLowerCase().split(";")[0];
        const bytes = AUD_MIME.test(t) && zip.has(ap) ? await zip.read(ap) : null;
        if (bytes && bytes.length <= LIM.media && (mediaBytes += bytes.length) <= LIM.mediaTotal) { u = URL.createObjectURL(new Blob([bytes], { type: t })); urls.push(u); audOwn.add(u); }
      } catch {}
      audBlobs.set(ap, u); return u;
    }
    let ebAudio = "";
    { const A = jsonOf("eb:audio");
      if (A && typeof A === "object" && !Array.isArray(A)) {
        const keys = ebLangs.length ? ebLangs : Object.keys(A).slice(0, 1), o = {};
        for (const n of keys) if (Object.hasOwn(A, n)) { const u = await audioOf(A[n]); if (u) o[n] = u; }
        const vals = Object.values(o);
        ebAudio = !ebLangs.length ? (vals[0] || "") : vals.length ? o : "";
      } else {   // any other EPUB 3 with an audio file in its manifest: use the first one for the whole book
        const ai = Object.values(items).find(i => /^audio\//i.test(i.type) && zip.has(i.path)); if (ai) ebAudio = await audioOf(ai.path);
      }
    }
    // metadata + cover
    let cover = ""; const ci = Object.values(items).find(i => /(^|\s)cover-image(\s|$)/.test(i.props));
    const cm = [...byTag(opf, "meta")].find(m => m.getAttribute("name") === "cover");
    const co = ci || (cm && items[cm.getAttribute("content")]); if (co) cover = await blobOf(co.path, co.type);
    const ids2 = first(opf, "identifier");
    const ctr = [...opf.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "contributor")].map(e => [e.getAttribute("opf:role") || "", e.textContent.replace(/\s+/g, " ").trim()]).filter(x => x[1]);
    const isDes = r => /^(bkd|ill|cov|dsr)$/.test(r);
    const meta = { id: (ids2[0] || first(opf, "title")[0] || "book").slice(0, 80), title: (first(opf, "title")[0] || "").slice(0, 300), author: first(opf, "creator").join(", ").slice(0, 120),
      lang: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(first(opf, "language")[0] || "") ? first(opf, "language")[0] : "", watermark: ebWm, titleOnly: !cover, cover, authorImage: ebAuth, langs: ebLangs, titles: ebTitles, curLang: ebCur, audio: ebAudio,
      authorInfo: { publisher: first(opf, "publisher")[0] || "", isbn: (ids2.find(x => /isbn/i.test(x) || /^\d{10}(\d{3})?$/.test(x.replace(/[-\s]/g, ""))) || "").replace(/^urn:isbn:/i, ""), pubDate: (first(opf, "date")[0] || "").slice(0, 10),
        language: first(opf, "language").join(", "), editor: ctr.filter(x => !isDes(x[0])).map(x => x[1]).join(", "), design: ctr.filter(x => isDes(x[0])).map(x => x[1]).join(", "), copyrights: first(opf, "rights")[0] || "", tags: first(opf, "subject").join(", ") } };
    meta.ownLang = ebLangs.length ? (ebCur || ebLangs[0]) : "";
    pages.forEach(p => {   // translation keys -> the canonical names from eb:langs (case/space-insensitive); unknown ones are dropped
      if (!p.tr) return;
      if (!ebLangs.length) { p.tr = null; return; }
      const t = {}; Object.keys(p.tr).forEach(k => { const kk = k.replace(/\s+/g, " ").trim().toLowerCase(), c = ebLangs.find(n => n.toLowerCase() === kk); if (c && !(c in t)) t[c] = p.tr[k]; });
      p.tr = t;
    });
    if (ebLangs.length) { const own = meta.ownLang; pages.forEach(p => { p.tr = p.tr || {}; p.tr[own] = { text: p.text, spans: [], html: p.html, links: [], chapter: p.chapter || "" }; }); }
    return { meta, pages };
  }
  /* ---------- open / show / close ---------- */
  async function open(buffer) {
    if (opening) throw new UErr("A book is already opening. Please wait.");
    opening = true;
    try {
      audStop(); wmHide(); release();
      if (typeof DecompressionStream !== "function") throw new UErr("This browser is too old to open books. Please update it.");
      if (buffer.byteLength > LIM.file) throw new UErr("This file is too large to open.");
      let data; try { data = await parseEpub(buffer); } catch (e) { throw e instanceof UErr ? e : new UErr("This EPUB could not be read. The file may be damaged."); }
      book = { meta: data.meta, pages: data.pages };
      await addInfoPage();
      initLang(); audSync();
      loadMarks(); loadLine(); toc.hidden = true; buildPanel();
      show();
      setWatermark(book.meta.watermark || "");
      let at = readValidatedPosition(book.meta.id, book.pages);
      go(Math.max(0, Math.min(book.pages.length - 1, at)));
      emit("reader:open", { title: book.meta.title, id: book.meta.id, pages: book.pages.length });
    } finally { opening = false; }
  }
  /* ---------- author & book details: a virtual first page (left page of the opening spread) ---------- */
  const IMG_MIME = /^image\/(png|jpe?g|webp|gif|avif)$/i;
  const IMG_OK = v => typeof v === "string" && (/^blob:/i.test(v) || (v.length <= LIM.media * 1.4 && /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(v)));
  const INFO_ROWS = [["publisher", "Publisher"], ["isbn", "ISBN"], ["pubDate", "Publication Date"], ["language", "Language"],
    ["editor", "Editor"], ["design", "Graphic Design"], ["copyrights", "Copyrights"], ["tags", "Tags"]];
  async function addInfoPage() {
    const m = book.meta, raw = m.authorInfo && typeof m.authorInfo === "object" ? m.authorInfo : {};
    const rows = INFO_ROWS.map(([k, l]) => [l, String(raw[k] == null ? "" : raw[k]).trim().slice(0, 200)]).filter(r => r[1]);
    let photo = null;
    if (IMG_OK(m.authorImage)) { try { photo = /^blob:/i.test(m.authorImage) ? m.authorImage : await dataUrlToObjectUrl(m.authorImage, IMG_MIME); urls.push(photo); } catch { photo = null; } }
    if (!rows.length && !photo && !IMG_OK(m.cover)) return;                       // old books: nothing changes
    book.pages.unshift({ pageNumber: 0, info: { name: String(m.author || "").trim().slice(0, 120), photo, rows },
      text: "", spans: [], html: "", links: [], chapter: "", url: null, style: { align: "center" } });
  }
  function buildInfoCard(info) {
    const card = document.createElement("div"); card.className = "eb-info";
    const inn = document.createElement("div"); inn.className = "ni-in"; card.appendChild(inn);
    if (info.photo) { const im = document.createElement("img"); im.className = "ni-photo"; im.src = info.photo; im.alt = info.name || "Author"; im.draggable = false; inn.appendChild(im); }
    if (info.name) { const h = document.createElement("h2"); h.className = "ni-name"; h.textContent = info.name; inn.appendChild(h); }
    info.rows.forEach(([l, v]) => {
      const d = document.createElement("div"); d.className = "ni-row";
      const b = document.createElement("b"); b.textContent = l + ":"; d.append(b, document.createTextNode(" " + v)); inn.appendChild(d);
    });
    return card;
  }
  // opening page style: "auto" = follow the book (meta.titleOnly), "title" = title only, "cover" = cover + title
  const openMode = "auto";
  const titleOnlyNow = () => openMode === "title" || (openMode === "auto" && !(book && book.meta && book.meta.titleOnly === false));
  function fillInfoRight(story) {                              // right page of the opening spread: cover + title
    story.textContent = "";
    const m = book.meta;
    const only = titleOnlyNow();
    $("txt").classList.toggle("ni-only", only);
    if (!only && IMG_OK(m.cover)) { const im = document.createElement("img"); im.className = "ni-cover"; im.src = m.cover; im.alt = ""; im.draggable = false; story.appendChild(im); }
    const t = document.createElement("p"); t.className = "ni-title" + (only ? " big" : ""); t.textContent = m.title || ""; story.appendChild(t);
    if (!only) { const hint = document.createElement("p"); hint.className = "ni-hint"; hint.textContent = "› ›"; story.appendChild(hint); }
  }
  /* portrait / narrow screens: the opening spread becomes two steps on page 0: author details, then the title page */
  let tv = false;                                              // true = showing the title step of page 0
  const hasSplit = () => !!(book && book.pages[0] && book.pages[0].info) && !isWide();
  function syncStep() {
    if (!book || !book.pages[idx]) return;
    const info = !!book.pages[idx].info;
    if (!info || isWide()) tv = false;
    $("book").classList.toggle("is-title", info && tv);
    if (info) { fillInfoRight($("story")); $("txt").scrollTop = 0; }
    $("ind").textContent = info ? (tv ? "Title" : "About the author") : $("ind").textContent;
    $("prev").disabled = idx === 0 && !tv;
  }
  const hasInfo = () => !!(book && book.pages[0] && book.pages[0].info);          // virtual author page sits at index 0
  const pageNo = () => { const off = hasInfo() ? 1 : 0; return { n: idx + 1 - off, total: book.pages.length - off, off }; };
  // label for ANY page index (chapters / bookmarks / reading line): identical to the numbers in the footer indicator
  const pgLabel = i => hasInfo() ? (i === 0 ? "Author" : "Page " + i) : "Page " + (i + 1);
  function indText(ch) {
    const q = pageNo();
    if (q.off && idx === 0) return "About the author";
    return `Page ${q.n} / ${q.total}` + (ch ? " · " + (ch.length > 24 ? ch.slice(0, 23) + "…" : ch) : "");
  }
  const loadBookFromFile = async (file) => open(await file.arrayBuffer());
  function bookUrl(src) {
    let u; try { u = new URL(String(src), location.href); } catch { throw new UErr("Invalid book address."); }
    if (!/^https?:$/.test(u.protocol) || u.origin !== location.origin || u.username || u.password) throw new UErr("Books can only be opened from this site.");
    if (!getBookPrefixes().some(p => u.pathname.startsWith(p.endsWith("/") ? p : p + "/")) || !/\.(epub|nbe)$/i.test(u.pathname)) throw new UErr("This book address is not allowed.");
    return u.href;
  }
  async function fetchBook(src) {   // cookies are sent (same-origin) so the server can authorise; the response is size-capped while streaming
    const url = bookUrl(src);
    let r; try { r = await fetch(url, { credentials: "same-origin", cache: "no-store", referrerPolicy: "same-origin" }); }
    catch { throw new UErr("Could not download the book. Check your connection."); }
    if (new URL(r.url).origin !== location.origin) throw new UErr("Books can only be opened from this site.");   // e.g. redirected to an outside login page
    if (r.status === 401 || r.status === 403) throw new UErr("Please log in with the account that owns this book.");
    if (!r.ok) throw new UErr("Download failed (" + r.status + ").");
    if (/^text\/html/i.test(r.headers.get("content-type") || "")) throw new UErr("The server did not return a book. Are you logged in?");
    if (+r.headers.get("content-length") > LIM.file) throw new UErr("This file is too large to open.");
    if (!r.body) { const ab = await r.arrayBuffer(); if (ab.byteLength > LIM.file) throw new UErr("This file is too large to open."); return new Uint8Array(ab); }
    const rd = r.body.getReader(), parts = []; let n = 0;
    for (;;) {
      const { done, value } = await rd.read(); if (done) break;
      n += value.length; if (n > LIM.file) { try { await rd.cancel(); } catch {} throw new UErr("This file is too large to open."); }
      parts.push(value);
    }
    const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  async function loadBookFromUrl(url) { return open((await fetchBook(url)).buffer); }
  // keep the screen awake while reading (where supported)
  let wake = null;
  async function keepAwake(on) {
    try {
      if (on) { if ("wakeLock" in navigator && !wake) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } }
      else if (wake) { const w = wake; wake = null; await w.release(); }
    } catch { wake = null; }
  }
  onDoc("visibilitychange", () => { if (book && document.visibilityState === "visible") keepAwake(true); });
  // the phone's Back button closes the book instead of leaving the page
  onWin("popstate", () => { if (book) close(true); });

  function show() {
    host.classList.add("reading"); document.body.classList.add("nb-epub-reading");
    try { if (!(history.state && history.state.eb)) history.pushState({ eb: 1 }, ""); } catch {}
    keepAwake(true);
    const showcaseOpen = $("showcase-section");
    if (showcaseOpen) showcaseOpen.style.display = "none";
    R.style.display = "flex";
    $("readerTitle").textContent = book.meta.title || "EPUB Reader";
    document.title = book.meta.title || "EPUB Reader";
    updateLayout();
    R.scrollIntoView({ block: "nearest" });
    R.focus({ preventScroll: true });
    if (touchUI.matches) hintHide();
  }
  function close(fromPop) {
    const wasOpen = !!book;
    tv = false; wmHide(); closePop(); clearTimeout(lpT);
    setToc(false); setMode(false); ribbon.hidden = true;
    host.classList.remove("reading"); document.body.classList.remove("nb-epub-reading");
    R.classList.remove("chrome-off", "tools-open"); hintHide();
    try { if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch {}
    keepAwake(false);
    if (fromPop !== true) { try { if (history.state && history.state.eb) history.back(); } catch {} }
    $("img").removeAttribute("src");
    audStop();
    release();
    flush();
    R.style.display = "none";
    const showcase = $("showcase-section");
    if (showcase) showcase.style.display = "block";
    document.title = BASE_TITLE;
    if (wasOpen) emit("reader:close", {});
    msg(""); queued = null; setWatermark("");
    $("triggerRead")?.focus?.();
  }

  /* ---------- layout: two-page spread when the reader itself is wide ---------- */
  function isWide() {
    const s = $("stage");
    return s.clientHeight > 0 && s.clientWidth >= 480 && s.clientWidth / s.clientHeight >= 1.25;
  }
  function updateLayout() { R.classList.toggle("wide", isWide()); }
  const stageRo = new ResizeObserver(() => { updateLayout(); if (book && !turning) { flush(); if (book.pages[idx] && book.pages[idx].info) syncStep(); wmReflowSoon(); } });
  stageRo.observe($("stage"));
  observers.push(stageRo);

  /* ---------- page-turn animations ---------- */
  function cloneKeep(src) {   // deep clone that re-applies inline styles through the CSSOM, so a strict style-src (no 'unsafe-inline') can never strip them from the copy
    const dst = src.cloneNode(true);
    try {
      const a = [src, ...src.querySelectorAll("*")], b = [dst, ...dst.querySelectorAll("*")];
      for (let i = 0; i < a.length && i < b.length; i++) { const x = a[i].style, y = b[i].style; if (x && y && x.cssText && y.cssText !== x.cssText) y.cssText = x.cssText; }
    } catch {}
    return dst;
  }
  let sheetCurl = null, curlRun = 0;
  function closeSheet() {
    if (sheetCurl) { sheetCurl.destroy(); sheetCurl = null; }
  }
  function bookBox() {
    const s = $("stage").getBoundingClientRect(), b = $("book").getBoundingClientRect();
    return { x: b.left - s.left, y: b.top - s.top, w: b.width, h: b.height };
  }
  function fullFace(snap) {
    const box = document.createElement("div"); box.className = "page-curl-face";
    box.appendChild(cloneKeep(snap.node));
    return box;
  }
  function halfFace(snap, side) {
    const box = document.createElement("div"); box.className = "page-curl-face";
    box.appendChild(halfOf(snap, side));
    return box;
  }
  function clearCurlLayers() {
    $("stage").querySelectorAll(".page-curl,.curl-cover,.curl-under,.under-page").forEach(n => n.remove());
  }
  function playSheet(curl, target, dur, done) {
    const run = ++curlRun;
    sheetCurl = curl;
    turning = true; flipDone = done;
    flipTimer = setTimeout(() => { if (run === curlRun) finishFlip(); }, dur + 140);
    curl.animateTo(target, dur).then(() => { if (run === curlRun && turning) finishFlip(); });
  }
  function turn(forward) {
    const stage = $("stage"), live = $("book");
    stage.querySelectorAll(".leaf,.under-shadow,.under-page,.dleaf,.sp,.page-curl").forEach(n => n.remove());
    stagePeek(0); closeSheet();
    const snap = snapBook();
    const box = bookBox();
    const oldScroll = $("txt").scrollTop;
    const face = fullFace(snap);
    const sc = face.querySelector(".txt"); if (sc) sc.scrollTop = oldScroll;
    live.style.visibility = "";
    const curl = mountPageCurl({
      parent: stage, x: box.x, y: box.y, w: box.w, h: box.h,
      hinge: "left", front: face, back: null, grip: forward ? 0.8 : 0.22
    });
    const dur = 1200;
    playSheet(curl, 1, dur, () => { closeSheet(); live.style.visibility = ""; });
  }
  function turnBack(snapOld) {
    const stage = $("stage"), live = $("book");
    stage.querySelectorAll(".leaf,.under-shadow,.under-page,.dleaf,.sp,.page-curl").forEach(n => n.remove());
    stagePeek(0); closeSheet();
    const under = document.createElement("div");
    under.className = "under-page";
    under.setAttribute("aria-hidden", "true");
    under.appendChild(cloneKeep(snapOld.node));
    const ut = under.querySelector(".txt"); if (ut) ut.scrollTop = snapOld.top;
    stage.appendChild(under);
    live.style.visibility = "hidden";
    const box = bookBox();
    const curl = mountPageCurl({
      parent: stage, x: box.x, y: box.y, w: box.w, h: box.h,
      hinge: "left", front: fullFace(snapBook()), back: null, grip: 0.78
    });
    curl.set(1);
    const dur = 1100;
    playSheet(curl, 0, dur, () => { closeSheet(); under.remove(); live.style.visibility = ""; });
  }

  /* ---------- text styling: the book's per-page style + the reader's own overrides ---------- */
  const OV0 = { align: "", font: "", italic: false, color: "", bg: "" };
  let ov = { ...OV0 };
  const hex = v => /^#[0-9a-fA-F]{6}$/.test(v) ? v : "";
  const cleanStyle = s => {
    s = s || {};
    return { align: ["left", "center", "right", "justify"].includes(s.align) ? s.align : "left",
      color: hex(s.color), bg: hex(s.bg), size: Math.min(2, Math.max(0.6, Number(s.size) || 1)),
      bold: !!s.bold, italic: !!s.italic, font: s.font === "sans" ? "sans" : "serif" };
  };
  const inkFor = h => { const n = parseInt(h.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255; return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? "#1c2350" : "#ffffff"; };
  /* ---------- legibility: the book's colours are kept only while they stay readable where they are actually drawn ---------- */
  const MIN_BODY = 4.5, MIN_LARGE = 3;   // WCAG AA: 4.5 for normal text, 3 for large text (>= 24px, or >= 18.66px bold)
  const lum = h => { const n = parseInt(h.slice(1), 16), f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const dark = () => themeRoot.dataset.theme === "dark";
  const themeBg = () => dark() ? "#0d0d0d" : "#ffffff";      // = --panel
  const themeInk = () => dark() ? "#f5f5f5" : "#1c2350";     // = --ink
  const tagColors = (el, css) => {                            // remember the author's colours so they can be re-checked when theme / tone / size changes
    const c = /(?:^|;)color:(#[0-9a-f]{6})/.exec(css), b = /(?:^|;)background-color:(#[0-9a-f]{6})/.exec(css);
    if (c) el.dataset.c = c[1]; if (b) el.dataset.bg = b[1];
  };
  const needFor = el => {   // threshold from the size / weight the text is really drawn at (A+ / A-, bold toggle, <span font-size>)
    let px = 0, w = 400;
    try { const cs = getComputedStyle(el); px = parseFloat(cs.fontSize) || 0; w = parseInt(cs.fontWeight, 10) || 400; } catch {}
    return px >= 24 || (px >= 18.66 && w >= 700) ? MIN_LARGE : MIN_BODY;
  };
  const rgbOf = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const hexOf = a => "#" + a.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
  const bestInk = bg => contrast("#1c2350", bg) >= contrast("#ffffff", bg) ? "#1c2350" : "#ffffff";
  function legible(c, bg, min) {   // keeps the author's hue: slide toward the readable ink in 5% steps until it passes
    const r0 = contrast(c, bg); if (r0 >= min) return c;
    const a = rgbOf(c), ink = bestInk(bg), z = rgbOf(ink);
    if (r0 < 2) return ink;   // practically invisible (white on yellow, same colour twice…): a mistake, not a style → plain ink
    for (let t = 0.05; t < 1; t += 0.05) { const m = hexOf(a.map((v, i) => v + (z[i] - v) * t)); if (contrast(m, bg) >= min) return m; }
    return ink;
  }
  function recolor(story, base, ink, lockInk) {
    story.style.setProperty("--lnk", contrast("#0b4fa8", base) >= contrast("#7ab8ff", base) ? "#0b4fa8" : "#7ab8ff");   // link colour follows the page, not the theme
    const walk = (el, bg, fg) => {
      for (const c of el.children) {
        if (c.nodeName === "BR") continue;
        if (c.nodeName === "A") { walk(c, bg, fg); continue; }
        const ownC = lockInk ? "" : (c.dataset.c || ""), ownB = c.dataset.bg || "", b = ownB || bg;
        let f = ownC || fg, set = lockInk ? ink : ownC;
        if (!lockInk && (ownC || ownB)) { const nf = legible(f, b, needFor(c)); if (nf !== f) { f = nf; set = nf; } }
        c.style.color = set;
        walk(c, b, f);
      }
    };
    walk(story, base, ink);
  }
  function styleTxt(txt, story, raw) {
    const st = cleanStyle(raw);
    const align = ov.align || st.align, font = ov.font || st.font;
    const bg = ov.bg || st.bg, base = bg || themeBg();
    story.style.textAlign = align;
    story.style.fontWeight = st.bold ? "700" : "";
    story.style.fontStyle = (ov.italic || st.italic) ? "italic" : "";
    story.style.fontFamily = font === "sans" ? 'system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans Sinhala","Nirmala UI",sans-serif' : "";
    story.style.setProperty("--ps", st.size);                   // size + weight first: the threshold depends on them
    txt.style.background = bg;
    let color = ov.color || (st.color ? legible(st.color, base, needFor(story)) : "");   // the reader's own colour choice always wins
    if (!color && bg) color = inkFor(bg);
    story.style.color = color;
    const bk = $("book");                                       // the author/title cards follow the same page colours
    if (bg) { bk.style.setProperty("--info-bg", bg); bk.style.setProperty("--info-ink", color); bk.style.setProperty("--info-name", color); }
    else ["--info-bg", "--info-ink", "--info-name"].forEach(k => bk.style.removeProperty(k));
    recolor(story, base, color || themeInk(), !!ov.color);
  }
  // Rich story text: the .epub carries a small whitelisted HTML subset (<p>, <span style>, <br>, <a>).
  // Everything is re-built element by element here, so nothing else in the file can ever reach the page.
  function richInto(story, html) {
    const doc = new DOMParser().parseFromString("<!doctype html><body>" + String(html).slice(0, LIM.html), "text/html");
    let nodes = 0;
    const inline = (parent, node, depth) => {
      if (depth > Math.min(8, LIM.maxDepth)) return;
      node.childNodes.forEach(c => {
        if (++nodes > LIM.nodes) return;
        if (c.nodeType === 3) parent.appendChild(document.createTextNode(c.nodeValue));
        else if (c.nodeName === "BR") parent.appendChild(document.createElement("br"));
        else if (c.nodeName === "A" && depth < 8) {
          const u = safeHref(c.getAttribute("href"));
          if (u) { const a = document.createElement("a"); a.href = u; a.target = "_blank"; a.rel = "noopener noreferrer nofollow"; inline(a, c, depth + 1); parent.appendChild(a); }
          else inline(parent, c, depth + 1);
        }
        else if (c.nodeName === "SPAN" && depth < 8) {
          const s = document.createElement("span"), css = safeCss(c.getAttribute("data-s") ?? c.getAttribute("style")); s.style.cssText = css; tagColors(s, css);
          inline(s, c, depth + 1); parent.appendChild(s);
        }
      });
    };
    doc.body.childNodes.forEach(c => {
      if (c.nodeName !== "P" || ++nodes > LIM.nodes) return;
      const p = document.createElement("p"), css = safeCss(c.getAttribute("data-s") ?? c.getAttribute("style"), true); p.style.cssText = css; tagColors(p, css);
      inline(p, c, 0); story.appendChild(p);
    });
  }
  function fillStory(story, text, spans, html) {
    story.textContent = "";
    if (typeof html === "string" && html) { try { richInto(story, html); } catch (e) { story.textContent = ""; } if (story.firstChild) return; }
    // older books (no html): plain text, plus colour spans [{ s, e, color }] if present
    text = String(text || "");
    const sp = (Array.isArray(spans) ? spans : [])
      .map(x => ({ s: (x && x.s) | 0, e: (x && x.e) | 0, c: x && /^#[0-9a-fA-F]{6}$/.test(x.color) ? x.color : "" }))
      .filter(x => x.c && x.s < x.e).sort((a, b) => a.s - b.s);
    let pos = 0;
    text.split(/(\n+)/).forEach(part => {
      const start = pos; pos += part.length;
      if (!part.trim()) return;
      const el = document.createElement("p"); let cur = start;
      sp.forEach(x => {
        const a = Math.max(x.s, start), b = Math.min(x.e, pos);
        if (a >= b || a < cur) return;
        if (a > cur) el.appendChild(document.createTextNode(text.slice(cur, a)));
        const c = document.createElement("span"); c.style.color = x.c; c.dataset.c = x.c; c.textContent = text.slice(a, b);
        el.appendChild(c); cur = b;
      });
      if (cur < pos) el.appendChild(document.createTextNode(text.slice(cur, pos)));
      el.normalize(); story.appendChild(el);
    });
  }
  const srcOf = p => httpsUrl(p.imageUrl, getRemoteImgHosts()) || p.url;
  const vidId = p => isYoutubeAllowed() && p.video && p.video.type === "youtube" && YT_ID.test(p.video.id || "") ? p.video.id : "";
  function clearVid() { $("art").querySelectorAll(".eb-vid,.eb-play,.eb-info").forEach(x => x.remove()); }
  function applyImg(p, n) {
    const img = $("img"), s = srcOf(p), has = !!s || !!vidId(p);
    $("book").classList.toggle("is-info", !!p.info);
    if (p.info) { $("book").classList.remove("no-art"); clearVid(); img.removeAttribute("src"); img.alt = ""; $("art").appendChild(buildInfoCard(p.info)); return; }
    $("book").classList.toggle("no-art", !has);
    clearVid();
    if (s) {
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      img.loading = "lazy";
      img.onload = () => {
        if (img.naturalWidth * img.naturalHeight > LIM.maxImagePixels) {
          img.removeAttribute("src");
          if (!vidId(p)) $("book").classList.add("no-art");
        }
      };
      img.onerror = () => {   // remote image failed: use the stored (packed) picture, or hide the art if there is none
        img.onerror = null;
        if (p.url && img.src !== p.url) img.src = p.url;
        else if (!p.url) { img.removeAttribute("src"); if (!vidId(p)) $("book").classList.add("no-art"); }
      };
      img.src = s; img.alt = "Page " + n;
    } else { img.onload = null; img.removeAttribute("src"); img.alt = ""; }
    const vid = vidId(p);
    if (vid) {
      const box = document.createElement("div"); box.className = "eb-vid";
      const fr = document.createElement("iframe");
      fr.src = "https://www.youtube-nocookie.com/embed/" + vid + "?rel=0&playsinline=1";
      fr.title = "YouTube video";
      fr.allow = "encrypted-media; picture-in-picture; fullscreen";
      fr.allowFullscreen = true;
      fr.loading = "lazy";
      fr.referrerPolicy = "strict-origin-when-cross-origin";
      fr.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups");
      box.appendChild(fr); $("art").appendChild(box);
    }
  }
    const LANG_TAGS = { english: "en", sinhala: "si", sinhalese: "si", tamil: "ta", hindi: "hi", french: "fr", german: "de", spanish: "es", arabic: "ar", chinese: "zh", japanese: "ja", korean: "ko", russian: "ru", portuguese: "pt", italian: "it", urdu: "ur", bengali: "bn", malay: "ms", indonesian: "id", thai: "th", turkish: "tr" };
  function storyLang() {   // BCP-47 tag for the text on screen: the selected language when it can be told, else the file's own tag only for its own language
    const m = (book && book.meta) || {};
    if (!book || !book.lang) return m.lang || "";
    const k = normLang(book.lang);
    if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(k)) return k;
    if (Object.hasOwn(LANG_TAGS, k)) return LANG_TAGS[k];
    return m.ownLang && normLang(m.ownLang) === k ? (m.lang || "") : "";
  }
  const applyTxt = p => { if (p.info) fillInfoRight($("story")); else { $("txt").classList.remove("ni-only"); fillStory($("story"), p.text, p.spans, p.html); const lg = storyLang(); lg ? $("story").setAttribute("lang", lg) : $("story").removeAttribute("lang"); } styleTxt($("txt"), $("story"), p.style); $("txt").scrollTop = 0; paintLine(); paintWm(true); };
  const restyle = () => { if (book) styleTxt($("txt"), $("story"), book.pages[idx].style); };

  function flush() {
    if (curlDrag && !curlDrag.committed) abortCurlDrag();
    closeSheet();
    $("book").style.visibility = "";
    $("stage").querySelectorAll(".leaf,.dleaf,.sp,.under-shadow,.under-page,.page-curl").forEach(n => n.remove());
    if (pending) { const f = pending; pending = null; f(); }
  }

  /* Desktop: a real two-page spread; the leaf ALWAYS turns over the centre spine,
     with or without illustrations (a page without an image shows its text on both sides). */
  function snapBook() {                                   // frozen copy of the spread as it looks right now
    const c = cloneKeep($("book"));
    c.style.visibility = "";                              // the live book may be hidden while we copy it
    c.removeAttribute("id"); c.querySelectorAll("[id]").forEach(x => x.removeAttribute("id"));
    c.setAttribute("aria-hidden", "true"); noFrames(c);
    if (c.classList.contains("is-info")) { const im = c.querySelector(".art > img"); if (im) im.style.display = "none"; }
    return { node: c, top: $("txt").scrollTop };
  }
  function halfOf(snap, side) {                           // side "L" / "R": one half of a frozen spread
    const hs = document.createElement("div"); hs.className = "hs " + side;
    hs.appendChild(cloneKeep(snap.node)); hs._top = snap.top;
    return hs;
  }
  function spreadTurn(forward, snapA) {
    const stage = $("stage"), live = $("book"), snapB = snapBook();
    stage.querySelectorAll(".leaf,.under-shadow,.dleaf,.sp,.page-curl").forEach(n => n.remove());
    stagePeek(0); closeSheet();
    const cover = document.createElement("div"); cover.className = "sp curl-cover " + (forward ? "L" : "R");
    cover.setAttribute("aria-hidden", "true"); cover.appendChild(halfOf(snapA, forward ? "L" : "R"));
    const under = document.createElement("div"); under.className = "sp curl-under " + (forward ? "R" : "L");
    under.setAttribute("aria-hidden", "true"); under.appendChild(halfOf(snapB, forward ? "R" : "L"));
    live.style.visibility = "hidden";
    stage.append(cover, under);
    [[cover, snapA], [under, snapB]].forEach(([el, s]) => { const t = el.querySelector(".txt"); if (t) t.scrollTop = s.top; });
    const box = bookBox();
    const pageW = box.w / 2;
    const curl = mountPageCurl({
      parent: stage,
      x: forward ? box.x + pageW : box.x,
      y: box.y, w: pageW, h: box.h,
      hinge: forward ? "left" : "right",
      front: halfFace(snapA, forward ? "R" : "L"),
      back: halfFace(snapB, forward ? "L" : "R"),
      grip: 0.8
    });
    const dur = 1300;
    playSheet(curl, 1, dur, () => { closeSheet(); live.style.visibility = ""; flush(); });
  }

  function savePos() {
    if (book && book.meta && book.meta.id) saveValidatedPosition(book.meta.id, idx);
    if (book) emit("reader:pagechange", { page: idx, total: book.pages.length });
  }
  function indSync() {   // header "Page n / N · chapter" for the page on screen (also after a language switch)
    let ch = ""; for (let k = idx; k >= 0; k--) if (book.pages[k].chapter) { ch = String(book.pages[k].chapter); break; }
    $("ind").textContent = indText(ch); $("ind").title = ch;
  }
  let turning = false, flipTimer = 0, flipDone = null, curlDrag = null;
  function finishFlip() {
    if (curlDrag && curlDrag.committed && !curlDrag.done) {
      const d = curlDrag;
      d.done = true; curlDrag = null; turning = false;
      if (flipTimer) { clearTimeout(flipTimer); flipTimer = 0; }
      if (d.curl) d.curl.destroy();
      clearCurlLayers();
      $("book").style.visibility = "";
      go(d.target, true);
      return;
    }
    if (curlDrag && !curlDrag.committed) abortCurlDrag();
    if (!turning && !flipDone) return;
    if (flipTimer) { clearTimeout(flipTimer); flipTimer = 0; }
    const fn = flipDone; flipDone = null; turning = false; stagePeek(0); closeSheet();
    try {
      $("stage").querySelectorAll(".leaf,.dleaf").forEach(n => {
        try { n.getAnimations().forEach(a => { a.finished?.catch?.(() => {}); a.cancel(); }); } catch {}
      });
    } catch {}
    try { if (typeof fn === "function") fn(); } catch {}
    $("book").style.visibility = "";
  }
  function stagePeek(dir) {
    const stage = $("stage");
    stage.classList.toggle("nb-peek-fwd", dir > 0);
    stage.classList.toggle("nb-peek-bwd", dir < 0);
  }
  function go(i, quiet) {
    if (!book) return;
    if (!quiet && curlDrag && !curlDrag.committed) abortCurlDrag();
    // Cut short mid-flip instead of locking — stops the "stuck" feel
    if (!quiet && turning) { finishFlip(); flush(); }
    i = Math.trunc(Number(i)); if (!Number.isFinite(i)) return;
    const target = Math.max(0, Math.min(book.pages.length - 1, i));
    if (!quiet && hasSplit() && rendered) {
      if (idx === 0 && !tv && i === 1) { flush(); if (pageSoundPref) playPageTurnSound(true); if (!reduceMotion.matches) turn(true); tv = true; syncStep(); return; }
      if (idx === 0 && tv && i === -1) { flush(); if (pageSoundPref) playPageTurnSound(false); const snapOld = !reduceMotion.matches ? snapBook() : null; tv = false; syncStep(); if (snapOld) turnBack(snapOld); return; }
      if (idx === 0 && target === 0) { if (tv) { tv = false; syncStep(); } return; }
      tv = idx === 1 && i === 0;                               // stepping back from page 1 lands on the title step
    } else if (target !== 0) tv = false;
    if (rendered && target === idx && !(target === 0 && hasSplit())) return;
    flush();
    const forward = target > idx, animate = !quiet && rendered && !reduceMotion.matches;
    if (rendered && pageSoundPref) playPageTurnSound(forward);
    const p = book.pages[target];
    let snapA = null, snapSingleBack = null;
    if (animate) {
      if (isWide()) snapA = snapBook();
      else if (forward) turn(true);
      else snapSingleBack = snapBook();
    }
    rendered = true;
    idx = target; savePos();
    applyImg(p, pageNo().n);
    applyTxt(p);
    if (book.pages[idx].info) syncStep();
    if (snapA) spreadTurn(forward, snapA);
    else if (snapSingleBack) turnBack(snapSingleBack);
    indSync(); refreshMark(); if (!toc.hidden) markToc();
    $("prev").disabled = idx === 0; $("next").disabled = idx === book.pages.length - 1;
  }

  /* ---------- watermark (inside the reader only) ---------- */
  let wmOn = false, wmSeen = "";
  const wmEl = document.createElement("div");
  wmEl.style.cssText = "position:absolute;inset:0;z-index:20;pointer-events:none;opacity:.14";
  R.appendChild(wmEl);
  function setWatermark(t) {
    wmOn = !!t;
    if (!t) { wmEl.style.backgroundImage = ""; wmSeen = wmEl.style.cssText; return; }
    const x = String(t).slice(0, 60).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/[<>&"']/g, c => "&#" + c.charCodeAt(0) + ";");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="170"><text x="20" y="100" font-size="17" font-family="sans-serif" fill="#777" transform="rotate(-25 130 85)">${x}</text></svg>`;
    wmEl.style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`; wmSeen = wmEl.style.cssText;
  }
  // deterrent only: puts the watermark back if it is removed or restyled from the page (devtools users can still beat this)
  const wmMo = new MutationObserver(() => {
    if (!wmOn) return;
    if (wmEl.parentNode !== R) R.appendChild(wmEl);
    wmEl.removeAttribute("hidden"); wmEl.removeAttribute("class");
    if (wmEl.style.cssText !== wmSeen) wmEl.style.cssText = wmSeen;
  });
  wmMo.observe(R, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden", "class"] });
  observers.push(wmMo);

  /* ---------- opening files ---------- */
  const msg = (t, err) => {
    const el = $("msg");
    if (el) { el.textContent = t; el.className = err ? "err" : ""; }
    if (err) emit("reader:error", { message: String(t || "") });
  };
  async function guarded(fn) {
    try { msg("Opening book…"); await fn(); msg(""); queued = null; }
    catch (e) { msg(e instanceof UErr ? e.message : "Could not open this book. The file may be damaged.", true); }
  }
  async function fromFile(f) {
    if (!f) return;
    if (f.size > LIM.file) { msg("This file is too large to open.", true); return; }
    queued = f;
    guarded(() => loadBookFromFile(f));
  }
  async function fromUrl(src) {
    try { msg("Downloading…"); const b = await fetchBook(src); fromFile(new File([b], String(src).split("?")[0].split("/").pop() || "book.epub")); }
    catch (e) { msg(e instanceof UErr ? e.message : "Could not open this book.", true); }
  }

  const triggerRead = $("triggerRead"), fileInput = $("file"), drop = $("showcase-section");
  if (triggerRead && fileInput) {
    triggerRead.onclick = () => { const s = triggerRead.dataset.src; s ? fromUrl(s) : fileInput.click(); };
    fileInput.onchange = e => { fromFile(tgt(e).files[0]); tgt(e).value = ""; };
  }
  if (drop) {
    ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => fromFile(e.dataTransfer.files[0]));
  }
  if (cfg.allowFilePicker) {
    onWin("dragover", e => e.preventDefault());
    onWin("drop", e => e.preventDefault());
  }

  /* ---------- contents panel: chapters + the reader's own page marks ---------- */
  const ICON_SHAPES = {
    bookmark: [{ tag: "path", attrs: { d: "M6 3h12v18l-6-4-6 4z" } }],
    fs: [{ tag: "path", attrs: { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" } }],
    fsx: [{ tag: "path", attrs: { d: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" } }],
    x: [{ tag: "path", attrs: { d: "M6 6l12 12M18 6L6 18" } }],
    play: [{ tag: "path", attrs: { d: "M8 5v14l11-7z" } }],
    pause: [{ tag: "path", attrs: { d: "M6 5h4v14H6zM14 5h4v14h-4z" } }]
  };
  const iconEl = (n, w) => createSvgIcon(ICON_SHAPES[n] || [], w || 18, n === "play" || n === "pause" ? { fill: "currentColor", noStroke: true } : {});
  /* ---------- top menu: slides sideways when the screen is too narrow ---------- */
  const hs = $("eb-hs"), hPrev = $("eb-hprev"), hNext = $("eb-hnext");
  function hnav() { hPrev.hidden = hs.scrollLeft <= 2; hNext.hidden = hs.scrollLeft >= hs.scrollWidth - hs.clientWidth - 2; }
  hs.addEventListener("scroll", hnav, { passive: true });
  const hsRo = new ResizeObserver(hnav); hsRo.observe(hs); observers.push(hsRo);
  onWin("resize", hnav);
  const hstep = d => hs.scrollBy({ left: d * Math.max(120, hs.clientWidth * 0.7), behavior: "smooth" });
  hPrev.onclick = () => hstep(-1); hNext.onclick = () => hstep(1);

  /* ---------- language dropdown: books packed with several languages share one set of images ---------- */
  const langSel = $("eb-lang"), IND_ID = "ind", TITLE_ID = "readerTitle", SET_DOC_TITLE = !!cfg.setDocumentTitle;
  const langKey = () => book._lk;
  function showTitle() { const t = book.meta.title || "EPUB Reader"; $(TITLE_ID).textContent = t; if (SET_DOC_TITLE) document.title = t; }
  function langList() { const L = book && book.meta && book.meta.langs; return Array.isArray(L) ? L.map(x => String(x).trim()).filter(Boolean) : []; }
  function applyLang(name) {
    const L = langList(), base = L[0], own = book.meta.ownLang || base;
    book.lang = name;
    const T = book.meta.titles; book.meta.title = (T && Object.hasOwn(T, name) && typeof T[name] === "string" && T[name].trim()) || book._t0;
    const has = x => x && ((x.text && x.text.trim()) || (x.html && x.html.trim()));
    book.pages.forEach(p => {
      if (!p.tr) return;
      const t = p.tr[name], d = p.tr[base], o = p.tr[own];
      const u = [t, d, o].find(has) || [t, d, o].find(Boolean);   // page not translated yet: default language, then the file's own text (so nothing from the previous language can linger)
      if (!u) return;
      p.text = u.text || ""; p.spans = []; p.html = u.html || ""; p.links = [];
      p.chapter = (t && t.chapter) || (d && d.chapter) || (o && o.chapter) || "";
    });
  }
  function initLang() {
    const L = langList(); langSel.textContent = "";
    const safeBookId = sanitizeStorageKeyPart(book.meta.id || book.meta.title || "book", 80);
    book._lk = "lang:" + safeBookId;
    book._lkLegacy = "eb-lang:" + String(book.meta.id || book.meta.title || "book").slice(0, 80);
    book._t0 = book.meta.title;
    if (L.length < 2) { langSel.hidden = true; book.lang = ""; closePop(); syncLangUI(); hnav(); return; }
    L.forEach(n => langSel.add(new Option(n, n)));
    let want = L.includes(book.meta.curLang) ? book.meta.curLang : L[0];
    const s = storageGet(book._lk, book._lkLegacy);
    if (s && L.includes(s)) want = s;
    langSel.value = want; langSel.hidden = false; applyLang(want); closePop(); syncLangUI(); hnav();
  }
  langSel.onchange = () => {
    if (!book) return;
    const v = langSel.value;
    if (!langList().includes(v)) { langSel.value = book.lang || ""; syncLangUI(); return; }
    if (v === book.lang) { syncLangUI(); return; }
    flush(); clearTimeout(lpT); clearTimeout(wmT); wantLine = false; wantWm = ""; wmHide(); wmClearSel();   // no selection / colour bar / pending jump from the old language survives
    applyLang(v); audSync(); syncLangUI();
    lsSet(langKey(), v);
    showTitle(); loadMarks(); loadLine();   // this language's bookmarks + reading line (word marks are read through wmList())
    applyTxt(book.pages[idx]);              // re-render text, reading line and word marks
    refreshLineBtn(); indSync(); buildPanel(); refreshMark(); hnav();
    if (book.pages[idx].info) syncStep();
  };


  /* ---------- audio narration: one track per language (meta.audio) ----------
     meta.audio = "data:audio/...;base64,..." | "https://..."            -> same track for every language
     meta.audio = { "Sinhala": "data:audio/mpeg;base64,...", "English": "https://.../en.opus" }  -> one per language
     Formats: MP3 (audio/mpeg) and Opus (audio/ogg, audio/opus, audio/webm); WAV / AAC / M4A also play if the browser supports them. */
  const AUD_EXT = { mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", webm: "audio/webm", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac" };
  const AUD_MIME = /^(audio\/(mpeg|mp3|mp4|x-m4a|aac|ogg|opus|webm|wav|x-wav|wave)|application\/ogg)$/i;
  const AUD_OK = v => { if (typeof v !== "string") return false;
    const m = /^data:([\w.+\/-]+)(?:;[^,;]*)*;base64,/i.exec(v.slice(0, 200));
    return m ? AUD_MIME.test(m[1]) && v.length <= LIM.media * 1.4 : (audOwn.has(v) || !!httpsUrl(v, getRemoteAudioHosts())); };
  const audEl = new Audio(); audEl.preload = "none";
  const audBtn = $("eb-audio-btn"), audBar = $("eb-aud"), audPlay = $("eb-aplay"), audSeek = $("eb-aseek"),
        audTime = $("eb-atime"), audSpd = $("eb-aspd"), audErr = $("eb-aerr"), audStat = $("eb-astat");
  const SPEEDS = [0.5, 1, 1.25, 1.5, 2], LOADING = "Loading…";
  let spdI = 1, audLoaded = "", audKeyNow = "", audPos = {}, audBlobs = new Map(), audSeeking = false, audTok = 0, audBusyT = 0, audRestore = null;
  const fmtT = t => { t = isFinite(t) && t > 0 ? Math.floor(t) : 0; return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); };
  function audSrc() {
    const A = book && book.meta && book.meta.audio; if (!A) return "";
    if (typeof A === "string") return AUD_OK(A) ? A : "";
    if (typeof A !== "object") return "";
    const lang = book.lang, v = lang ? (Object.hasOwn(A, lang) ? A[lang] : "") : (A.default || Object.values(A)[0]);
    return AUD_OK(v) ? v : "";
  }
  // resume position is remembered per TRACK: one shared track keeps its position across a language switch, separate tracks each keep their own
  const audKey = () => { const A = book && book.meta && book.meta.audio; return A && typeof A === "object" ? (book.lang || "default") : "*"; };
  const audNote = t => { audStat.textContent = t || ""; audStat.hidden = !t; };          // neutral status line ("Loading…", "Tap play…")
  function audBusy(on) {                                                                // buffering feedback; only shown if it takes a moment (no flicker)
    clearTimeout(audBusyT);
    if (on) audBusyT = setTimeout(() => { audNote(LOADING); audPlay.setAttribute("aria-busy", "true"); }, 250);
    else { audPlay.removeAttribute("aria-busy"); if (audStat.textContent === LOADING) audNote(""); }
  }
  function audPaint() {
    const playing = !audEl.paused && !audEl.ended && !!audLoaded;
    audPlay.replaceChildren(iconEl(playing ? "pause" : "play", 16)); audPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
    audBtn.classList.toggle("eb-live", playing);
    if (!audBtn.hidden) {
      audBtn.setAttribute("aria-pressed", String(playing));
      const label = playing ? "Pause music" : "Play music";
      audBtn.title = label; audBtn.setAttribute("aria-label", label);
    }
    const cur = fmtT(audEl.currentTime), dur = fmtT(audEl.duration);
    audTime.textContent = cur + " / " + dur;
    audSeek.disabled = !(audEl.duration > 0 && isFinite(audEl.duration));              // seeking only once the length is known
    audSeek.setAttribute("aria-valuetext", cur + " of " + dur);
    if (!audSeeking) audSeek.value = audEl.duration > 0 ? Math.round(audEl.currentTime / audEl.duration * 1000) : 0;
  }
  function spdLabel(n) { return String(n) + "×"; }
  function audApplySpeed() {
    const rate = SPEEDS[spdI] || 1;
    audEl.defaultPlaybackRate = rate;
    audEl.playbackRate = rate;             // live rate change: the track keeps its place
    const label = spdLabel(rate);
    audSpd.textContent = label;
    audSpd.setAttribute("aria-label", "Playback speed, " + label);
    [...spdPop.children].forEach((b, i) => b.setAttribute("aria-selected", String(i === spdI)));
  }
  function audSetOpen(on) {
    audBar.hidden = !on;
    if (!on) closeSpd();
    if (on) hs.scrollTo({ left: 0, behavior: "smooth" });
    hnav();
  }
  function audPlayingNow() { return !!audLoaded && audLoaded === audSrc() && !audEl.paused && !audEl.ended; }
  function audToggle() {
    const src = audSrc(); if (!src) return;
    if (audLoaded !== src) { audLoad(src, true); return; }
    audErr.hidden = true;
    if (audEl.paused || audEl.ended) {
      if (audEl.ended) { try { audEl.currentTime = 0; } catch {} }
      audEl.play().catch(audFail);
    } else audEl.pause();
  }
  function audStop() {
    ++audTok; audBusy(false); audNote("");
    try { audEl.pause(); audEl.removeAttribute("src"); audEl.load(); } catch {}
    audLoaded = ""; audKeyNow = ""; audPos = {}; audBlobs = new Map(); audErr.hidden = true; audSeek.disabled = true;
    audBar.hidden = true; audBtn.setAttribute("aria-pressed", "false"); audBtn.hidden = true;
    audBtn.title = "Listen to audio"; audBtn.setAttribute("aria-label", "Listen to audio");
    closeSpd();
    audPaint(); hnav();
  }
  function audFail(e) {                                       // one place for every failure: play() rejections and <audio> error events
    const n = e && e.name, c = audEl.error ? audEl.error.code : 0;
    if (n === "AbortError" || c === 1) return;                // superseded by a newer load / stopped on purpose: not an error
    audBusy(false);
    if (n === "NotAllowedError") { audNote("Tap play to start the audio"); return; }   // the browser blocked auto-play
    audNote("");
    audErr.textContent = c === 2 ? "Network problem – tap play to try again"
      : c === 3 ? "This audio file looks damaged"
      : c === 4 && /^https?:/i.test(audSrc()) ? "Couldn't load the audio – check your connection and tap play"   // browsers report a failed download as "unsupported"
      : (c === 4 || n === "NotSupportedError") ? "This device can't play this audio format"
      : "Can't play this audio – tap play to try again";
    audErr.hidden = false; audLoaded = ""; audPaint();         // audLoaded cleared → the play button starts a fresh load (retry)
  }
  async function audLoad(src, autoplay) {
    audErr.hidden = true;
    if (audLoaded === src) { if (autoplay) audEl.play().catch(audFail); return; }
    const tok = ++audTok;                                      // a newer load, a language switch or a stop cancels this one
    audBusy(true);
    try {
      let u = src.startsWith("data:") || audOwn.has(src) ? src : httpsUrl(src, getRemoteAudioHosts());
      if (!u) throw new UErr("Invalid audio address.");
      if (src.startsWith("data:")) {                           // decode once; concurrent callers share the same promise
        let pr = audBlobs.get(src);
        if (!pr) { pr = dataUrlToObjectUrl(src, AUD_MIME).then(x => { urls.push(x); return x; }); audBlobs.set(src, pr); pr.catch(() => audBlobs.delete(src)); }
        u = await pr;
      }
      if (tok !== audTok || audSrc() !== src) return;          // superseded while decoding
      audEl.src = u; audLoaded = src; audKeyNow = audKey();
      const pos = audPos[audKeyNow] || 0;
      if (audRestore) audEl.removeEventListener("loadedmetadata", audRestore);
      audRestore = null;
      if (pos) { audRestore = () => { try { audEl.currentTime = pos; } catch {} }; audEl.addEventListener("loadedmetadata", audRestore, { once: true }); }
      audApplySpeed();
      if (autoplay) await audEl.play(); else audBusy(false);   // preload="none": nothing buffers until play, so nothing to wait for
    } catch (e) { if (tok === audTok) audFail(e); return; }
    audPaint();
  }
  function audSync() {                                         // called when a book opens and whenever the language changes
    if (audLoaded) audPos[audKeyNow] = audEl.currentTime || 0; // save under the track that was really playing (book.lang already points at the NEW language here)
    const src = audSrc(), was = !audEl.paused && !audEl.ended;
    ++audTok; audBusy(false); audNote("");                     // cancels any decode still running for the old language
    try { audEl.pause(); } catch {}
    audLoaded = ""; audKeyNow = ""; audEl.removeAttribute("src"); audEl.load(); audSeek.value = 0; audErr.hidden = true;
    audBtn.hidden = !src; hnav();
    if (!src) {
      audBar.hidden = true; audBtn.setAttribute("aria-pressed", "false"); audSeek.disabled = true;
      audBtn.title = "Listen to audio"; audBtn.setAttribute("aria-label", "Listen to audio");
      audPaint(); return;
    }
    if (!audBar.hidden) audLoad(src, was); else audPaint();
  }
  audBtn.onclick = () => {
    const src = audSrc(); if (!src) return;
    if (audPlayingNow()) {                                   // icon turns the music off and puts the controls away
      try { audEl.pause(); } catch {}
      audSetOpen(false); audPaint(); return;
    }
    audSetOpen(true);                                        // icon turns the music on and starts it at once
    audToggle();
  };
  audPlay.onclick = e => { e.stopPropagation(); audToggle(); };   // pause or resume without hiding the controls
  audSeek.oninput = () => { audSeeking = true; if (audEl.duration > 0) audTime.textContent = fmtT(audSeek.value / 1000 * audEl.duration) + " / " + fmtT(audEl.duration); };
  audSeek.onchange = () => { if (audEl.duration > 0) audEl.currentTime = audSeek.value / 1000 * audEl.duration; audSeeking = false; };
  const spdPop = document.createElement("div");
  spdPop.className = "eb-spdpop";
  spdPop.hidden = true;
  spdPop.setAttribute("role", "listbox");
  spdPop.setAttribute("aria-label", "Playback speed");
  SPEEDS.forEach((n, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "eb-spdopt";
    b.setAttribute("role", "option");
    b.textContent = spdLabel(n);
    b.onclick = e => { e.stopPropagation(); spdI = i; audApplySpeed(); closeSpd(); audSpd.focus({ preventScroll: true }); };
    spdPop.appendChild(b);
  });
  root.appendChild(spdPop);
  function closeSpd() {
    if (spdPop.hidden) return;
    spdPop.hidden = true;
    audSpd.setAttribute("aria-expanded", "false");
  }
  function placeSpd() {
    const r = audSpd.getBoundingClientRect();
    const w = 112;
    const left = Math.max(8, Math.min(r.left + (r.width - w) / 2, innerWidth - w - 8));
    spdPop.style.width = w + "px";
    spdPop.style.left = left + "px";
    spdPop.style.top = "auto";
    spdPop.style.bottom = (innerHeight - r.top + 8) + "px";
  }
  function openSpd() {
    audApplySpeed();
    spdPop.hidden = false;
    placeSpd();
    audSpd.setAttribute("aria-expanded", "true");
    const cur = spdPop.children[spdI];
    if (cur) cur.focus({ preventScroll: true });
  }
  audSpd.onclick = e => { e.stopPropagation(); spdPop.hidden ? openSpd() : closeSpd(); };
  spdPop.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); closeSpd(); audSpd.focus({ preventScroll: true }); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = spdPop.children.length;
      const cur = [...spdPop.children].indexOf(root.activeElement);
      const next = cur < 0 ? spdI : (cur + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      spdPop.children[next].focus({ preventScroll: true });
    }
  });
  onDoc("pointerdown", e => {
    if (spdPop.hidden) return;
    const t = tgt(e);
    if (t && (spdPop.contains(t) || audSpd.contains(t))) return;
    closeSpd();
  }, true);
  onWin("resize", () => { if (!spdPop.hidden) placeSpd(); });
  hs.addEventListener("scroll", () => { if (!spdPop.hidden) placeSpd(); }, { passive: true });
  $("eb-aclose").onclick = e => {
    e.stopPropagation();
    try { audEl.pause(); } catch {}
    audSetOpen(false);
    audPaint();
  };
  ["play", "pause", "ended", "timeupdate", "loadedmetadata", "durationchange"].forEach(ev => audEl.addEventListener(ev, audPaint));
  ["waiting", "stalled"].forEach(ev => audEl.addEventListener(ev, () => { if (!audEl.paused) audBusy(true); }));
  ["playing", "canplay", "pause", "ended", "emptied"].forEach(ev => audEl.addEventListener(ev, () => audBusy(false)));
  audEl.addEventListener("playing", () => { audErr.hidden = true; if (audStat.textContent !== LOADING) audNote(""); });
  audEl.addEventListener("error", () => { if (audEl.getAttribute("src")) audFail(); });
  audBar.addEventListener("keydown", e => e.stopPropagation());

  /* custom language picker: searchable, scrollable list that never gets clipped by the sliding menu */
  const langBtn = $("eb-langbtn"), langCur = $("eb-langcur");
  const pop = document.createElement("div"); pop.className = "eb-langpop"; pop.hidden = true;
  const popQ = document.createElement("input"); popQ.type = "search"; popQ.className = "eb-langq"; popQ.placeholder = "Search language…"; popQ.setAttribute("aria-label", "Search language"); popQ.autocomplete = "off";
  const popUl = document.createElement("ul"); popUl.className = "eb-langlist"; popUl.setAttribute("role", "listbox"); popUl.setAttribute("aria-label", "Language");
  const popNone = document.createElement("div"); popNone.className = "eb-langnone"; popNone.hidden = true; popNone.textContent = "No language found";
  pop.append(popQ, popUl, popNone);
  R.appendChild(pop);
  let shown = [], hiI = -1;
  function syncLangUI() { langBtn.hidden = langSel.hidden; langCur.textContent = langSel.value || ""; }
  function closePop() { if (pop.hidden) return; pop.hidden = true; langBtn.setAttribute("aria-expanded", "false"); }
  function markHi(scroll) {
    [...popUl.children].forEach((li, i) => li.classList.toggle("hi", i === hiI));
    const li = popUl.children[hiI]; if (li && scroll) li.scrollIntoView({ block: "nearest" });
  }
  function fillList(q) {
    q = (q || "").trim().toLowerCase(); popUl.textContent = "";
    shown = [...langSel.options].map(o => o.value).filter(v => !q || v.toLowerCase().includes(q));
    shown.forEach((v, i) => {
      const li = document.createElement("li"); li.setAttribute("role", "option"); const on = v === langSel.value;
      li.setAttribute("aria-selected", String(on));
      const t = document.createElement("span"); t.textContent = v; li.appendChild(t);
      if (on) { const c = document.createElement("span"); c.className = "ck"; c.textContent = "✓"; li.appendChild(c); }
      li.onmousemove = () => { if (hiI !== i) { hiI = i; markHi(false); } };
      li.onclick = () => choose(v); popUl.appendChild(li);
    });
    popNone.hidden = shown.length > 0; hiI = Math.max(0, shown.indexOf(langSel.value)); if (!shown.length) hiI = -1; markHi(true);
  }
  function placePop() {
    const r = langBtn.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    const w = Math.min(300, vw - 16), left = Math.max(8, Math.min(r.left, vw - w - 8));
    const below = vh - r.bottom - 12, above = r.top - 12, up = below < 220 && above > below, room = up ? above : below;
    pop.style.left = left + "px"; pop.style.width = w + "px";
    if (up) { pop.style.top = "auto"; pop.style.bottom = (vh - r.top + 6) + "px"; } else { pop.style.bottom = "auto"; pop.style.top = (r.bottom + 6) + "px"; }
    const searchH = popQ.hidden ? 0 : 50; popUl.style.maxHeight = Math.max(120, Math.min(340, room - 24 - searchH)) + "px";
  }
  function openPop() {
    if (!book || langSel.hidden) return;
    popQ.hidden = langSel.options.length < 8; popQ.value = ""; fillList("");
    pop.hidden = false; placePop(); langBtn.setAttribute("aria-expanded", "true");
    markHi(true); (popQ.hidden ? popUl : popQ).focus({ preventScroll: true });
  }
  function choose(v) { langSel.value = v; closePop(); syncLangUI(); langSel.onchange(); langBtn.focus({ preventScroll: true }); }
  langBtn.onclick = () => (pop.hidden ? openPop() : closePop());
  langBtn.addEventListener("keydown", e => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); openPop(); } });
  popQ.addEventListener("input", () => fillList(popQ.value));
  pop.addEventListener("keydown", e => {
    e.stopPropagation();   // keep reader shortcuts (page turn, bookmarks…) out of the picker
    if (e.key === "Escape") { e.preventDefault(); closePop(); langBtn.focus({ preventScroll: true }); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (shown.length) { hiI = (hiI + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length; markHi(true); } }
    else if (e.key === "Home" || e.key === "End") { if (tgt(e) !== popQ) { e.preventDefault(); hiI = e.key === "Home" ? 0 : shown.length - 1; markHi(true); } }
    else if (e.key === "Enter") { e.preventDefault(); if (hiI >= 0 && shown[hiI] !== undefined) choose(shown[hiI]); }
    else if (e.key === "Tab") closePop();
  });
  const inVid = e => !!(tgt(e) && tgt(e).closest && tgt(e).closest(".eb-vid, iframe"));   // video area: never a page turn / popover-close gesture
  onDoc("pointerdown", e => { if (!pop.hidden && !inVid(e) && !pop.contains(tgt(e)) && !langBtn.contains(tgt(e))) closePop(); }, true);
  onWin("resize", () => { if (!pop.hidden) placePop(); });
  hs.addEventListener("scroll", () => { if (!pop.hidden) placePop(); }, { passive: true });


  const tocBtn = $("eb-toc-btn"), toc = $("eb-toc"), markBtn = $("eb-mark-btn"), ribbon = $("eb-mark");
  let storeWarned = false;
  const mSet = (k, v) => storageSet(k, v);
  function normLang(l) { const k = String(l == null ? "" : l).replace(/\s+/g, " ").trim().toLowerCase().slice(0, 40); return k && !isForbiddenKey(k) ? k : "default"; }
  function getActiveLang() {   // selected language -> the file's own language -> first language of the book -> "default"
    const m = (book && book.meta) || {}, L = Array.isArray(m.langs) ? m.langs : [];
    return normLang((book && book.lang) || m.curLang || L[0] || m.lang || "");
  }
  const primaryLang = () => { const m = (book && book.meta) || {}, L = Array.isArray(m.langs) ? m.langs : []; return normLang(L[0] || m.curLang || m.lang || ""); };
  const langName = lk => langList().find(n => normLang(n) === lk) || (lk === "default" ? "" : lk);
  let marks = new Map(), markKey = "", mStore = null, mStoreBook = null, mLang = "";   // marks: page -> { lang, page, ts } for the active language
  const mSlice = lk => { const s = mStore.byLang[lk] || (mStore.byLang[lk] = { bm: [], line: null, wm: [] }); if (!Array.isArray(s.bm)) s.bm = []; if (!Array.isArray(s.wm)) s.wm = []; return s; };
  const saveStore = () => {
    if (!mStore || !markKey) return;
    let ok = false; try { ok = mSet(markKey, JSON.stringify({ v: 2, byLang: mStore.byLang })); } catch {}
    if (!ok && !storeWarned) { storeWarned = true; hint("Couldn't save your bookmarks and highlights – browser storage is full or blocked. They will be lost when you close the book."); }
  };
  const sameLang = (x, lk) => !x || x.lang == null || normLang(x.lang) === lk;       // a record that names another language is not ours
  function cleanBm(a, lk) {
    const seen = new Set(), out = [];
    (Array.isArray(a) ? a : []).forEach(x => {
      const pg = Number.isInteger(x) ? x : x && typeof x === "object" ? x.page : NaN;
      if (!Number.isInteger(pg) || pg < 0 || pg >= book.pages.length || seen.has(pg) || !sameLang(x, lk)) return;
      seen.add(pg); out.push({ lang: lk, page: pg, ts: x && Number.isFinite(x.ts) ? x.ts : 0 });
    });
    return out.sort((a, b) => a.page - b.page);
  }
  const cleanLine = (o, lk) => o && typeof o === "object" && sameLang(o, lk) && Number.isInteger(o.page) && o.page >= 0 && o.page < book.pages.length && Number.isInteger(o.para) && o.para >= 0
    ? { lang: lk, page: o.page, para: o.para, snip: String(o.snip || "").slice(0, 60), ts: Number.isFinite(o.ts) ? o.ts : 0 } : null;
  const WM_COLORS = ["y", "g", "b", "p"], WM_MAX = 2000, WM_TEXT = 300, WM_NOTE = 200;
  const wmId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function cleanWm(a, lk) {   // word marks of ONE language; anything that names another language, or is malformed, is dropped
    const seen = new Set(), out = [], pages = book && book.pages ? book.pages.length : 0;
    (Array.isArray(a) ? a : []).forEach(x => {
      if (out.length >= WM_MAX || !x || typeof x !== "object" || !sameLang(x, lk)) return;
      const text = String(x.text == null ? (x.word == null ? "" : x.word) : x.text).slice(0, WM_TEXT);
      const pg = x.page, bl = x.block, st = x.start, en = x.end;
      if (!text.trim() || !Number.isInteger(pg) || pg < 0 || pg >= pages || !Number.isInteger(bl) || bl < 0 || !Number.isInteger(st) || st < 0 || !Number.isInteger(en) || en <= st) return;
      let id = typeof x.id === "string" && /^[a-z0-9]{4,40}$/.test(x.id) ? x.id : wmId(); while (seen.has(id)) id = wmId();
      seen.add(id);
      out.push({ id, lang: lk, page: pg, block: bl, start: st, end: en, text, occ: Number.isInteger(x.occ) && x.occ >= 0 ? x.occ : 0,
        ...(Number.isInteger(x.pocc) && x.pocc >= 0 ? { pocc: x.pocc } : {}),
        color: WM_COLORS.includes(x.color) ? x.color : "y", note: String(x.note || "").slice(0, WM_NOTE), ts: Number.isFinite(x.ts) ? x.ts : 0 });
    });
    return out;
  }
  const jget = (k, legacy) => storageGetJson(k, legacy);
  function loadStore() {
    const rawId = String(book.meta.id || book._t0 || book.meta.title || "book").slice(0, 80);
    const safeBase = sanitizeStorageKeyPart(rawId, 80) + ":" + book.pages.length;
    const legacyBase = rawId + ":" + book.pages.length;
    markKey = "marks2:" + safeBase; mStore = { byLang: Object.create(null) }; storeWarned = false;
    const raw = jget(markKey, "eb-marks2:" + legacyBase);
    if (raw && raw.v === 2 && raw.byLang && typeof raw.byLang === "object" && !Array.isArray(raw.byLang)) {
      Object.keys(raw.byLang).slice(0, LIM.langs).forEach(k => {
        if (isForbiddenKey(k)) return; const lk = normLang(k), src = raw.byLang[k]; if (!src || typeof src !== "object" || Array.isArray(src)) return;
        const d = mSlice(lk); d.bm = cleanBm([...d.bm, ...(Array.isArray(src.bm) ? src.bm : [])], lk); if (!d.line) d.line = cleanLine(src.line, lk);
        d.wm = cleanWm([...d.wm, ...(Array.isArray(src.wm) ? src.wm : [])], lk);   // stores written before word marks existed simply have no wm
      });
      // data saved under "default" (book had no language yet) moves into the book's primary language, nothing is lost
      const prim = primaryLang(), g = mStore.byLang.default;
      if (g && prim !== "default") {
        const d = mSlice(prim), relabel = a => (Array.isArray(a) ? a : []).map(x => (x && typeof x === "object" ? { ...x, lang: prim } : x));
        d.bm = cleanBm([...d.bm, ...relabel(g.bm)], prim); d.wm = cleanWm([...d.wm, ...relabel(g.wm)], prim);
        if (!d.line && g.line) d.line = cleanLine({ ...g.line, lang: prim }, prim);
        delete mStore.byLang.default; saveStore();
      }
      return;
    }
    // one-time migration of v1 data into the primary language
    const prim = primaryLang(), L = langList(); let moved = false;
    const old = jget("marks:" + safeBase, "eb-marks:" + legacyBase);
    if (Array.isArray(old)) { const c = cleanBm(old, prim); if (c.length) { mSlice(prim).bm = c; moved = true; } }
    (L.length ? L : [""]).forEach(n => {
      const lk = n ? normLang(n) : prim, c = cleanLine(jget("line:" + safeBase + (n ? ":" + n : ""), "eb-line:" + legacyBase + (n ? ":" + n : "")), lk);
      if (c && !mSlice(lk).line) { mSlice(lk).line = c; moved = true; }
    });
    if (L.length) { const c = cleanLine(jget("line:" + safeBase, "eb-line:" + legacyBase), prim); if (c && !mSlice(prim).line) { mSlice(prim).line = c; moved = true; } }   // line saved before the book had languages
    if (moved) saveStore();
  }
  function loadMarks() {   // load the book's store once, then take the ACTIVE language's bookmarks
    if (!book) return;
    if (!mStore || mStoreBook !== book) { loadStore(); mStoreBook = book; }
    mLang = getActiveLang(); marks = new Map(mSlice(mLang).bm.map(b => [b.page, b]));
  }
  const ensureMarks = () => { if (book && (!mStore || mStoreBook !== book || mLang !== getActiveLang())) loadMarks(); };
  function saveMarks() { ensureMarks(); if (!mStore) return; mSlice(mLang).bm = [...marks.values()].sort((a, b) => a.page - b.page); saveStore(); }
  function refreshMark() {
    ensureMarks();
    const on = !!book && marks.has(idx);
    markBtn.setAttribute("aria-pressed", String(on));
    markBtn.title = markBtn.ariaLabel = on ? "Remove bookmark (B)" : "Bookmark this page (B)";
    ribbon.hidden = !on; nmBtn.hidden = !(book && marks.size); hnav();
  }
  function toggleMark() {
    if (!book) return;
    ensureMarks();
    if (marks.has(idx)) marks.delete(idx); else marks.set(idx, { lang: mLang, page: idx, ts: Date.now() });
    saveMarks(); refreshMark(); if (!toc.hidden) buildPanel();
  }
  const section = t => { const h = document.createElement("h3"); h.textContent = t; toc.appendChild(h); };
  const snippet = p => { const t = String(p.text || "").replace(/\s+/g, " ").trim(); return t ? t.slice(0, 44) + (t.length > 44 ? "…" : "") : ""; };
  function buildPanel() {
    toc.textContent = "";
    ensureMarks();
    const tag = langList().length > 1 && langName(mLang) ? " · " + langName(mLang) : "";   // subtle language badge on multi-language books
    if (line) {
      section("Reading line" + tag);
      const row = document.createElement("div"); row.className = "eb-row";
      const b = document.createElement("button"); b.type = "button"; b.dataset.ln = "1";
      const t = document.createElement("span"); t.textContent = line.snip || "Line";
      const g = document.createElement("span"); g.className = "eb-pg"; g.textContent = pgLabel(line.page);
      b.append(t, g); b.onclick = () => { setToc(false); goLine(); };
      const x = document.createElement("button"); x.type = "button"; x.className = "eb-rm"; x.replaceChildren(iconEl("x", 14)); x.setAttribute("aria-label", "Remove line mark"); x.onclick = clearLine;
      row.append(b, x); toc.appendChild(row);
    }
    const items = book.pages.map((p, i) => [p, i]).filter(([p]) => p.chapter);
    if (items.length) {
      section("Chapters");
      items.forEach(([p, i]) => {
        const b = document.createElement("button"); b.type = "button"; b.dataset.ch = i;
        const t = document.createElement("span"); t.textContent = String(p.chapter).slice(0, 120);
        const g = document.createElement("span"); g.className = "eb-pg"; g.textContent = pgLabel(i);
        b.append(t, g); b.onclick = () => { setToc(false); go(i); }; toc.appendChild(b);
      });
    }
    if (marks.size) section("Bookmarks" + tag);
    [...marks.keys()].sort((a, b) => a - b).forEach(i => {
      const row = document.createElement("div"); row.className = "eb-row";
      const b = document.createElement("button"); b.type = "button"; b.dataset.mk = i;
      const t = document.createElement("span"); const ic = document.createElement("span"); ic.replaceChildren(iconEl("bookmark", 14)); t.append(ic, document.createTextNode(snippet(book.pages[i]) || pgLabel(i)));
      const g = document.createElement("span"); g.className = "eb-pg"; g.textContent = pgLabel(i);
      b.append(t, g); b.onclick = () => { setToc(false); go(i); };
      const x = document.createElement("button"); x.type = "button"; x.className = "eb-rm"; x.replaceChildren(iconEl("x", 14)); x.setAttribute("aria-label", "Remove bookmark");
      x.onclick = () => { marks.delete(i); saveMarks(); refreshMark(); buildPanel(); };
      row.append(b, x); toc.appendChild(row);
    });
    buildWmSection(tag);
    markToc();
  }
  function markToc() {
    let cur = -1; book.pages.forEach((p, i) => { if (p.chapter && i <= idx) cur = i; });
    toc.querySelectorAll("button[data-ch]").forEach(b => b.setAttribute("aria-current", String(+b.dataset.ch === cur)));
    toc.querySelectorAll("button[data-mk]").forEach(b => b.setAttribute("aria-current", String(+b.dataset.mk === idx)));
  }
  function setToc(on) { toc.hidden = !on; tocBtn.setAttribute("aria-expanded", String(on)); if (on && book) buildPanel(); }
  tocBtn.onclick = () => { if (book) setToc(toc.hidden); };
  const nmBtn = $("eb-nextmark-btn");
  function nextMark() {   // jump to the next marked page (wraps round to the first one)
    if (!book) return; ensureMarks(); if (!marks.size) return;
    const all = [...marks.keys()].sort((a, b) => a - b), t = all.find(i => i > idx) ?? all[0];
    if (t === idx) return;
    go(t);
  }
  nmBtn.onclick = nextMark;
  /* ---------- "where I stopped": mark one line (paragraph) in the book ---------- */
  const lineBtn = $("eb-line-btn"), storyEl = $("story");
  let line = null, lineMode = false, wantLine = false;
  function refreshLineBtn() {
    lineBtn.classList.toggle("eb-has", !!line); lineBtn.setAttribute("aria-pressed", String(lineMode));
    lineBtn.title = lineBtn.ariaLabel = lineMode ? "Click a line (Esc = cancel)" : line ? "Go to marked line (L)" : "Mark reading line (L)";
  }
  function setMode(on) { lineMode = on; R.classList.toggle("eb-pick", on); refreshLineBtn(); }
  function loadLine() {   // the reading-line mark of the ACTIVE language only
    line = null;
    if (book) { ensureMarks(); const o = mStore ? mSlice(mLang).line : null; line = o && o.lang === mLang ? { ...o } : null; }
    setMode(false);
  }
  function paintLine() {   // highlight the marked paragraph, and scroll to it when asked to
    storyEl.querySelectorAll("p.eb-line").forEach(x => x.classList.remove("eb-line"));
    const el = book && line && line.page === idx && line.lang === getActiveLang() ? storyEl.children[line.para] : null;
    if (!el) { wantLine = false; return; }
    el.classList.add("eb-line");
    if (wantLine) { wantLine = false; const t = $("txt"); t.scrollTop += el.getBoundingClientRect().top - t.getBoundingClientRect().top - t.clientHeight / 3; }
  }
  function goLine() { if (!book || !line) return; wantLine = true; if (idx === line.page) paintLine(); else go(line.page); }
  const selInStory = () => { const s = getSel(); return !!(s && s.rangeCount && !s.isCollapsed && storyEl.contains(s.anchorNode)); };
  function setLine(el) {
    const k = [...storyEl.children].indexOf(el); if (!book || k < 0 || book.pages[idx].info) return;
    ensureMarks();
    if (line && line.page === idx && line.para === k) line = null;
    else { const t = el.textContent.replace(/\s+/g, " ").trim(); line = { lang: mLang, page: idx, para: k, snip: t.slice(0, 44) + (t.length > 44 ? "…" : ""), ts: Date.now() }; }
    if (mStore) { mSlice(mLang).line = line ? { ...line } : null; saveStore(); } paintLine(); refreshLineBtn(); if (!toc.hidden) buildPanel();
  }
  function clearLine() { line = null; ensureMarks(); if (mStore) { mSlice(mLang).line = null; saveStore(); } paintLine(); refreshLineBtn(); buildPanel(); }
  lineBtn.onclick = () => { if (!book) return; if (lineMode) setMode(false); else if (line) goLine(); else setMode(true); };
  const paraOf = e => { const p = tgt(e).closest && tgt(e).closest("p"); return p && p.parentNode === storyEl ? p : null; };
  let lineClickT = 0;
  storyEl.addEventListener("click", e => {
    if (!lineMode) return;
    const p = paraOf(e);
    if (!p) return;
    e.preventDefault();
    // Wait briefly so a double-click can mark the line once, instead of marking and then clearing it.
    clearTimeout(lineClickT);
    lineClickT = setTimeout(() => { lineClickT = 0; if (!lineMode) return; setLine(p); setMode(false); }, 280);
  });
  storyEl.addEventListener("dblclick", e => {
    clearTimeout(lineClickT); lineClickT = 0;
    const p = paraOf(e); if (!p) return;
    const s = getSel();
    if (s && s.rangeCount && !s.isCollapsed && storyEl.contains(s.anchorNode)) {
      const picked = s.toString().replace(/\s+/g, " ").trim();
      if (picked.split(" ").length > 1) return;   // a drag across several words stays a highlight
      try { s.removeAllRanges(); } catch {}
    }
    e.preventDefault();
    setLine(p); setMode(false); wmHide();
  });
  let lpT = 0;   // touch: press and hold a paragraph for about a second
  storyEl.addEventListener("touchstart", e => { clearTimeout(lpT); const p = e.touches.length === 1 ? paraOf(e) : null; if (p) lpT = setTimeout(() => { if (!selInStory()) setLine(p); }, 700); }, { passive: true });   // a long-press that selected a word belongs to the highlighter
  ["touchmove", "touchend", "touchcancel"].forEach(t => storyEl.addEventListener(t, () => clearTimeout(lpT), { passive: true }));

  /* ---------- word / text marks (highlights + optional note): kept per BOOK and per LANGUAGE ----------
     Select text on a page -> pick a colour (and optionally type a note). Tap a mark to change it or remove it.
     Stored in the same per-language slice as the bookmarks (byLang[lang].wm); only the ACTIVE language's marks are ever read, painted or listed.
     A mark is anchored by { page, block (child index of the page text), start/end offsets inside that block, text, occ (n-th occurrence of text in the block) },
     so it is still found if the offsets shift a little. Pages differ between languages, so a mark is never matched against another language's text. */
  let wmSel = null, wmEdit = "", wantWm = "", wmT = 0;
  const wmList = () => { ensureMarks(); return mStore ? mSlice(mLang).wm.filter(w => w.lang === mLang) : []; };
  const wmBar = document.createElement("div"); wmBar.className = "eb-wmbar"; wmBar.hidden = true;
  wmBar.setAttribute("role", "toolbar"); wmBar.setAttribute("aria-label", "Highlight");
  const wmCols = {};
  [["y", "Yellow"], ["g", "Green"], ["b", "Blue"], ["p", "Pink"]].forEach(([c, n]) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "eb-wmc c-" + c; b.setAttribute("aria-label", n + " highlight"); b.title = n; b.setAttribute("aria-pressed", "false");
    b.onclick = () => wmColor(c); wmBar.appendChild(b); wmCols[c] = b;
  });
  const wmNote = document.createElement("input"); wmNote.type = "text"; wmNote.maxLength = WM_NOTE; wmNote.placeholder = "Note (optional)"; wmNote.setAttribute("aria-label", "Note"); wmNote.autocomplete = "off";
  const wmDel = document.createElement("button"); wmDel.type = "button"; wmDel.className = "eb-wmx"; wmDel.replaceChildren(iconEl("x", 14)); wmDel.setAttribute("aria-label", "Remove highlight"); wmDel.title = "Remove highlight";
  wmBar.append(wmNote, wmDel); R.appendChild(wmBar);
  let wmRange = null, wmRect = null, wmWant = false, wmDown = false, wmSig = "", wmClosedAt = 0, wmRaf = 0;
  function wmHide() { if (!wmBar.hidden) wmClosedAt = Date.now(); wmBar.hidden = true; wmSel = null; wmEdit = ""; wmRange = null; wmRect = null; wmWant = false; wmSig = ""; }
  function wmClearSel() { try { const sel = getSel(); if (sel && sel.rangeCount && storyEl.contains(sel.anchorNode)) sel.removeAllRanges(); } catch {} }
  function wmFill() {
    const w = wmEdit ? wmList().find(x => x.id === wmEdit) : null;
    wmNote.value = w ? w.note : ""; wmDel.hidden = !w;
    WM_COLORS.forEach(c => wmCols[c].setAttribute("aria-pressed", String(!!w && w.color === c)));
  }
  function wmPlace(rect) {   // put the bar next to `rect` (viewport coords), always fully inside the reader AND the visible viewport (zoom / on-screen keyboard / split-screen)
    wmWant = true; wmRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    const rr = R.getBoundingClientRect(), vv = window.visualViewport;
    const vl = vv ? vv.offsetLeft : 0, vt = vv ? vv.offsetTop : 0, vr = vl + (vv ? vv.width : innerWidth), vb = vt + (vv ? vv.height : innerHeight);
    const L = Math.max(rr.left, vl), T = Math.max(rr.top, vt), Rt = Math.min(rr.right, vr), B = Math.min(rr.bottom, vb);
    wmBar.hidden = false;
    const w = wmBar.offsetWidth, h = wmBar.offsetHeight, pad = 6;
    let x = rect.left + rect.width / 2 - w / 2, y = rect.bottom + 8;
    if (y + h > B - pad) y = rect.top - h - 8;                       // no room below the text: go above it
    x = Math.max(L + pad, Math.min(x, Rt - w - pad)); y = Math.max(T + pad, Math.min(y, B - h - pad));
    wmBar.style.left = (x - rr.left) + "px"; wmBar.style.top = (y - rr.top) + "px";
  }
  function wmReflow() {   // window resized / text scrolled / menus hidden / full screen / keyboard: follow the text the bar belongs to
    if (!wmWant || !book) return;
    let rect = null;
    if (wmEdit) { const m = [...storyEl.querySelectorAll("mark.eb-wm")].find(x => x.dataset.wm === wmEdit); if (m) rect = m.getBoundingClientRect(); }
    else if (wmRange) { try { const rs = wmRange.getClientRects(); rect = rs.length ? rs[rs.length - 1] : wmRange.getBoundingClientRect(); } catch {} }
    if (!rect || (!rect.width && !rect.height)) { wmHide(); return; }
    const t = $("txt").getBoundingClientRect();
    if (rect.bottom < t.top || rect.top > t.bottom) { wmBar.hidden = true; return; }   // scrolled out of sight: hide the bar, keep the selection; it returns when the text does
    wmPlace(rect);
  }
  function wmReflowSoon() { if (!wmWant || wmRaf) return; wmRaf = requestAnimationFrame(() => { wmRaf = 0; wmReflow(); }); }
  function wmFromSelection() {   // the current text selection as { block, start, end, text, occ, rect } (first block only), or null
    if (!book || !book.pages[idx] || book.pages[idx].info) return null;
    const sel = getSel();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!storyEl.contains(r.startContainer) || !storyEl.contains(r.endContainer)) return null;
    let b = r.startContainer; while (b && b.parentNode !== storyEl) b = b.parentNode;
    if (!b || b.nodeType !== 1) return null;
    const total = b.textContent, off = (node, o) => { const q = document.createRange(); q.selectNodeContents(b); q.setEnd(node, o); return q.toString().length; };
    let s = off(r.startContainer, r.startOffset), e = b.contains(r.endContainer) ? off(r.endContainer, r.endOffset) : total.length;
    while (s < e && /\s/.test(total[s])) s++;
    while (e > s && /\s/.test(total[e - 1])) e--;
    if (e - s > WM_TEXT) e = s + WM_TEXT;
    if (e <= s) return null;
    const text = total.slice(s, e); let occ = 0, i = -1;
    while ((i = total.indexOf(text, i + 1)) >= 0 && i < s) occ++;
    let before = 0; for (const c of storyEl.children) { if (c === b) break; before += wmCount(c.textContent, text); }   // occurrences of the text in the blocks above this one
    const rects = r.getClientRects(), rect = rects.length ? rects[rects.length - 1] : r.getBoundingClientRect();
    return { block: [...storyEl.children].indexOf(b), start: s, end: e, text, occ, pocc: before + occ, rect, range: r.cloneRange() };
  }
  function wmColor(c) {
    ensureMarks(); if (!mStore) return;
    const slice = mSlice(mLang);
    if (wmEdit) { const w = slice.wm.find(x => x.id === wmEdit && x.lang === mLang); if (w) { w.color = c; w.note = wmNote.value.slice(0, WM_NOTE); w.ts = Date.now(); } }
    else if (wmSel && wmSel.block >= 0) {
      const o = wmSel;
      if (wmList().some(w => w.page === idx && w.block === o.block && o.start < w.end && o.end > w.start)) { hint("That text already has a mark – tap it to change or remove it."); wmHide(); return; }
      if (slice.wm.length >= WM_MAX) { hint("Too many highlights in this language."); wmHide(); return; }
      slice.wm.push({ id: wmId(), lang: mLang, page: idx, block: o.block, start: o.start, end: o.end, text: o.text, occ: o.occ, pocc: o.pocc, color: c, note: wmNote.value.slice(0, WM_NOTE), ts: Date.now() });
      const sel = getSel(); if (sel) sel.removeAllRanges();
    } else return;
    saveStore(); wmHide(); paintWm(); if (!toc.hidden) buildPanel();
  }
  function removeWm(id) {
    ensureMarks(); if (!mStore) return;
    const slice = mSlice(mLang); slice.wm = slice.wm.filter(w => !(w.id === id && w.lang === mLang));
    saveStore(); wmHide(); paintWm(); if (!toc.hidden) buildPanel();
  }
  wmDel.onclick = () => { if (wmEdit) removeWm(wmEdit); };
  wmNote.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape") { wmHide(); return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (wmEdit) wmColor((wmList().find(x => x.id === wmEdit) || {}).color || "y"); else wmColor("y");
  });
  const wmNth = (t, s, n) => { let i = -1; for (let k = 0; k <= n; k++) { i = t.indexOf(s, i + 1); if (i < 0) return -1; } return i; };
  function wmCount(t, s) { let n = 0, i = -1; if (!s) return 0; while ((i = t.indexOf(s, i + 1)) >= 0) n++; return n; }   // overlapping occurrences, same stepping as wmNth / the selection code
  function wmLocate(w) {   // where does this mark sit in the page that is on screen now? { el, s, e } or null
    const kids = storyEl.children, el = kids[w.block];
    if (el) {
      const tx = el.textContent;
      if (tx.slice(w.start, w.end) === w.text) return { el, s: w.start, e: w.end };      // 1. exact block + offsets
      const i = wmNth(tx, w.text, w.occ || 0); if (i >= 0) return { el, s: i, e: i + w.text.length };   // 2. n-th occurrence inside the same block
    }
    // 3. the text moved to another block: take the n-th occurrence on the whole page (pocc; old marks fall back to occ), never just the first one
    const want = Number.isInteger(w.pocc) && w.pocc >= 0 ? w.pocc : (w.occ || 0);
    let seen = 0;
    for (const c of kids) {
      const tx = c.textContent; let i = -1;
      while ((i = tx.indexOf(w.text, i + 1)) >= 0) { if (seen === want) return { el: c, s: i, e: i + w.text.length }; seen++; }
    }
    return null;   // fewer occurrences than expected: better no highlight than one on the wrong word
  }
  function wmWrap(el, s, e, w) {   // wrap [s,e) of el.textContent in <mark>s: one per text node, so <span>/<a>/<br>/earlier marks inside the range stay intact
    if (!el || !(e > s)) return 0;
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; let pos = 0, n;
    while ((n = tw.nextNode())) { const len = n.nodeValue.length; if (len && pos + len > s && pos < e) nodes.push([n, pos]); pos += len; if (pos >= e) break; }   // collect first: splitting while walking would corrupt the walk
    let made = 0;
    nodes.forEach(([n, p0]) => {
      const a = Math.max(s - p0, 0), z = Math.min(e - p0, n.nodeValue.length); if (a >= z || !n.parentNode) return;
      let mid = n; if (a > 0) mid = n.splitText(a); if (z - a < mid.nodeValue.length) mid.splitText(z - a);
      const m = document.createElement("mark"); m.className = "eb-wm c-" + w.color + (w.note ? " eb-n" : ""); m.dataset.wm = w.id; if (w.note) m.title = w.note;
      mid.parentNode.insertBefore(m, mid); m.appendChild(mid); made++;
    });
    return made;
  }
  function paintWm(fresh) {   // draw the ACTIVE language's marks for the page on screen (and nothing else)
    if (fresh) wmHide();
    storyEl.querySelectorAll("mark.eb-wm").forEach(m => { const p = m.parentNode; if (!p) return; while (m.firstChild) p.insertBefore(m.firstChild, m); p.removeChild(m); p.normalize(); });
    if (!book || !book.pages[idx] || book.pages[idx].info) { wantWm = ""; return; }
    const lk = getActiveLang(), byEl = new Map();
    wmList().filter(w => w.lang === lk && w.page === idx).forEach(w => {
      const loc = wmLocate(w); if (!loc) return;
      if (!byEl.has(loc.el)) byEl.set(loc.el, []);
      byEl.get(loc.el).push({ w, s: loc.s, e: loc.e });
    });
    byEl.forEach((arr, el) => { arr.sort((a, b) => a.s - b.s || a.e - b.e); let end = -1; arr.forEach(x => { if (x.s < end) return; end = x.e; wmWrap(el, x.s, x.e, x.w); }); el.normalize(); });   // normalize: merge the text nodes the splits left behind (never crosses a <mark>/<span> boundary)
    if (wantWm) {
      const id = wantWm; wantWm = "";
      const m = [...storyEl.querySelectorAll("mark.eb-wm")].find(x => x.dataset.wm === id);
      if (m) { const t = $("txt"); t.scrollTop += m.getBoundingClientRect().top - t.getBoundingClientRect().top - t.clientHeight / 3; }
    }
  }
  function goWm(w) { if (!book || !w) return; wantWm = w.id; if (idx === w.page) paintWm(); else go(w.page); }
  function buildWmSection(tag) {   // "Highlights" list in the contents panel: active language only
    const list = wmList().slice().sort((a, b) => a.page - b.page || a.block - b.block || a.start - b.start);
    if (!list.length) return;
    section("Highlights" + tag);
    list.forEach(w => {
      const row = document.createElement("div"); row.className = "eb-row";
      const b = document.createElement("button"); b.type = "button"; b.dataset.wm = w.id;
      const t = document.createElement("span"), dot = document.createElement("span"); dot.className = "eb-dot c-" + w.color;
      t.append(dot, document.createTextNode(w.text.replace(/\s+/g, " ").slice(0, 44) + (w.note ? " — " + w.note : "")));
      const g = document.createElement("span"); g.className = "eb-pg"; g.textContent = pgLabel(w.page);
      b.append(t, g); b.onclick = () => { setToc(false); goWm(w); };
      const x = document.createElement("button"); x.type = "button"; x.className = "eb-rm"; x.replaceChildren(iconEl("x", 14)); x.setAttribute("aria-label", "Remove highlight");
      x.onclick = () => removeWm(w.id);
      row.append(b, x); toc.appendChild(row);
    });
  }
  const wmCoarse = matchMedia("(pointer:coarse)");
  function wmSync() {   // text selected on the page -> show the colour bar next to it, but only once the selection has SETTLED
    if (!book || lineMode || (!wmBar.hidden && wmBar.contains(root.activeElement))) return;
    if (wmDown) return;                                    // finger / mouse still down on the text: wait for the release
    const o = wmFromSelection();
    if (o) {
      const sig = o.block + ":" + o.start + ":" + o.end;
      if (sig !== wmSig) { wmSig = sig; clearTimeout(wmT); wmT = setTimeout(wmSync, wmCoarse.matches ? 350 : 120); return; }   // selection still changing (touch handles are not pointer events): look again shortly
      wmSel = o; wmEdit = ""; wmRange = o.range; wmFill(); wmPlace(o.rect);
    } else { wmSig = ""; if (!wmEdit) wmHide(); }
  }
  onDoc("selectionchange", () => {
    clearTimeout(wmT);
    if (!wmBar.hidden && !wmEdit && !wmBar.contains(root.activeElement)) { const s = getSel(); if (s && !s.isCollapsed) { wmBar.hidden = true; wmSel = null; wmRange = null; wmWant = false; } }   // handle being dragged: the bar steps aside
    wmT = setTimeout(wmSync, 220);
  });
  onDoc("pointerdown", e => { if (book && storyEl.contains(tgt(e))) wmDown = true; }, true);
  ["pointerup", "pointercancel"].forEach(t => onDoc(t, () => { if (!wmDown) return; wmDown = false; clearTimeout(wmT); wmT = setTimeout(wmSync, 60); }, true));
  onWin("blur", () => { wmDown = false; });
  onDoc("pointerdown", e => { if ((wmWant || !wmBar.hidden) && !wmBar.contains(tgt(e))) wmHide(); }, true);
  onWin("resize", wmReflowSoon); onWin("orientationchange", wmReflowSoon);
  if (window.visualViewport) { window.visualViewport.addEventListener("resize", wmReflowSoon, { signal: sig }); window.visualViewport.addEventListener("scroll", wmReflowSoon, { signal: sig }); }
  $("txt").addEventListener("scroll", wmReflowSoon, { passive: true });
  onDoc("fullscreenchange", wmReflowSoon); onDoc("webkitfullscreenchange", wmReflowSoon);
  // copying book text is blocked like the other deterrents (the note field and the language search stay normal)
  ["copy", "cut"].forEach(t => onDoc(t, e => { if (book && selInStory()) e.preventDefault(); }));
  onDoc("keydown", e => { if (e.key === "Escape" && !wmBar.hidden) wmHide(); });
  storyEl.addEventListener("click", e => {   // tap a mark: change its colour / note, or remove it
    if (lineMode || !book) return;
    const m = tgt(e).closest && tgt(e).closest("mark.eb-wm"); if (!m) return;
    const s = getSel(); if (s && !s.isCollapsed) return;
    const w = wmList().find(x => x.id === m.dataset.wm); if (!w) return;
    wmSel = null; wmEdit = w.id; wmFill(); wmPlace(m.getBoundingClientRect());
  });

  markBtn.onclick = toggleMark;
  onDoc("pointerdown", e => { if (!toc.hidden && !inVid(e) && !tgt(e).closest("#eb-toc, #eb-toc-btn")) setToc(false); });
  onDoc("keydown", e => {
    if (e.key === "Escape" && !toc.hidden) { setToc(false); tocBtn.focus(); return; }
    if (e.key === "Escape" && lineMode) { setMode(false); return; }
    if (!book || e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "SELECT", "TEXTAREA"].includes(tgt(e).tagName)) return;
    if (e.key === "b" || e.key === "B") toggleMark();
    else if (e.key === "m" || e.key === "M") nextMark();
    else if (e.key === "l" || e.key === "L") lineBtn.click();
  });

  /* ---------- navigation: buttons, keys, swipe ---------- */
  $("prev").onclick = () => go(idx - 1);
  $("next").onclick = () => go(idx + 1);
  onDoc("keydown", e => {
    if (!book || ["INPUT", "SELECT", "TEXTAREA"].includes(tgt(e).tagName) || (tgt(e).closest && tgt(e).closest("#eb-toc, .eb-spdpop"))) return;
    if (e.key === "ArrowRight" || e.key === "PageDown") go(idx + 1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") go(idx - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(book.pages.length - 1);
  });
  /* ---------- touch: hidden-menu discoverability ---------- */
  const hintEl = $("eb-hint"); let hintT = 0;
  function hintHide() { clearTimeout(hintT); hintEl.classList.remove("on"); hintEl.textContent = ""; }
  function hint(t) { clearTimeout(hintT); hintEl.textContent = t; hintEl.classList.add("on"); hintT = setTimeout(hintHide, 4500); }
  function hintOnce(key, max, t, legacy) { const n = parseInt(lsGet(key, legacy), 10) || 0; if (n >= max) return; lsSet(key, String(n + 1)); hint(t); }   // each tip is shown only a couple of times per device
  function setChrome(off) {
    const wantOpen = !off;
    const curOpen = R.classList.contains("nb-opts-open");
    const ctrl = $("nb-ctrl-toggle");
    if (ctrl) {
      if (wantOpen !== curOpen) ctrl.click();
    } else {
      R.classList.toggle("chrome-off", off);
    }
    hintHide();
    wmReflowSoon();
  }
  $("eb-chrome-tab").onclick = () => setChrome(false);
  let sx = 0, sy = 0, st = 0, swipePid = null, swipeLock = "";
  let tsx = 0, tsy = 0, tst = 0, tLock = "";
  const stage = $("stage");
  const touchUI = matchMedia("(max-width:1100px), (pointer:coarse)");
  const isNavSkip = el => !!(el && el.closest && el.closest("a, button, input, select, textarea, iframe, .eb-vid, .eb-toc, .eb-langpop, .eb-wmbar, .custom-toolbar, mark.eb-wm"));

  function paintCurrent() {
    const p = book.pages[idx];
    applyImg(p, pageNo().n);
    applyTxt(p);
    if (p.info) syncStep();
  }
  function snapOf(i) {
    const saved = idx, live = $("book"), vis = live.style.visibility;
    live.style.visibility = "hidden";
    idx = i; paintCurrent();
    const snap = snapBook();
    idx = saved; paintCurrent();
    live.style.visibility = vis;
    return snap;
  }
  function abortCurlDrag() {
    const d = curlDrag;
    if (!d) return;
    d.done = true; curlDrag = null;
    if (d.curl) d.curl.destroy();
    clearCurlLayers();
    $("book").style.visibility = "";
    if (d.swapped) paintCurrent();
  }
  function beginCurlDrag(forward, clientY) {
    if (!book || turning || curlDrag || reduceMotion.matches || R.classList.contains("eb-pick")) return false;
    const target = idx + (forward ? 1 : -1);
    if (target < 0 || target >= book.pages.length) return false;
    const box = bookBox(), wide = isWide(), stage = $("stage");
    const grip = Math.max(0, Math.min(1, (clientY - stage.getBoundingClientRect().top - box.y) / Math.max(1, box.h)));
    let curl;
    if (wide) {
      const snapA = snapOf(idx), snapB = snapOf(target);
      const cover = document.createElement("div");
      cover.className = "sp curl-cover " + (forward ? "L" : "R");
      cover.setAttribute("aria-hidden", "true");
      cover.appendChild(halfOf(snapA, forward ? "L" : "R"));
      const under = document.createElement("div");
      under.className = "sp curl-under " + (forward ? "R" : "L");
      under.setAttribute("aria-hidden", "true");
      under.appendChild(halfOf(snapB, forward ? "R" : "L"));
      $("book").style.visibility = "hidden";
      stage.append(cover, under);
      const pageW = box.w / 2;
      curl = mountPageCurl({
        parent: stage,
        x: forward ? box.x + pageW : box.x, y: box.y, w: pageW, h: box.h,
        hinge: forward ? "left" : "right",
        front: halfFace(snapA, forward ? "R" : "L"),
        back: halfFace(snapB, forward ? "L" : "R"),
        grip
      });
    } else if (forward) {
      curl = mountPageCurl({
        parent: stage, x: box.x, y: box.y, w: box.w, h: box.h,
        hinge: "left", front: fullFace(snapBook()), back: null, grip
      });
    } else {
      curl = mountPageCurl({
        parent: stage, x: box.x, y: box.y, w: box.w, h: box.h,
        hinge: "left", front: fullFace(snapOf(target)), back: null, grip
      });
      curl.set(1, grip);
    }
    curlDrag = { forward, target, curl, progress: 0, grip, swapped: false, committed: false, done: false, wide, box, lastT: performance.now(), vx: 0 };
    return true;
  }
  function updateCurlDrag(clientX, clientY, originX) {
    if (!curlDrag || curlDrag.committed) return;
    const width = Math.max(1, curlDrag.box.w * (curlDrag.wide ? 0.5 : 1));
    const dir = curlDrag.forward ? -1 : 1;
    const travel = ((clientX - originX) * dir) / width;
    const p = travel <= 0 ? 0 : Math.max(0, Math.min(1, 1 - Math.exp(-travel * 1.35)));
    const now = performance.now();
    curlDrag.vx = (p - curlDrag.progress) / Math.max(16, now - curlDrag.lastT) * 1000;
    curlDrag.lastT = now;
    curlDrag.progress = p;
    const stageTop = $("stage").getBoundingClientRect().top;
    curlDrag.grip = Math.max(0, Math.min(1, (clientY - stageTop - curlDrag.box.y) / Math.max(1, curlDrag.box.h)));
    const shown = (!curlDrag.forward && !curlDrag.wide) ? 1 - p : p;
    curlDrag.curl.set(shown, curlDrag.grip);
    if (!curlDrag.wide && curlDrag.forward && !curlDrag.swapped && p > 0.14) {
      curlDrag.swapped = true;
      const saved = idx;
      idx = curlDrag.target; paintCurrent(); idx = saved;
    }
  }
  function endCurlDrag() {
    const d = curlDrag;
    if (!d || d.committed) return;
    const commit = d.progress > 0.36 || (d.vx > 1.05 && d.progress > 0.1);
    d.committed = true;
    const shownTarget = (!d.forward && !d.wide) ? (commit ? 0 : 1) : (commit ? 1 : 0);
    if (!commit) d.committed = false;
    turning = true;
    const ms = commit ? 640 : 420;
    if (flipTimer) clearTimeout(flipTimer);
    flipTimer = setTimeout(() => finishFlip(), ms + 200);
    d.curl.animateTo(shownTarget, ms).then(() => {
      if (d.done) return;
      d.done = true;
      if (curlDrag === d) curlDrag = null;
      turning = false;
      if (flipTimer) { clearTimeout(flipTimer); flipTimer = 0; }
      if (commit) go(d.target, true);
      else if (d.swapped) paintCurrent();
      if (d.curl) d.curl.destroy();
      clearCurlLayers();
      $("book").style.visibility = "";
    });
  }
  function cornerTurn(clientX, clientY) {
    const r = stage.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    const m = Math.max(54, Math.min(86, r.width * 0.16));
    if (y > m * 1.4 && y < r.height - m * 1.65) return 0;
    if (x >= r.width - m) return 1;
    if (x <= m) return -1;
    return 0;
  }

  // Mouse / pen drag & click-edge handling (touch is handled cleanly by touch* events below
  // so Firefox Android & Firefox DevTools touch simulation never drop pointerId === 0 or cancel swipes)
  stage.addEventListener("pointerdown", e => {
    if (e.pointerType === "touch") return;
    if (!book || e.button > 0 || inVid(e) || isNavSkip(tgt(e))) { swipePid = null; return; }
    swipePid = e.pointerId; sx = e.clientX; sy = e.clientY; st = Date.now(); swipeLock = "";
    // Capture only after a real drag. Capturing on the press steals the click, so a desktop
    // click never reaches the paragraph and the reading line cannot be marked.
  });
  stage.addEventListener("pointermove", e => {
    if (swipePid === null || e.pointerId !== swipePid) return;
    if (turning && !curlDrag) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (!swipeLock && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
      swipeLock = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
      if (!R.classList.contains("eb-pick")) { try { stage.setPointerCapture(e.pointerId); } catch {} }
    }
    if (swipeLock === "x" && !curlDrag && !turning && Math.abs(dx) > 22 && !R.classList.contains("eb-pick")) beginCurlDrag(dx < 0, e.clientY);
    if (curlDrag && swipeLock === "x") { stagePeek(0); updateCurlDrag(e.clientX, e.clientY, sx); return; }
    if (swipeLock === "x" && Math.abs(dx) > 20) stagePeek(dx < 0 ? 1 : -1);
    else if (swipeLock !== "x") stagePeek(0);
  });
  stage.addEventListener("pointerup", e => {
    if (swipePid === null || e.pointerId !== swipePid) return;
    const dx = e.clientX - sx, dy = e.clientY - sy, quick = Date.now() - st < 500, lock = swipeLock;
    swipePid = null; swipeLock = ""; stagePeek(0);
    try { stage.releasePointerCapture(e.pointerId); } catch {}
    if (curlDrag && !curlDrag.committed) { endCurlDrag(); return; }
    if (!book || R.classList.contains("eb-pick") || Date.now() - wmClosedAt < 500) return;
    if (isNavSkip(tgt(e))) return;
    if (lock === "x" && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) { go(idx + (dx < 0 ? 1 : -1)); return; }
    if (quick && Math.abs(dx) < 14 && Math.abs(dy) < 14) {
      const corner = cornerTurn(e.clientX, e.clientY);
      if (corner && !isNavSkip(tgt(e))) { go(idx + corner); return; }
      if (e.pointerType === "pen" || touchUI.matches) {
        const r = stage.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = e.clientY - r.top, off = !R.classList.contains("nb-opts-open");
        if (off && y < 56) setChrome(false);
        else if (x < 0.28) go(idx - 1); else if (x > 0.72) go(idx + 1); else setChrome(!off);
      }
    }
  });
  stage.addEventListener("pointercancel", e => {
    if (swipePid !== null && e.pointerId === swipePid) {
      swipePid = null; swipeLock = ""; stagePeek(0);
      if (curlDrag && !curlDrag.committed) endCurlDrag();
    }
  });

  // Dedicated touch swipe & edge-tap handling (works identically on Firefox, Chrome, Safari, Android, iOS)
  stage.addEventListener("touchstart", e => {
    if (!book || e.touches.length !== 1 || inVid(e) || isNavSkip(tgt(e))) { tst = 0; return; }
    tsx = e.touches[0].clientX; tsy = e.touches[0].clientY; tst = Date.now(); tLock = "";
  }, { passive: true });
  stage.addEventListener("touchmove", e => {
    if (!tst || e.touches.length !== 1) return;
    if (turning && !curlDrag) return;
    const dx = e.touches[0].clientX - tsx, dy = e.touches[0].clientY - tsy;
    if (!tLock && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) tLock = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
    if (tLock === "x" && !curlDrag && !turning && Math.abs(dx) > 22 && !R.classList.contains("eb-pick")) beginCurlDrag(dx < 0, e.touches[0].clientY);
    if (curlDrag && tLock === "x") { stagePeek(0); updateCurlDrag(e.touches[0].clientX, e.touches[0].clientY, tsx); return; }
    if (tLock === "x" && Math.abs(dx) > 20) stagePeek(dx < 0 ? 1 : -1);
    else if (tLock !== "x") stagePeek(0);
  }, { passive: true });
  stage.addEventListener("touchend", e => {
    if (!tst || !book) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - tsx, dy = t.clientY - tsy, quick = Date.now() - tst < 500, lock = tLock;
    tst = 0; tLock = ""; stagePeek(0);
    if (curlDrag && !curlDrag.committed) { endCurlDrag(); return; }
    if (isNavSkip(tgt(e)) || R.classList.contains("eb-pick") || Date.now() - wmClosedAt < 500) return;
    if ((lock === "x" || Math.abs(dx) > 48) && Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      go(idx + (dx < 0 ? 1 : -1));
      return;
    }
    if (quick && Math.abs(dx) < 14 && Math.abs(dy) < 14) {
      const r = stage.getBoundingClientRect(), x = (t.clientX - r.left) / r.width, y = t.clientY - r.top, off = !R.classList.contains("nb-opts-open");
      if (off && y < 56) setChrome(false);
      else if (x < 0.28) go(idx - 1); else if (x > 0.72) go(idx + 1); else setChrome(!off);
    }
  }, { passive: true });
  stage.addEventListener("touchcancel", () => {
    tst = 0; tLock = ""; stagePeek(0);
    if (curlDrag && !curlDrag.committed) endCurlDrag();
  }, { passive: true });

  function setTools(on) { R.classList.toggle("tools-open", on); $("toolsBtn").setAttribute("aria-expanded", String(on)); }
  $("toolsBtn").onclick = () => setTools(!R.classList.contains("tools-open"));
  // tapping/clicking anywhere outside the dropdown closes it
  onDoc("pointerdown", e => {
    if (R.classList.contains("tools-open") && !inVid(e) && !tgt(e).closest("#toolbar, #toolsBtn")) setTools(false);
  });

  // full screen
  const fsBtn = $("fsBtn");
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  if (!(R.requestFullscreen || R.webkitRequestFullscreen)) fsBtn.hidden = true;
  fsBtn.onclick = () => {
    try {
      if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (R.requestFullscreen || R.webkitRequestFullscreen).call(R);
    } catch {}
  };
  const fsSync = () => {
    const on = !!fsEl();
    fsBtn.replaceChildren(iconEl(on ? "fsx" : "fs"));
    fsBtn.setAttribute("aria-label", on ? "Exit full screen" : "Full screen");
    fsBtn.title = on ? "Exit full screen" : "Full screen";
  };
  onDoc("fullscreenchange", fsSync);
  onDoc("webkitfullscreenchange", fsSync);

  // Casual deterrents (active only while a book is open; they do not stop a determined copier)
  onDoc("contextmenu", e => { if (book && (R.contains(tgt(e)) || e.composedPath?.().includes(R))) e.preventDefault(); });
  onDoc("dragstart", e => { if (book && (R.contains(tgt(e)) || e.composedPath?.().includes(R))) e.preventDefault(); });
  onDoc("keydown", e => {
    if (book && (e.ctrlKey || e.metaKey) && ["s", "p", "u"].includes(e.key.toLowerCase())) e.preventDefault();
  });
  onWin("pagehide", release);

  /* ---------- reader options (all remembered between visits, namespaced & validated) ---------- */
  const lsGet = (k, legacy) => storageGet(k, legacy);
  const lsSet = (k, v) => storageSet(k, v);

  // text size
  const FS_MIN = 0.8, FS_MAX = 2, FS_STEP = 0.1;
  let fs = readValidatedFontSize(FS_MIN, FS_MAX, 1);
  function setFs(v) {
    fs = Math.round(Math.max(FS_MIN, Math.min(FS_MAX, v)) * 10) / 10;
    R.style.setProperty("--fs", fs);
    $("smaller").disabled = fs <= FS_MIN; $("bigger").disabled = fs >= FS_MAX;
    lsSet("fs", fs);
    restyle();
  }
  $("smaller").onclick = () => setFs(fs - FS_STEP);
  $("bigger").onclick = () => setFs(fs + FS_STEP);
  setFs(fs);

  // bold (default on)
  let bold = readValidatedBool("bold", "eb-bold", true);
  function setBold(v) {
    bold = v;
    R.dataset.bold = v ? "1" : "0";
    $("boldBtn").setAttribute("aria-pressed", v ? "true" : "false");
    lsSet("bold", v ? "1" : "0");
    restyle();
  }
  $("boldBtn").onclick = () => setBold(!bold);
  setBold(bold);

  // theme
  const savedTheme = readValidatedTheme();
  themeRoot.dataset.theme = savedTheme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  $("themeToggle").onclick = () => {
    themeRoot.dataset.theme = themeRoot.dataset.theme === "dark" ? "light" : "dark";
    lsSet("theme", themeRoot.dataset.theme);
    restyle();
    syncUI();
  };

  // alignment / font / italic / colours
  ov = readValidatedOverrides();
  const TONES = { eye: { bg: "#f4ecd8", color: "#5b4636" }, read: { bg: "#e5e7eb", color: "#1f2937" } };
  $("toneSeg").querySelectorAll("button").forEach(b => b.onclick = () => {
    const t = TONES[b.dataset.tone], on = ov.bg && ov.bg.toLowerCase() === t.bg;
    if (on) { ov.bg = ""; ov.color = ""; } else { ov.bg = t.bg; ov.color = t.color; }
    syncUI(); changed();
  });
  function syncUI() {
    for (const [id, key] of [["alignSeg", "align"], ["fontSeg", "font"]])
      $(id).querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === (ov[key] || "auto"))));
    $("italicBtn").setAttribute("aria-pressed", String(ov.italic));
    $("textColorPicker").value = ov.color || (dark() ? "#ece7e4" : "#1b1b1f");
    $("bgColorPicker").value = ov.bg || (dark() ? "#140a0c" : "#ffffff");
    themeRoot.dataset.tone = Object.keys(TONES).find(k => ov.bg && ov.bg.toLowerCase() === TONES[k].bg) || "";
    $("toneSeg").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(!!ov.bg && ov.bg.toLowerCase() === TONES[x.dataset.tone].bg)));
  }
  function changed() { lsSet("ov", JSON.stringify(ov)); restyle(); }
  for (const [id, key] of [["alignSeg", "align"], ["fontSeg", "font"]])
    $(id).querySelectorAll("button").forEach(b => b.onclick = () => { ov[key] = b.dataset.v === "auto" ? "" : b.dataset.v; syncUI(); changed(); });
  $("italicBtn").onclick = () => { ov.italic = !ov.italic; syncUI(); changed(); };
  $("textColorPicker").oninput = e => { ov.color = tgt(e).value; changed(); };
  $("bgColorPicker").oninput = e => { ov.bg = tgt(e).value; changed(); };
  $("resetStyle").onclick = () => { ov = { ...OV0 }; syncUI(); changed(); };
  syncUI();
  const flipBtn = $("flipBtn");
  const syncFlip = () => flipBtn.setAttribute("aria-pressed", String(flipPref));
  flipBtn.onclick = () => { flipPref = !flipPref; lsSet("flip", flipPref ? "1" : "0"); syncFlip(); };
  syncFlip();

  // Natural paper page-turn sound (default on, toggleable in Text options)
  let pageSoundPref = readValidatedBool("pageSound", "eb-page-sound", true);
  if (flipBtn && flipBtn.parentNode && !$("pageSoundBtn")) {
    const soundBtn = document.createElement("button");
    soundBtn.type = "button";
    soundBtn.id = "pageSoundBtn";
    soundBtn.textContent = "Page sound";
    soundBtn.setAttribute("aria-label", "Page turn sound");
    flipBtn.insertAdjacentElement("afterend", soundBtn);
    const syncSound = () => soundBtn.setAttribute("aria-pressed", String(pageSoundPref));
    soundBtn.onclick = () => {
      pageSoundPref = !pageSoundPref;
      lsSet("pageSound", pageSoundPref ? "1" : "0");
      syncSound();
      if (pageSoundPref) playPageTurnSound(true);
    };
    syncSound();
  }

  // Optional strictly validated postMessage bridge (inert unless cfg.allowedOrigins is explicitly populated)
  const msgBridge = createMessageBridge({
    allowedOrigins: cfg.allowedOrigins,
    trustedSource: cfg.trustedMessageSource,
    onAction(data) {
      if (data.action === "nextPage") go(idx + 1);
      else if (data.action === "prevPage") go(idx - 1);
      else if (data.action === "goToPage") go(data.page);
      else if (data.action === "close") close(true);
      else if (data.action === "setTheme") {
        themeRoot.dataset.theme = data.theme;
        lsSet("theme", data.theme);
        restyle();
      }
    }
  });

  function destroy() {
    try { close(true); } catch {}
    clearTimeout(flipTimer); clearTimeout(lpT); clearTimeout(wmT); clearTimeout(hintT); clearTimeout(audBusyT);
    if (wmRaf) { cancelAnimationFrame(wmRaf); wmRaf = 0; }
    ac.abort();
    observers.forEach(o => { try { o.disconnect(); } catch {} });
    observers.length = 0;
    msgBridge.destroy();
  }

  async function loadProtected(url, opts = {}) {
    let bytes = await fetchBook(url);
    let plain = await decryptProtectedBook(bytes, opts.key);
    bytes = null;
    try {
      await open(plain.buffer);
    } finally {
      try { plain.fill(0); } catch {}
      plain = null;
    }
    if (opts.watermark) setWatermark(String(opts.watermark).slice(0, 60));
  }

  function setAllowFilePicker(on) {
    const showcase = $("showcase-section");
    if (showcase) showcase.hidden = !on;
  }
  setAllowFilePicker(!!cfg.allowFilePicker);

  return {
    loadBookFromUrl,
    loadBookFromFile,
    loadProtected,
    close,
    destroy,
    queueFile: fromFile,
    setAllowFilePicker,
    get book() { return book; },
    get pageIndex() { return idx; }
  };
}

