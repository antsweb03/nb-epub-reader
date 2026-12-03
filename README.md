# NB-EPUB-Reader

JavaScript EPUB 3 reader plugin for **netbook.lk**.

```html
<script type="module" src="/assets/nb-epub-reader.js"></script>
<nb-epub-reader src="/books/story-001.epub"></nb-epub-reader>
```

## Features

- Full FineTbook / Netbook reader behaviour (page flip, audio, languages, YouTube, themes, marks)
- Web component with Shadow DOM (no CSS clashes with the host site)
- Protected books (`.nbe` AES-256-GCM) + encrypt CLI
- Events for host pages: open / page change / close / error
- Legacy `window.EPUBReader.loadBookFromUrl`

## Develop

```bash
npm install
npm run build
npm run dev
```

Demo: [demo/index.html](demo/index.html)

## Encrypt a book

```bash
node tools/encrypt-book.mjs path/to/book.epub
```

Store the printed key with the book on the server. Pass it only to allowed readers via `loadProtected` or `demo/open-book.js`.

## Docs for customer delivery

- [docs/SECURITY.md](docs/SECURITY.md)
- [docs/TECHNICAL.md](docs/TECHNICAL.md)
- [docs/TEST-REPORT.md](docs/TEST-REPORT.md)
- [docs/feature-parity.md](docs/feature-parity.md)

## License

UNLICENSED — delivered for netbook.lk / customer use under contract.
