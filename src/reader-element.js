import { createConfig, mergeConfig } from "./config.js";
import { checkBrowserSupport } from "./browser-support.js";
import { ensureFonts } from "./fonts.js";
import { readerTemplate } from "./ui/template.js";
import baseStyles from "./ui/styles.css?inline";
import glassStyles from "./ui/glass.css?inline";
import flipbookStyles from "./ui/flipbook.css?inline";
import polishStyles from "./ui/polish.css?inline";
import { createReader } from "./core/create-reader.js";
import { createSvgIcon } from "./core/sanitize.js";
import {
  isTtsSupported,
  createTtsController,
  detectTextLang,
  baseLang,
  NEURAL_VOICES
} from "./core/tts.js";

let sharedSheets = null;
function getSheets() {
  if (sharedSheets) return sharedSheets;
  // base = generated reader, glass = theme, flipbook = realistic page turn visuals
  sharedSheets = [baseStyles, glassStyles, flipbookStyles, polishStyles].map((css) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return sheet;
  });
  return sharedSheets;
}

export class NbEpubReader extends HTMLElement {
  static get observedAttributes() {
    return ["src", "theme", "allow-file-picker"];
  }

  constructor() {
    super();
    this._config = createConfig();
    this._api = null;
    this._ready = null;
    this._shadow = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    if (this._ready) return;
    this._ready = this._boot();
  }

  disconnectedCallback() {
    this.destroy();
  }

  destroy() {
    try {
      this._tts?.stop?.(true);
    } catch {}
    this._tts = null;
    try {
      this._elAc?.abort?.();
    } catch {}
    this._elAc = null;
    try {
      this._api?.destroy?.();
    } catch {}
    this._api = null;
    this._ready = null;
    try {
      this._shadow.textContent = "";
    } catch {}
  }

  attributeChangedCallback(name, _old, value) {
    if (!this._api) return;
    if (name === "theme" && value) {
      this.dataset.theme = value === "dark" ? "dark" : "";
      if (!value || value === "light") delete this.dataset.theme;
    }
    if (name === "allow-file-picker") {
      const on = value !== "false" && value !== "0";
      this._config.allowFilePicker = on;
      this._api.setAllowFilePicker?.(on);
    }
    if (name === "src" && value) {
      this.loadFromUrl(value).catch(() => {});
    }
  }

  configure(options = {}) {
    mergeConfig(this._config, options);
    if ("allowFilePicker" in options) {
      this._api?.setAllowFilePicker?.(!!options.allowFilePicker);
    }
    return this;
  }

  async loadFromUrl(url, password) {
    await this._ensure();
    return this._api.loadBookFromUrl(url, password);
  }

  async loadFromFile(file) {
    await this._ensure();
    return this._api.loadBookFromFile(file);
  }

  async loadProtected(url, opts = {}) {
    await this._ensure();
    return this._api.loadProtected(url, opts);
  }

  close() {
    return this._api?.close?.();
  }

  async _ensure() {
    if (!this._ready) this._ready = this._boot();
    await this._ready;
  }

  async _boot() {
    const support = checkBrowserSupport();
    if (this._config.loadExternalFonts) ensureFonts();
    this._shadow.adoptedStyleSheets = getSheets();
    this._shadow.textContent = "";
    this._shadow.appendChild(readerTemplate());

    if (!support.ok) {
      const msg = this._shadow.getElementById("msg");
      if (msg) {
        msg.textContent = support.message;
        msg.className = "err";
      }
      this.dispatchEvent(
        new CustomEvent("reader:error", {
          detail: { message: support.message },
          bubbles: true,
          composed: true
        })
      );
      return;
    }

    if (this.hasAttribute("allow-file-picker")) {
      this._config.allowFilePicker =
        this.getAttribute("allow-file-picker") !== "false" &&
        this.getAttribute("allow-file-picker") !== "0";
    }
    if (this.getAttribute("theme") === "dark") this.dataset.theme = "dark";

    this._api = createReader({
      root: this._shadow,
      host: this,
      config: this._config
    });

    this._setupFloatingOptions();

    const src = this.getAttribute("src");
    if (src) {
      try {
        await this._api.loadBookFromUrl(src);
      } catch (e) {
        /* errors already surfaced via msg / reader:error */
      }
    }
  }

  _setupFloatingOptions() {
    const reader = this._shadow.getElementById("reader-container");
    if (!reader || this._shadow.getElementById("nb-ctrl-toggle")) return;

    const makeChevron = (up) =>
      createSvgIcon(
        [{ tag: "path", attrs: { d: up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6" } }],
        18,
        { strokeWidth: 2.4 }
      );

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = "nb-ctrl-toggle";
    toggle.className = "nb-ctrl-toggle";
    toggle.setAttribute("aria-label", "Show controls");
    toggle.setAttribute("title", "Show controls");
    toggle.setAttribute("aria-expanded", "false");
    toggle.replaceChildren(makeChevron(true));
    reader.appendChild(toggle);

    const setOptionsOpen = (open) => {
      const next = !!open;
      reader.classList.toggle("nb-opts-open", next);
      if (next) {
        reader.classList.remove("chrome-off");
      } else {
        reader.classList.remove("tools-open");
        const toolsBtn = this._shadow.getElementById("toolsBtn");
        if (toolsBtn) toolsBtn.setAttribute("aria-expanded", "false");
        const toc = this._shadow.getElementById("eb-toc");
        if (toc) toc.hidden = true;
        const tocBtn = this._shadow.getElementById("eb-toc-btn");
        if (tocBtn) tocBtn.setAttribute("aria-expanded", "false");
        const langBtn = this._shadow.getElementById("eb-langbtn");
        if (langBtn) langBtn.setAttribute("aria-expanded", "false");
        const langPop = this._shadow.querySelector(".eb-langpop");
        if (langPop) langPop.hidden = true;
      }
      toggle.setAttribute("aria-expanded", String(next));
      toggle.setAttribute("aria-label", next ? "Hide controls" : "Show controls");
      toggle.setAttribute("title", next ? "Hide controls" : "Show controls");
      toggle.replaceChildren(makeChevron(!next));
    };

    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      setOptionsOpen(!reader.classList.contains("nb-opts-open"));
    });

    // Show controller by default when a book opens; user can hide/show via the bottom handle
    setOptionsOpen(true);
    this.addEventListener("reader:open", () => setOptionsOpen(true));
    this.addEventListener("reader:close", () => setOptionsOpen(false));

    reader.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !reader.classList.contains("nb-opts-open")) return;
      const toc = this._shadow.getElementById("eb-toc");
      if (reader.classList.contains("tools-open") || (toc && !toc.hidden)) return;
      setOptionsOpen(false);
    });

    // Add a fullscreen toggle button inside the bottom controller pill
    const hs = this._shadow.getElementById("eb-hs");
    const fsBtn = this._shadow.getElementById("fsBtn");
    if (hs && fsBtn && !this._shadow.getElementById("nb-fs-btn")) {
      const makeFsIcon = (exit) =>
        createSvgIcon(
          [
            {
              tag: "path",
              attrs: {
                d: exit
                  ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"
                  : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
              }
            }
          ],
          18,
          { strokeWidth: 2 }
        );

      const nbFs = document.createElement("button");
      nbFs.type = "button";
      nbFs.id = "nb-fs-btn";
      nbFs.setAttribute("aria-label", "Full screen");
      nbFs.setAttribute("title", "Full screen");
      nbFs.setAttribute("aria-pressed", "false");
      nbFs.replaceChildren(makeFsIcon(false));
      if (fsBtn.hidden) nbFs.hidden = true;
      hs.appendChild(nbFs);

      nbFs.addEventListener("click", () => fsBtn.click());

      const syncFs = () => {
        const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
        nbFs.replaceChildren(makeFsIcon(on));
        nbFs.setAttribute("aria-pressed", String(on));
        nbFs.setAttribute("aria-label", on ? "Exit full screen" : "Full screen");
        nbFs.setAttribute("title", on ? "Exit full screen" : "Full screen");
      };
      this._elAc?.abort?.();
      this._elAc = new AbortController();
      document.addEventListener("fullscreenchange", syncFs, { signal: this._elAc.signal });
      document.addEventListener("webkitfullscreenchange", syncFs, { signal: this._elAc.signal });
    }

    this._setupTts();
    this._setupPillScroll();
  }

  _setupPillScroll() {
    const hs = this._shadow.getElementById("eb-hs");
    if (!hs || hs.dataset.nbScrollWired) return;
    hs.dataset.nbScrollWired = "1";

    const signal = this._elAc ? this._elAc.signal : undefined;
    let down = false;
    let dragging = false;
    let startX = 0;
    let startLeft = 0;
    let suppressClickUntil = 0;

    hs.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "touch" || e.button !== 0) return;
        if (e.target.closest && e.target.closest(".eb-aud")) return;
        down = true;
        dragging = false;
        startX = e.clientX;
        startLeft = hs.scrollLeft;
      },
      { signal }
    );

    window.addEventListener(
      "pointermove",
      (e) => {
        if (!down) return;
        const dx = e.clientX - startX;
        if (!dragging && Math.abs(dx) > 6) {
          dragging = true;
          hs.classList.add("nb-dragging");
        }
        if (dragging) {
          hs.scrollLeft = startLeft - dx;
        }
      },
      { signal }
    );

    const endDrag = () => {
      if (!down) return;
      down = false;
      if (dragging) {
        dragging = false;
        suppressClickUntil = Date.now() + 180;
        hs.classList.remove("nb-dragging");
      }
    };
    window.addEventListener("pointerup", endDrag, { signal });
    window.addEventListener("pointercancel", endDrag, { signal });

    // Prevent accidental button click right after drag-scrolling the option pill
    hs.addEventListener(
      "click",
      (e) => {
        if (Date.now() < suppressClickUntil) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      { capture: true, signal }
    );

    // Allow vertical mouse wheel over the pill to scroll horizontally through options
    hs.addEventListener(
      "wheel",
      (e) => {
        if (hs.scrollWidth <= hs.clientWidth) return;
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (delta) {
          e.preventDefault();
          hs.scrollLeft += delta;
        }
      },
      { passive: false, signal }
    );
  }

  _setupTts() {
    if (!isTtsSupported()) return;
    const reader = this._shadow.getElementById("reader-container");
    const readerTop = this._shadow.querySelector(".reader-top");
    const hs = this._shadow.getElementById("eb-hs");
    if (!reader || !readerTop || !hs || this._shadow.getElementById("nb-tts-btn")) return;

    const signal = this._elAc ? this._elAc.signal : undefined;

    const makeSpeakerIcon = () =>
      createSvgIcon(
        [
          { tag: "path", attrs: { d: "M11 5L6 9H3v6h3l5 4V5z" } },
          { tag: "path", attrs: { d: "M15.5 8.5a5 5 0 0 1 0 7" } },
          { tag: "path", attrs: { d: "M18.5 5.5a9 9 0 0 1 0 13" } }
        ],
        18,
        { strokeWidth: 2 }
      );
    const makePlayIcon = () =>
      createSvgIcon(
        [{ tag: "path", attrs: { d: "M8 5v14l11-7z", fill: "currentColor", stroke: "none" } }],
        16
      );
    const makePauseIcon = () =>
      createSvgIcon(
        [
          { tag: "rect", attrs: { x: "6", y: "5", width: "4", height: "14", fill: "currentColor", stroke: "none" } },
          { tag: "rect", attrs: { x: "14", y: "5", width: "4", height: "14", fill: "currentColor", stroke: "none" } }
        ],
        16
      );
    const makeStopIcon = () =>
      createSvgIcon(
        [{ tag: "rect", attrs: { x: "6", y: "6", width: "12", height: "12", rx: "1.5", fill: "currentColor", stroke: "none" } }],
        16
      );
    const makeCloseIcon = () =>
      createSvgIcon([{ tag: "path", attrs: { d: "M18 6L6 18M6 6l12 12" } }], 16, { strokeWidth: 2.2 });

    // Toolbar button inside #eb-hs
    const ttsBtn = document.createElement("button");
    ttsBtn.type = "button";
    ttsBtn.id = "nb-tts-btn";
    ttsBtn.setAttribute("aria-label", "Read aloud (Text-to-Speech)");
    ttsBtn.setAttribute("title", "Read aloud (Text-to-Speech)");
    ttsBtn.setAttribute("aria-pressed", "false");
    ttsBtn.setAttribute("aria-controls", "nb-tts-bar");
    ttsBtn.replaceChildren(makeSpeakerIcon());
    const nbFs = this._shadow.getElementById("nb-fs-btn");
    if (nbFs) hs.insertBefore(ttsBtn, nbFs);
    else hs.appendChild(ttsBtn);

    // Compact TTS pill bar inside .reader-top
    const bar = document.createElement("div");
    bar.id = "nb-tts-bar";
    bar.className = "nb-tts-bar";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Text-to-Speech controls");
    bar.hidden = true;

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "nb-tts-play";
    playBtn.setAttribute("aria-label", "Play");
    playBtn.setAttribute("title", "Play / Pause");
    playBtn.replaceChildren(makePlayIcon());

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "nb-tts-stop";
    stopBtn.setAttribute("aria-label", "Stop");
    stopBtn.setAttribute("title", "Stop");
    stopBtn.replaceChildren(makeStopIcon());

    const spdBtn = document.createElement("button");
    spdBtn.type = "button";
    spdBtn.className = "nb-tts-spd";
    spdBtn.setAttribute("aria-label", "Reading speed");
    spdBtn.setAttribute("title", "Reading speed");
    spdBtn.textContent = "1×";

    const voiceSel = document.createElement("select");
    voiceSel.className = "nb-tts-voice";
    voiceSel.setAttribute("aria-label", "Voice");
    voiceSel.setAttribute("title", "Voice");

    const stat = document.createElement("span");
    stat.className = "nb-tts-stat";
    stat.setAttribute("role", "status");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "nb-tts-close";
    closeBtn.setAttribute("aria-label", "Close read aloud");
    closeBtn.setAttribute("title", "Close");
    closeBtn.replaceChildren(makeCloseIcon());

    bar.append(playBtn, stopBtn, spdBtn, voiceSel, stat, closeBtn);
    readerTop.appendChild(bar);

    const readCurrentPage = () => {
      const story = this._shadow.getElementById("story");
      const text = story ? (story.innerText || story.textContent || "").trim() : "";
      const attrLang = story ? story.getAttribute("lang") || "" : "";
      return { text, attrLang };
    };

    const populateVoices = () => {
      const voices = tts.getVoices();
      const { text, attrLang } = readCurrentPage();
      const target = detectTextLang(text, attrLang);
      const targetBase = baseLang(target);
      const prevVal = voiceSel.value;
      const hasEndpoint = !!this._config.ttsEndpoint;

      voiceSel.replaceChildren();
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = "Auto voice";
      voiceSel.appendChild(autoOpt);

      const allValues = new Set([""]);

      // Neural voices (Edge TTS server endpoint) — matching language first
      if (hasEndpoint) {
        const neuralMatch = NEURAL_VOICES.filter((v) => baseLang(v.lang) === targetBase);
        const neuralOther = NEURAL_VOICES.filter((v) => baseLang(v.lang) !== targetBase);
        for (const v of [...neuralMatch, ...neuralOther]) {
          const val = "neural:" + v.id;
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = v.name;
          voiceSel.appendChild(opt);
          allValues.add(val);
        }
      }

      // Local browser voices — matching language first
      const matching = voices.filter((v) => baseLang(v.lang) === targetBase);
      const others = voices.filter((v) => baseLang(v.lang) !== targetBase);
      for (const v of [...matching, ...others]) {
        const opt = document.createElement("option");
        opt.value = v.voiceURI;
        opt.textContent = `${v.name} (${v.lang})`;
        voiceSel.appendChild(opt);
        allValues.add(v.voiceURI);
      }

      voiceSel.value = prevVal && allValues.has(prevVal) ? prevVal : "";
      voiceSel.hidden = allValues.size <= 1;
    };

    const tts = createTtsController({
      getEndpoint: () => this._config.ttsEndpoint,
      onStateChange: ({ state, statusText, rate }) => {
        const playing = state === "playing";
        playBtn.replaceChildren(playing ? makePauseIcon() : makePlayIcon());
        playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
        spdBtn.textContent = `${rate}×`;
        stat.textContent = statusText || "";
        stat.hidden = !statusText;
        ttsBtn.setAttribute("aria-pressed", String(!bar.hidden));
      }
    });
    this._tts = tts;

    populateVoices();
    try {
      window.speechSynthesis.addEventListener("voiceschanged", populateVoices, { signal });
    } catch {}

    const closeTts = () => {
      tts.stop();
      bar.hidden = true;
      ttsBtn.setAttribute("aria-pressed", "false");
    };

    ttsBtn.addEventListener("click", () => {
      if (!bar.hidden) {
        closeTts();
        return;
      }
      bar.hidden = false;
      ttsBtn.setAttribute("aria-pressed", "true");
      populateVoices();
      const { text, attrLang } = readCurrentPage();
      tts.speak(text, attrLang);
    });

    playBtn.addEventListener("click", () => {
      if (tts.state === "playing") {
        tts.pause();
      } else if (tts.state === "paused") {
        tts.resume();
      } else {
        const { text, attrLang } = readCurrentPage();
        tts.speak(text, attrLang);
      }
    });

    stopBtn.addEventListener("click", () => tts.stop());
    spdBtn.addEventListener("click", () => tts.cycleSpeed());
    voiceSel.addEventListener("change", () => tts.setVoiceURI(voiceSel.value));
    closeBtn.addEventListener("click", closeTts);

    this.addEventListener("reader:pagechange", () => {
      tts.stop();
      if (!bar.hidden) populateVoices();
    });
    this.addEventListener("reader:close", closeTts);

    const langSel = this._shadow.getElementById("eb-lang");
    if (langSel) {
      langSel.addEventListener("change", () => {
        tts.stop();
        if (!bar.hidden) populateVoices();
      });
    }
  }
}

export function defineNbEpubReader() {
  if (!customElements.get("nb-epub-reader")) {
    customElements.define("nb-epub-reader", NbEpubReader);
  }
}
