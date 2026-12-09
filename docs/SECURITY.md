# NB-EPUB-Reader — Security Documentation

**Product:** NB-EPUB-Reader 1.0  
**Author:** netbook  

## 1. Security Model & Honest Boundaries

NB-EPUB-Reader is a zero-runtime-dependency, embeddable browser JavaScript EPUB 3 reader built with Shadow DOM.

- **Untrusted EPUB safety:** Chapter XHTML is never injected as raw HTML or executed in a scripted frame. Content is parsed in an inert `DOMParser` document, reduced to a strict text + `<p>/<span>/<br>/<a>` subset, and rebuilt with `document.createElement` / `document.createTextNode`. Embedded SVGs are sanitized in place with a strict DOM allowlist and serialized once before `blob:` URL creation.
- **Zero outbound requests by default:** Remote images, remote audio, YouTube embeds, and external Google Fonts are **all disabled by default**.
- **`.nbe` encrypted containers (NOT DRM):** The `.nbe` format encrypts EPUB bytes at rest/in transit using AES-256-GCM with a unique random 12-byte IV per file. Because decryption occurs client-side after the decryption key is delivered to an authorized client, **`.nbe` is obfuscation / casual-download deterrence, not DRM**. A determined user who receives the key can recover the decrypted bytes in memory.
- **Real access control belongs on your server:**
  - Require authenticated sessions and authorization checks before serving `.nbe` files or keys.
  - Use short-lived signed URLs and `Cache-Control: no-store` on both book downloads and key responses.
  - Never embed raw decryption keys in public or cacheable HTML.
  - Use per-user watermarking (`loadProtected(url, { key, watermark: "Order #123" })`) as a leak-tracing deterrent.
  - Serve everything over HTTPS (required by Web Crypto).

## 2. Data Stored Locally

| Data | Where | Sent to server? |
|------|-------|-----------------|
| Reading preferences, page position, bookmarks, highlights | Browser `localStorage` (`nb-epub:*` keys, schema-validated on read) | No |
| Book file bytes & decrypted buffer | Memory only (zeroed & released on close/`destroy()`) | Only fetched same-origin from host site |
| Book decryption key | Memory only (imported as non-extractable `CryptoKey`; never stored in `localStorage`/IndexedDB/Cache) | Host site responsibility |

## 3. Content Security Policy (CSP) Guidance

### A. Minimum CSP Requirements for the Plugin to Work (Existing Host Pages)

If you embed `<nb-epub-reader>` into an existing site that already has its own CSP, add **only** these minimum directives so the plugin functions without breaking the rest of your page:

- `script-src`: allow `'self'` or your CDN origin hosting `nb-epub-reader-v1.0.1.js` (use Subresource Integrity `integrity="sha384-..."`).
- `img-src`: include `blob: data:` (internal EPUB images use `blob:` URLs; watermarks use SVG `data:` URLs).
- `media-src`: include `blob:` (internal EPUB audio uses `blob:` URLs).
- `style-src`: **no `'unsafe-inline'` required** (Shadow DOM uses `adoptedStyleSheets` and CSSOM).

Minimum additive snippet:
```http
script-src 'self';
img-src 'self' blob: data:;
media-src 'self' blob:;
```

### B. Strict Example for a Dedicated Reader Page

For a standalone page whose only purpose is hosting `<nb-epub-reader>` (no third-party analytics, ads, or widgets):

```http
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'self';
```

### C. Optional Feature CSP Additions

| Optional Feature | Config Option | Required CSP Addition | Residual Risk |
|------------------|---------------|-----------------------|---------------|
| YouTube embeds | `allowYoutube: true` | `frame-src https://www.youtube-nocookie.com;` | Sends user IP & video ID requests to Google/YouTube when a book contains a YouTube marker; iframe runs with `sandbox="allow-scripts allow-presentation allow-popups"` and `referrerpolicy="no-referrer"`. |
| Google Fonts (Sinhala) | `loadExternalFonts: true` | `style-src ... https://fonts.googleapis.com; font-src ... https://fonts.gstatic.com;` | Leaks page visit to Google Fonts; prefer self-hosting fonts instead. |
| Remote CDN images | `remoteImageHosts: ["cdn.example.com"]` | `img-src ... https://cdn.example.com;` | Only explicitly allowlisted HTTPS hosts are loaded (`referrerpolicy="no-referrer"`). |
| Remote CDN audio | `remoteAudioHosts: ["cdn.example.com"]` | `media-src ... https://cdn.example.com;` | Only explicitly allowlisted HTTPS hosts are loaded. |

## 4. ZIP & DoS Limits

Default limits (configurable via `configure({ limits: { ... } })`):
- Archive size: 50 MB (`file`)
- Total decompressed bytes: 100 MB (`plain`), enforced while streaming (lying ZIP headers are caught mid-stream)
- Max compression ratio: 100:1 (`maxRatio`, for entries >= 1024 B)
- Max ZIP entries: 5,000 (`entries`)
- Max single chapter XHTML: 5 MB (`chapterBytes`)
- Max cumulative parsed XHTML across all spine items: 20 MB (`totalChapterBytes`)
- Max spine items: 2,000 (`spine`); max pages: 5,000 (`pages`)
- Max HTML/SVG recursion depth: 64 (`maxDepth`)
- Max single media asset: 15 MB (`media`); max total media: 100 MB (`mediaTotal`); max decoded image pixels: 25 MP (`maxImagePixels`)
