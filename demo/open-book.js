/**
 * Tiny helper for netbook.lk book pages.
 * Put book data on the script tag:
 *   <script type="module" src="/assets/open-book.js"
 *     data-book='{"url":"/books/story.nbe","key":"...","watermark":"Order #123"}'></script>
 * And place <nb-epub-reader id="reader" allow-file-picker="false"></nb-epub-reader> on the page.
 */
const script = document.currentScript;
const raw = script?.dataset?.book || "{}";
let book;
try {
  book = JSON.parse(raw);
} catch {
  console.error("NB-EPUB-Reader: invalid data-book JSON");
  book = {};
}

const reader =
  document.getElementById("reader") || document.querySelector("nb-epub-reader");
if (!reader) {
  console.error("NB-EPUB-Reader: no <nb-epub-reader> element found");
} else if (book.key && book.url) {
  reader.configure?.({ allowFilePicker: false });
  reader.loadProtected(book.url, {
    key: book.key,
    watermark: book.watermark || ""
  });
} else if (book.url) {
  reader.loadFromUrl(book.url);
}
