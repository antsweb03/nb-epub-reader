# NB-EPUB-Reader

Embeddable, zero-runtime-dependency JavaScript **EPUB 3** reader plugin by **netbook**.

Built as a standard Web Component (`<nb-epub-reader>`) with Shadow DOM CSS isolation, realistic 3D book page turns (two-page desktop spread & single-page mobile), multi-language support, free Text-to-Speech (including Sinhala neural voices), and hardened EPUB parsing.

---

## Supported Versions & Requirements

### Browser Support

| Browser | Minimum Version | Notes |
| --- | --- | --- |
| **Google Chrome** | **103+** | Desktop & Android |
| **Microsoft Edge** | **103+** | Desktop (includes built-in online neural voices for Sinhala/Tamil) |
| **Mozilla Firefox** | **113+** | Desktop & Android (full touch swipe & edge-tap support) |
| **Apple Safari** | **16.4+** | macOS & iOS / iPadOS |

**Required browser APIs** (checked automatically by `checkBrowserSupport()`):
- Custom Elements v1 (`customElements`)
- Constructable Stylesheets (`new CSSStyleSheet()`)
- Compression Streams API (`DecompressionStream` for ZIP/EPUB inflation)
- Web Crypto API (`crypto.subtle` — requires HTTPS or `localhost` for `.nbe` decryption)
- Web Speech API (`window.speechSynthesis`, optional — for free in-browser TTS)

### Book & Format Support

| Format / Feature | Supported Versions |
| --- | --- |
| **EPUB** | EPUB 3.0 / 3.2 / 3.3 (`.epub`), plus EPUB 2 NCX TOC fallback |
| **Protected Books** | `.nbe` (NB-EPUB AES-256-GCM encrypted container) |
| **Multi-Language** | Standard `<dc:language>` + EPUB Packer `eb:langs`, `eb:titles`, `eb:audio`, and `data-eb-tr` |
| **Media** | Packed images (`png`, `jpg`, `webp`, `avif`, `gif`, sanitized `svg`), packed audio, optional YouTube embeds |

### Runtime & Build Environment

| Environment | Requirement |
| --- | --- |
| **Plugin Version** | `1.0.2` |
| **JavaScript Target** | `ES2022` (ESM `dist/nb-epub-reader.js` & IIFE `dist/nb-epub-reader.iife.js`) |
| **Node.js** (dev / build / CLI / TTS server) | **Node.js `>= 18`** |

---

## Features

- **Web Component (`<nb-epub-reader>`):** Shadow DOM isolation prevents CSS clashes with the host site.
- **Realistic Book Page Turns:** Two-page spread flip on desktop/wide screens and natural single-page forward/backward flip on mobile with touch swipe, edge taps, and keyboard navigation (`←`, `→`, `PageUp`, `PageDown`, `Home`, `End`).
- **Distraction-Free Reader UI:** Compact top title/page pill and centered bottom controller pill (touch-scrollable on mobile) with a bottom-center show/hide handle and `Escape` dismissal.
- **Reading Tools:** Font size (`A-` / `A+`), bold, italic, serif/sans/auto font, alignment, Light / Dark / Eye Comfort / Reading themes, custom text & background colours, fullscreen toggle.
- **Navigation & Marks:** Table of Contents, per-language bookmarks, reading line marker, word highlights & notes.
- **Multi-Language & Audio:** Seamless in-page language switching, synced audio player, and free **Text-to-Speech** (Web Speech API + optional neural TTS endpoint for Sinhala & other languages).
- **Security Hardened:** ZIP-bomb & path-traversal protection, XXE rejection, allowlist SVG/HTML sanitization, and zero outbound network requests by default.

---

## How to Use

### 1. Drop-In HTML (Script Tag)

**ES Module (recommended, with SRI from `dist/sri-manifest.json`):**

```html
<script
  type="module"
  src="/assets/nb-epub-reader-v1.0.2.js"
  integrity="sha384-REPLACE_WITH_DIST_SRI_HASH"
  crossorigin="anonymous"></script>

<nb-epub-reader src="/books/story-001.epub"></nb-epub-reader>
```

**Classic Script (IIFE bundle):**

```html
<script defer src="/assets/nb-epub-reader.iife.js"></script>

<nb-epub-reader id="reader" allow-file-picker="true"></nb-epub-reader>

<script>
  window.addEventListener("DOMContentLoaded", () => {
    const reader = document.getElementById("reader");
    reader.configure({
      bookPrefixes: ["/books/"],
      allowYoutube: true,
      ttsEndpoint: "/api/tts" // optional neural TTS endpoint
    });
    reader.loadFromUrl("/books/story-001.epub");
  });
</script>
```

### 2. npm / Bundler Import (Vite, Webpack, etc.)

```js
import "nb-epub-reader"; // auto-registers <nb-epub-reader>

// Or import helpers explicitly:
import {
  NbEpubReader,
  defineNbEpubReader,
  checkBrowserSupport
} from "nb-epub-reader";
```

### 3. Legacy Global API

For backwards compatibility with older integrations, the plugin also exposes `window.NBEpubReader` and `window.EPUBReader`:

```js
window.EPUBReader.loadBookFromUrl("/books/story-001.epub");
window.EPUBReader.close();
```

---

## HTML Attributes

| Attribute | Values | Default | Description |
| --- | --- | --- | --- |
| `src` | URL path | `""` | Auto-loads an `.epub` book from an allowed prefix in `bookPrefixes`. |
| `theme` | `"light"` \| `"dark"` | System preference | Forces light or dark theme on the reader. |
| `allow-file-picker` | `"true"` \| `"false"` | `"true"` | Shows or hides the built-in "Choose EPUB file" / drag-and-drop open panel. |

---

## JavaScript API

### Methods on `<nb-epub-reader>`

| Method | Description |
| --- | --- |
| `reader.configure(options)` | Updates runtime configuration (chainable). Call before `loadFromUrl` / `loadProtected`. |
| `reader.loadFromUrl(url)` | Fetches and opens a plain `.epub` book from an allowed prefix. |
| `reader.loadFromFile(file)` | Opens a local `File` / `Blob` `.epub`. |
| `reader.loadProtected(url, { key, watermark })` | Fetches, decrypts (AES-256-GCM), and opens an encrypted `.nbe` book with optional watermark text. |
| `reader.close()` | Closes the currently open book and returns to the open panel. |
| `reader.destroy()` | Stops TTS/audio, aborts listeners, revokes blob URLs, and cleans up the component. |

### Events

All events bubble and cross the Shadow DOM boundary (`bubbles: true, composed: true`):

```js
reader.addEventListener("reader:open", (e) => {
  // e.detail: { title, id, pages }
});
reader.addEventListener("reader:pagechange", (e) => {
  // e.detail: { page, total }
});
reader.addEventListener("reader:close", () => {});
reader.addEventListener("reader:error", (e) => {
  // e.detail: { message }
});
```

---

## Configuration Options

Pass any of these to `reader.configure({ ... })`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `bookPrefixes` | `string[]` | `["/books/", "/demo/books/"]` | Allowed URL path prefixes for `loadFromUrl` / `loadProtected`. |
| `remoteImageHosts` | `string[]` | `[]` | Allowlisted HTTPS hostnames for remote book images. |
| `remoteAudioHosts` | `string[]` | `[]` | Allowlisted HTTPS hostnames for remote audio tracks. |
| `allowYoutube` | `boolean` | `false` | Enables embedded YouTube videos (`youtube-nocookie.com`). |
| `allowFilePicker` | `boolean` | `true` | Enables the built-in file picker and drag-and-drop open screen. |
| `loadExternalFonts` | `boolean` | `false` | Allows loading Google Fonts (Noto Sans Sinhala) externally. |
| `setDocumentTitle` | `boolean` | `true` | Updates `document.title` to the open book's title. |
| `ttsEndpoint` | `string` | `""` | Optional server TTS endpoint (e.g. `"/api/tts"`) for neural voices such as Sinhala across all browsers. |
| `allowedOrigins` | `string[]` | `[]` | Allowed `postMessage` origins for host-to-reader remote control (`"*"` is rejected). |
| `trustedMessageSource` | `Window \| null` | `null` | Restricts `postMessage` actions to a specific `Window` reference. |
| `limits` | `object \| null` | `null` | Optional overrides for parser safety limits (pages, nodes, media size). |

---

## Text-to-Speech (TTS) & Sinhala Voices

1. **In-Browser Free TTS (default):** Uses `window.speechSynthesis` with zero external requests. Works out of the box for any language installed in the user's browser/OS (Microsoft Edge includes free online Sinhala & Tamil voices natively).
2. **All-Browser Sinhala & Neural Voices (`ttsEndpoint`):** Chrome/Firefox/Safari on many devices do not ship a Sinhala OS voice. To enable studio-quality Sinhala (`si-LK-ThiliniNeural` / `si-LK-SameeraNeural`), Tamil (`ta-LK-SaranyaNeural` / `ta-LK-KumarNeural`), English, and 15+ other languages on every browser:
   - Mount the included Node handler [tools/tts-server.mjs](tools/tts-server.mjs) at `/api/tts` on your server (already mounted automatically in `npm run dev`).
   - Enable it in the reader:
     ```js
     reader.configure({ ttsEndpoint: "/api/tts" });
     ```

---

## Encrypted `.nbe` Books

Encrypt an `.epub` into an AES-256-GCM `.nbe` file:

```bash
npm run encrypt-book -- path/to/book.epub
```

Store the generated key server-side and deliver it only to authenticated, authorized users over HTTPS with `Cache-Control: no-store` and short-lived signed URLs. Open it via:

```js
await reader.loadProtected("/books/story-001.nbe", {
  key: userScopedHexOrBase64UrlKey,
  watermark: "user@example.com"
});
```

---

## Optional Features & CSP Guidance

By default, remote images, remote audio, external fonts, YouTube embeds, and server TTS are **disabled** (zero outbound network requests).

- **YouTube embeds (`allowYoutube: true`):** Uses `https://www.youtube-nocookie.com/embed/<id>` with `sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"`, `referrerpolicy="strict-origin-when-cross-origin"`, `loading="lazy"`, and `allow="encrypted-media; picture-in-picture; fullscreen"`. Requires `frame-src https://www.youtube-nocookie.com;` in your CSP.
- **External Google Fonts (`loadExternalFonts: true`):** Requires `style-src https://fonts.googleapis.com` and `font-src https://fonts.gstatic.com`.
- **Server TTS (`ttsEndpoint: "/api/tts"`):** Same-origin `/api/tts` works under `connect-src 'self'` and `media-src 'self' blob:`.

See [docs/SECURITY.md](docs/SECURITY.md), [docs/TECHNICAL.md](docs/TECHNICAL.md), [docs/TEST-REPORT.md](docs/TEST-REPORT.md), and [docs/feature-parity.md](docs/feature-parity.md) for full details.

---

## Development, Build & Testing

```bash
npm ci               # Install dependencies (Node.js >= 18)
npm run dev          # Start Vite dev server at http://localhost:5173/demo/index.html (includes /api/tts)
npm run build        # Build dist/ bundles + versioned files + dist/sri-manifest.json
npm run preview      # Preview production build
npm test             # Run unit tests (Vitest)
npm run test:e2e     # Generate fixtures & run real-browser security tests (Playwright)
```

---

## License

MIT — © netbook
