# Feature parity checklist

Source: `vendor/FINETBOOK_READER_FINAL.html`

## Open book

- [x] Hosted URL open (`src` / `loadFromUrl`)
- [x] File picker
- [x] Drag and drop
- [x] Password / encrypted legacy formats (as in original decoder)
- [x] Friendly error messages

## Reading

- [x] Page flip animation (with on/off)
- [x] Two-page spread on desktop
- [x] Single page on phones / tablets
- [x] Table of contents
- [x] Page indicator
- [x] Previous / next
- [x] Keyboard navigation
- [x] Touch swipe

## Book pages

- [x] Cover / title page
- [x] Author and book details page
- [x] Watermark
- [x] Text-only two-column spread

## Media

- [x] Narration audio per language
- [x] Language switch
- [x] YouTube (privacy mode)
- [x] Remote images (allowlist)

## Style tools

- [x] Dark theme
- [x] Eye comfort / reading tones
- [x] Font size, bold, italic
- [x] Alignment and font family
- [x] Text / background colour
- [x] Reset

## Screen

- [x] Fullscreen
- [x] Hide / show toolbars on touch
- [x] Safe-area padding

## Marks

- [x] Bookmarks
- [x] Reading line
- [x] Word highlights (as in original)

## Preferences

- [x] `localStorage` keys keep `eb-` prefix

## Plugin extras

- [x] Web component `<nb-epub-reader>`
- [x] Shadow DOM style isolation
- [x] Events: `reader:open`, `reader:pagechange`, `reader:close`, `reader:error`
- [x] Protected `.nbe` books + encrypt tool
- [x] Right-click / drag / print deterrents (from original)
- [x] Legacy `window.EPUBReader.loadBookFromUrl`
