/**
 * Tiny helper for netbook.lk book pages.
 * Put book data on the script tag:
 *   <script type="module" src="/assets/open-book.js"
 *     data-book='{"url":"/books/story.nbe","key":"...","watermark":"Order #123"}'></script>
 * And place <nb-epub-reader id="reader" allow-file-picker="false"></nb-epub-reader> on the page.
 */
const script =
  document.currentScript ||
  document.querySelector('script[data-book]');
const raw = script?.dataset?.book || "{}";
if (script) script.removeAttribute("data-book");
let book;
try {
  book = JSON.parse(raw);
} catch {
  book = {};
}

const reader =
  document.getElementById("reader") || document.querySelector("nb-epub-reader");
if (reader && book && typeof book === "object") {
  if (book.key && book.url) {
    reader.configure?.({ allowFilePicker: false });
    reader.loadProtected(book.url, {
      key: book.key,
      watermark: book.watermark || ""
    });
  } else if (book.url) {
    reader.loadFromUrl(book.url);
  }
}
