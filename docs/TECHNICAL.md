# NB-EPUB-Reader — Technical Documentation

## Install on netbook.lk (PHP)

1. Copy `dist/nb-epub-reader.js` (and optional `open-book.js`) to your public assets folder.
2. Encrypt each book: `node tools/encrypt-book.mjs path/to/book.epub` and upload the `.nbe` file.
3. On the book page:

```html
<script type="module" src="/assets/nb-epub-reader.js?v=1.0.2"></script>
<nb-epub-reader id="reader" allow-file-picker="false"></nb-epub-reader>
<script type="module" src="/assets/open-book.js"
  data-book='{"url":"/books/story.nbe","key":"HEX_OR_BASE64URL_KEY","watermark":"Order #123"}'></script>
```

Escape JSON when printing from PHP (`htmlspecialchars(..., ENT_QUOTES)`).

For plain (unprotected) EPUB during testing:

```html
<nb-epub-reader src="/books/sample.epub"></nb-epub-reader>
```

## Element API

### Attributes

| Attribute | Description |
|-----------|-------------|
| `src` | Same-origin `.epub` or `.nbe` path under an allowed prefix |
| `theme` | `dark` or light (default) |
| `allow-file-picker` | `true` / `false` |

### Methods

- `configure({ bookPrefixes, remoteImageHosts, remoteAudioHosts, allowYoutube, allowFilePicker, setDocumentTitle })`
- `loadFromUrl(url)`
- `loadFromFile(file)`
- `loadProtected(url, { key, watermark })`
- `close()`

### Events

- `reader:open` — `{ title, id, pages }`
- `reader:pagechange` — `{ page, total }`
- `reader:close`
- `reader:error` — `{ message }`

### Legacy

`window.EPUBReader.loadBookFromUrl(url)` still works for older integrations.

## Build

```bash
npm install
npm run build
```

Outputs:

- `dist/nb-epub-reader.js` (ES module)
- `dist/nb-epub-reader.iife.js` (classic script, global `NBEpubReader`)

## Architecture

- `src/reader-element.js` — `<nb-epub-reader>` custom element + Shadow DOM
- `src/generated/create-reader.js` — packaged from the original FineTbook reader (feature parity)
- `src/core/protected-book.js` — `.nbe` encrypt/decrypt helpers
- `tools/encrypt-book.mjs` — CLI for publishers
- `tools/package-from-original.mjs` — regenerates generated sources from `vendor/FINETBOOK_READER_FINAL.html`
