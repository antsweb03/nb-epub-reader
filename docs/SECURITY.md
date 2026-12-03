# NB-EPUB-Reader — Security Document

**Product:** NB-EPUB-Reader 1.0  
**Audience:** netbook.lk / customer technical and security review

## 1. Summary

NB-EPUB-Reader is a browser JavaScript plugin that opens Netbook EPUB 3 books in the page. It does not send personal data to third-party servers. Download protection uses encrypted book files (`.nbe`) plus a per-book key supplied by the host site.

**Honest limit:** No website can fully stop a skilled person from copying content their browser can display. This product stops casual downloads, makes a saved file useless in other EPUB apps, and supports watermarks for tracing leaks.

## 2. Data handled

| Data | Where | Sent to server? |
|------|--------|-----------------|
| Reading preferences, page position, bookmarks | Browser `localStorage` (`eb-*` keys) | No |
| Book file bytes | Memory only while reading | Only fetched from the host site |
| Book decryption key | Passed by the host page; imported as non-extractable where possible | Host site responsibility |

## 3. Content safety

- EPUB ZIP entries are size-capped (zip-bomb limits).
- Chapter HTML is reduced to a small whitelist (`p`, `span`, `br`, safe links).
- Scripts, styles, iframes (except controlled YouTube), and objects from the book are not executed.
- Book URLs must be same-origin and under configured path prefixes (`/books/` by default).
- Remote image / audio hosts can be allow-listed.

## 4. Protected books (`.nbe`)

- Format: `NBE1` magic + 12-byte IV + AES-256-GCM ciphertext.
- Encrypt with `tools/encrypt-book.mjs`. Store the printed key with the book record.
- The host page must pass the key only to readers who are allowed to open the book.
- Without a server gateway, a technical user who receives the key can decrypt the file. A gateway can be added later without changing the `.nbe` format.

## 5. Recommended CSP (host site)

```
default-src 'self';
script-src 'self';
style-src 'self' https://fonts.googleapis.com;
font-src https://fonts.gstatic.com;
img-src 'self' blob: data: https:;
media-src 'self' blob: https:;
frame-src https://www.youtube-nocookie.com;
connect-src 'self';
base-uri 'none';
object-src 'none';
form-action 'none';
```

Tune `img-src` / `media-src` to your CDN hosts when ready.

## 6. Site requirements

- HTTPS (required for Web Crypto decryption).
- Do not put raw book keys in public, cacheable HTML for anonymous users if books are paid.

## 7. Reporting issues

Report security issues privately to the project contact provided in the handover document. Do not open public issues for active vulnerabilities.
