# NB-EPUB-Reader — Test Report

**Version:** 1.0.2  
**Sample fixture:** `tests/fixtures/sample.epub` (Netbook EPUB 3, dual language + audio)

## Unit tests

| Area | Result |
|------|--------|
| Protected book encrypt / decrypt round-trip | See `npm test` |
| Wrong key rejected | See `npm test` |
| Magic / format detection | See `npm test` |

## Manual / browser checklist

Run `npm run build` then open `demo/index.html` via `npm run dev`.

| Check | Desktop Chrome | Firefox | Safari / WebKit |
|-------|----------------|---------|-----------------|
| Open sample EPUB | pending | pending | pending |
| Page next/prev + flip | pending | pending | pending |
| Language switch + audio | pending | pending | pending |
| Theme / font tools | pending | pending | pending |
| Mobile layout | pending | pending | pending |
| Protected `.nbe` open | pending | pending | pending |
| Right-click blocked while reading | pending | pending | pending |

Update this table after QA and attach Playwright results when added.

## Supported browsers

- Chrome / Edge 103+
- Firefox 113+
- Safari / iOS Safari 16.4+
- Current Android Chrome / Samsung Internet

Older browsers show a clear update message (`checkBrowserSupport`).
