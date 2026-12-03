import { defineNbEpubReader, NbEpubReader } from "./reader-element.js";
import { createConfig } from "./config.js";
import { checkBrowserSupport } from "./browser-support.js";
import {
  decryptProtectedBook,
  encryptProtectedBook,
  isProtectedBook,
  keyToHex,
  keyToBase64Url
} from "./core/protected-book.js";

defineNbEpubReader();

function legacyApi() {
  return {
    async loadBookFromUrl(url, password) {
      let el = document.querySelector("nb-epub-reader");
      if (!el) {
        el = document.createElement("nb-epub-reader");
        document.body.appendChild(el);
      }
      return el.loadFromUrl(url, password);
    },
    async loadBookFromFile(file) {
      let el = document.querySelector("nb-epub-reader");
      if (!el) {
        el = document.createElement("nb-epub-reader");
        document.body.appendChild(el);
      }
      return el.loadFromFile(file);
    },
    close() {
      document.querySelector("nb-epub-reader")?.close();
    }
  };
}

const api = legacyApi();
if (typeof window !== "undefined") {
  window.NBEpubReader = Object.freeze({
    NbEpubReader,
    define: defineNbEpubReader,
    createConfig,
    checkBrowserSupport,
    decryptProtectedBook,
    encryptProtectedBook,
    isProtectedBook,
    keyToHex,
    keyToBase64Url,
    loadBookFromUrl: api.loadBookFromUrl,
    loadBookFromFile: api.loadBookFromFile,
    close: api.close
  });
  // Back-compat with FINETBOOK_READER_FINAL.html
  window.EPUBReader = Object.freeze({
    loadBookFromUrl: api.loadBookFromUrl,
    loadBookFromFile: api.loadBookFromFile,
    close: api.close
  });
  window.loadBookFromUrl = api.loadBookFromUrl;
}

export {
  NbEpubReader,
  defineNbEpubReader,
  createConfig,
  checkBrowserSupport,
  decryptProtectedBook,
  encryptProtectedBook,
  isProtectedBook,
  keyToHex,
  keyToBase64Url
};
