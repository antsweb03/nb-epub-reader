import { createConfig, mergeConfig } from "./config.js";
import { checkBrowserSupport } from "./browser-support.js";
import { ensureFonts } from "./fonts.js";
import { readerTemplate } from "./ui/template.js";
import baseStyles from "./ui/styles.css?inline";
import glassStyles from "./ui/glass.css?inline";
import { createReader } from "./generated/create-reader.js";

let sharedSheets = null;
function getSheets() {
  if (sharedSheets) return sharedSheets;
  // base = generated from the original reader, glass = hand-written theme on top
  sharedSheets = [baseStyles, glassStyles].map((css) => {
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
    try {
      this._api?.close?.(true);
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
    ensureFonts();
    this._shadow.adoptedStyleSheets = getSheets();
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

    const src = this.getAttribute("src");
    if (src) {
      try {
        await this._api.loadBookFromUrl(src);
      } catch (e) {
        /* errors already surfaced via msg / reader:error */
      }
    }
  }
}

export function defineNbEpubReader() {
  if (!customElements.get("nb-epub-reader")) {
    customElements.define("nb-epub-reader", NbEpubReader);
  }
}
