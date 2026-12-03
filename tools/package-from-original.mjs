/**
 * Builds adapted source modules from vendor/FINETBOOK_READER_FINAL.html
 * so NB-EPUB-Reader keeps feature parity with the original reader.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = join(root, "vendor", "FINETBOOK_READER_FINAL.html");
if (!existsSync(htmlPath)) {
  console.error("Missing vendor/FINETBOOK_READER_FINAL.html");
  process.exit(1);
}

const html = readFileSync(htmlPath, "utf8");
const cssRaw = slice(html, "<style>", "</style>");
const mainRaw = slice(html, "<main>", "</main>");
let jsRaw = slice(html, '<script>\n"use strict";', "</script>");
if (!jsRaw.includes("const EPUBReader")) {
  jsRaw = slice(html, "<script>", "</script>");
}

mkdirSync(join(root, "src", "ui"), { recursive: true });
mkdirSync(join(root, "src", "generated"), { recursive: true });

writeFileSync(join(root, "src", "ui", "styles.css"), adaptCss(cssRaw), "utf8");
writeFileSync(join(root, "src", "ui", "template.js"), adaptTemplate(mainRaw), "utf8");
writeFileSync(join(root, "src", "generated", "create-reader.js"), adaptJs(jsRaw), "utf8");
console.log("Packaged CSS, template, and create-reader.js from original HTML.");

function slice(src, a, b) {
  const i = src.indexOf(a);
  const j = src.indexOf(b, i + a.length);
  if (i < 0 || j < 0) throw new Error(`Could not find ${a} ... ${b}`);
  return src.slice(i + a.length, j);
}

function adaptCss(css) {
  let out = css;
  out = out.replace(/:root\{/g, ":host{");
  out = out.replace(/:root\[data-theme=/g, ":host([data-theme=");
  out = out.replace(/:root\[data-tone=/g, ":host([data-tone=");
  out = out.replace(
    /html,body\{margin:0;font-family:[^}]+\}/,
    ":host{display:block;width:100%;font-family:system-ui,-apple-system,\"Segoe UI\",Roboto,\"Helvetica Neue\",Arial,\"Noto Sans Sinhala\",\"Nirmala UI\",sans-serif;background:var(--bg);color:var(--ink);line-height:normal}"
  );
  out = out.replace(
    /body\.reading\{overflow:hidden\}/,
    ":host(.reading){overflow:hidden}body.nb-epub-reading{overflow:hidden!important}"
  );
  // Replace print block before generic body.reading rewrites
  out = out.replace(/@media print\{[\s\S]*?Printing is disabled for this book\.[\s\S]*?\}\}/g, "");
  out = out.replace(/body\.reading /g, ":host(.reading) ");
  out += `\n@media print{body.nb-epub-reading *{display:none!important}body.nb-epub-reading::before{content:"Printing is disabled for this book.";display:block;padding:2em;font:16px sans-serif}}\n`;
  // Close-paren for attribute selectors we opened with :host([
  out = out.replace(/:host\(\[data-theme="dark"\]\)/g, ':host([data-theme="dark"])');
  // Fix remaining :root[data-tone=...] { without converted closing
  out = out.replace(/:host\(\[data-tone="eye"\]\)/g, ':host([data-tone="eye"])');
  out = out.replace(/:host\(\[data-tone="read"\]\)/g, ':host([data-tone="read"])');
  // Original used :root[data-tone="eye"]{ -- no extra paren after replace of ":root[data-tone=" -> ":host([data-tone="
  // That leaves `:host([data-tone="eye"]{` which is invalid — fix:
  out = out.replace(/:host\(\[data-tone="(eye|read)"\]\{/g, ':host([data-tone="$1"]){');
  out = out.replace(/:host\(\[data-theme="dark"\]\{/g, ':host([data-theme="dark"]){');
  // Also fix `:host([data-tone="eye"] .art` style selectors
  out = out.replace(/:host\(\[data-tone="(eye|read)"\] /g, ':host([data-tone="$1"]) ');
  out = out.replace(/:host\(\[data-theme="dark"\] /g, ':host([data-theme="dark"]) ');
  return `/* Generated from FINETBOOK_READER_FINAL.html — do not edit by hand */\n${out}\n`;
}

function adaptTemplate(main) {
  // Keep open panel + reader; strip outer <main> wrapper content already extracted
  let inner = main.trim();
  if (inner.startsWith("<main>")) inner = inner.slice(6);
  if (inner.endsWith("</main>")) inner = inner.slice(0, -7);
  inner = inner.trim();
  return `/* Generated from FINETBOOK_READER_FINAL.html — do not edit by hand */
export function readerTemplate() {
  const t = document.createElement("template");
  t.innerHTML = ${JSON.stringify(inner)};
  return t.content.cloneNode(true);
}
`;
}

function adaptJs(js) {
  let out = js.trim();
  // Drop leading use strict / BASE_TITLE
  out = out.replace(/^"use strict";\s*/, "");
  out = out.replace(/const BASE_TITLE = document\.title;\s*/, "");
  out = out.replace(
    /\/\* ---------- EPUB decoder:[\s\S]*?---------- \*\/\s*/,
    "/* ---------- adapted factory (generated) ---------- */\n"
  );

  out = out.replace(
    /const EPUBReader = \(\(\) => \{/,
    `export function createReader(ctx) {
  const root = ctx.root;
  const host = ctx.host;
  const cfg = ctx.config;
  const emit = (name, detail) => host.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  const BASE_TITLE = document.title;`
  );

  // Config constants → live getters from cfg
  out = out.replace(
    /const BOOK_PREFIXES = \["\/books\/"\];\s*const REMOTE_IMG_HOSTS = \[\];\s*const REMOTE_AUDIO_HOSTS = \[\];\s*const ALLOW_YOUTUBE = true;/,
    `const BOOK_PREFIXES = cfg.bookPrefixes;
  const REMOTE_IMG_HOSTS = cfg.remoteImageHosts;
  const REMOTE_AUDIO_HOSTS = cfg.remoteAudioHosts;
  const ALLOW_YOUTUBE = cfg.allowYoutube;`
  );

  out = out.replace(
    /const \$ = id => document\.getElementById\(id\);\s*const R = \$\("reader-container"\), root = document\.documentElement;/,
    `const $ = id => root.getElementById(id);
  const R = $("reader-container");
  const themeRoot = host;`
  );

  // theme / tone used documentElement via `root`
  out = out.replace(/\broot\.dataset\b/g, "themeRoot.dataset");
  out = out.replace(/\broot\.style\b/g, "themeRoot.style");

  // reading class
  out = out.replace(
    /document\.body\.classList\.add\("reading"\);/,
    `host.classList.add("reading"); document.body.classList.add("nb-epub-reading");`
  );
  out = out.replace(
    /document\.body\.classList\.remove\("reading"\);/,
    `host.classList.remove("reading"); document.body.classList.remove("nb-epub-reading");`
  );

  // Optional open UI: only bind if present
  out = out.replace(
    /\$\("triggerRead"\)\.onclick = \(\) => \{ const s = \$\("triggerRead"\)\.dataset\.src; s \? fromUrl\(s\) : \$\("file"\)\.click\(\); \};\s*\$\("file"\)\.onchange = e => \{ fromFile\(e\.target\.files\[0\]\); e\.target\.value = ""; \};\s*const drop = \$\("showcase-section"\);\s*\["dragenter", "dragover"\]\.forEach\(t => drop\.addEventListener\(t, e => \{ e\.preventDefault\(\); drop\.classList\.add\("over"\); \}\)\);\s*\["dragleave", "drop"\]\.forEach\(t => drop\.addEventListener\(t, e => \{ e\.preventDefault\(\); drop\.classList\.remove\("over"\); \}\)\);\s*drop\.addEventListener\("drop", e => fromFile\(e\.dataTransfer\.files\[0\]\)\);\s*window\.addEventListener\("dragover", e => e\.preventDefault\(\)\);\s*window\.addEventListener\("drop", e => e\.preventDefault\(\)\);/,
    `const triggerRead = $("triggerRead"), fileInput = $("file"), drop = $("showcase-section");
  if (triggerRead && fileInput) {
    triggerRead.onclick = () => { const s = triggerRead.dataset.src; s ? fromUrl(s) : fileInput.click(); };
    fileInput.onchange = e => { fromFile(e.target.files[0]); e.target.value = ""; };
  }
  if (drop) {
    ["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => fromFile(e.dataTransfer.files[0]));
  }
  if (cfg.allowFilePicker) {
    window.addEventListener("dragover", e => e.preventDefault());
    window.addEventListener("drop", e => e.preventDefault());
  }`
  );

  // msg() when #msg missing
  out = out.replace(
    /const msg = \(t, err\) => \{ \$\("msg"\)\.textContent = t; \$\("msg"\)\.className = err \? "err" : ""; \};/,
    `const msg = (t, err) => {
    const el = $("msg");
    if (el) { el.textContent = t; el.className = err ? "err" : ""; }
    if (err) emit("reader:error", { message: String(t || "") });
  };`
  );

  // Document title control
  out = out.replace(
    /const langSel = \$\("eb-lang"\), IND_ID = "ind", TITLE_ID = "readerTitle", SET_DOC_TITLE = true;/,
    `const langSel = $("eb-lang"), IND_ID = "ind", TITLE_ID = "readerTitle", SET_DOC_TITLE = !!cfg.setDocumentTitle;`
  );

  // Allow .epub and .nbe under prefixes when fetching protected books via fetchBook for plain epub;
  // protected path uses separate helper. Extend bookUrl for .nbe as well for host convenience.
  out = out.replace(
    /if \(!BOOK_PREFIXES\.some\(p => u\.pathname\.startsWith\(p\.endsWith\("\/"\) \? p : p \+ "\/"\)\) \|\| !\/\\\.epub\$\/i\.test\(u\.pathname\)\) throw new UErr\("This book address is not allowed\."\);/,
    `if (!BOOK_PREFIXES.some(p => u.pathname.startsWith(p.endsWith("/") ? p : p + "/")) || !/\\.(epub|nbe)$/i.test(u.pathname)) throw new UErr("This book address is not allowed.");`
  );

  // Emit events on show / close / go
  out = out.replace(
    /function show\(\) \{\s*document\.body\.classList\.add|"MISSING"/,
    "function show() {"
  );

  // Hook show() — find and inject after book title set
  out = out.replace(
    /function show\(\) \{\n    host\.classList\.add\("reading"\); document\.body\.classList\.add\("nb-epub-reading"\);/,
    `function show() {
    host.classList.add("reading"); document.body.classList.add("nb-epub-reading");`
  );

  // After successful open (end of open try, before finally) emit open — inject after go(...)
  out = out.replace(
    /go\(Math\.max\(0, Math\.min\(book\.pages\.length - 1, at\)\)\);\s*\} finally \{ opening = false; \}/,
    `go(Math.max(0, Math.min(book.pages.length - 1, at)));
      emit("reader:open", { title: book.meta.title, id: book.meta.id, pages: book.pages.length });
    } finally { opening = false; }`
  );

  // close emit
  out = out.replace(
    /function close\(([^)]*)\) \{/,
    `function close($1) {
    const wasOpen = !!book;`
  );
  // After release in close — find document.title = BASE_TITLE and add emit
  out = out.replace(
    /document\.title = BASE_TITLE;/,
    `document.title = BASE_TITLE;
    if (wasOpen) emit("reader:close", {});`
  );

  // page change emit inside go() — look for savePos near end of go
  out = out.replace(
    /function go\(i, fromFlip\) \{/,
    `function go(i, fromFlip) {
    const _prevIdx = idx;`
  );
  // After idx assignment and render — emit if changed. Find a reliable spot: indSync(); after go's main path
  // Safer: wrap savePos call site used after navigation
  out = out.replace(
    /function savePos\(\) \{ try \{ if \(book && book\.meta && book\.meta\.id\) localStorage\.setItem\("eb-pos-" \+ book\.meta\.id, "i" \+ idx\); \} catch \{\} \}/,
    `function savePos() {
    try { if (book && book.meta && book.meta.id) localStorage.setItem("eb-pos-" + book.meta.id, "i" + idx); } catch {}
    if (book) emit("reader:pagechange", { page: idx, total: book.pages.length });
  }`
  );

  // Remove auto ?src= open — host / element handles src attribute
  out = out.replace(
    /\/\/ optional auto-open: \?src=book\.epub\s*\{ const src = new URLSearchParams\(location\.search\)\.get\("src"\); if \(src\) fromUrl\(src\); \}\s*/,
    ""
  );

  // Return API instead of freezing on window
  out = out.replace(
    /return \{ loadBookFromUrl, loadBookFromFile, close, queueFile: fromFile \};\s*\}\)\(\);\s*\/\* Public API:[\s\S]*$/,
    `async function loadProtected(url, opts = {}) {
    const bytes = await fetchBook(url);
    const plain = await decryptProtectedBook(bytes, opts.key);
    await open(plain.buffer);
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
    queueFile: fromFile,
    setAllowFilePicker,
    get book() { return book; },
    get pageIndex() { return idx; }
  };
}
`
  );

  // Contains checks across shadow boundary for document listeners
  out = out.replace(
    /if \(book && R\.contains\(e\.target\)\) e\.preventDefault\(\);/g,
    `if (book && (R.contains(e.target) || e.composedPath?.().includes(R))) e.preventDefault();`
  );

  // show/close when open panel may be absent or hidden
  out = out.replace(
    /\$\("showcase-section"\)\.style\.display = "none";\s*R\.style\.display = "flex";/,
    `const showcaseOpen = $("showcase-section");
    if (showcaseOpen) showcaseOpen.style.display = "none";
    R.style.display = "flex";`
  );
  out = out.replace(
    /R\.style\.display = "none";\s*\$\("showcase-section"\)\.style\.display = "block";\s*document\.title = BASE_TITLE;\s*if \(wasOpen\) emit\("reader:close", \{\}\);\s*msg\(""\); queued = null; setWatermark\(""\);\s*\$\("triggerRead"\)\.focus\(\);/,
    `R.style.display = "none";
    const showcase = $("showcase-section");
    if (showcase) showcase.style.display = "block";
    document.title = BASE_TITLE;
    if (wasOpen) emit("reader:close", {});
    msg(""); queued = null; setWatermark("");
    $("triggerRead")?.focus?.();`
  );

  // ES modules do not get bare addEventListener / visualViewport from window
  out = out.replace(
    /new ResizeObserver\(hnav\)\.observe\(hs\); addEventListener\("resize", hnav\);/,
    `new ResizeObserver(hnav).observe(hs); window.addEventListener("resize", hnav);`
  );
  out = out.replace(
    /if \(window\.visualViewport\) \{ visualViewport\.addEventListener/g,
    `if (window.visualViewport) { window.visualViewport.addEventListener`
  );

  return `/* Generated from FINETBOOK_READER_FINAL.html — do not edit by hand */
import { decryptProtectedBook } from "../core/protected-book.js";
${out}
`;
}
