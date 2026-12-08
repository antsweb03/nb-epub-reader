// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReader } from "../src/core/create-reader.js";
import { createConfig } from "../src/config.js";
import { readerTemplate } from "../src/ui/template.js";
import { unzip, validateZipEntryPath, assertSafeXml } from "../src/core/zip.js";
import { sanitizeSvgBytes, safeHref, safeCss, httpsUrl } from "../src/core/sanitize.js";
import { createMessageBridge } from "../src/core/messaging.js";
import {
  STORAGE_PREFIX,
  readValidatedTheme,
  readValidatedFontSize,
  readValidatedOverrides,
  readValidatedPosition
} from "../src/core/storage.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function loadFixture(name) {
  const buf = readFileSync(join(fixturesDir, name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function makeFile(name) {
  const ab = loadFixture(name);
  return {
    name,
    size: ab.byteLength,
    async arrayBuffer() {
      return ab;
    }
  };
}

function goToFirstChapter(shadow, api) {
  let guard = 0;
  while (api.pageIndex === 0 && api.book?.pages?.[0]?.info && guard++ < 4) {
    shadow.getElementById("next").click();
  }
}

function mountReader(configOpts = {}) {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.appendChild(readerTemplate());
  document.body.appendChild(host);

  const errors = [];
  host.addEventListener("reader:error", (e) => errors.push(e.detail?.message || ""));

  const cfg = createConfig(configOpts);
  const api = createReader({ root: shadow, host, config: cfg });
  return { host, shadow, api, cfg, errors };
}

describe("NB-EPUB-Reader Security Test Suite", () => {
  let fetchSpy;
  let createdBlobs;
  let revokedBlobs;
  let origCreateObjectURL;
  let origRevokeObjectURL;

  beforeEach(() => {
    window.__XSS_FIRED__ = false;
    localStorage.clear();
    document.body.innerHTML = "";
    document.head.innerHTML = "";

    // Spy on global fetch to guarantee zero outbound network leaks
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Unexpected outbound fetch!");
    });

    // Track blob URLs created & revoked
    createdBlobs = new Map();
    revokedBlobs = [];
    origCreateObjectURL = URL.createObjectURL;
    origRevokeObjectURL = URL.revokeObjectURL;
    let blobSeq = 0;
    URL.createObjectURL = vi.fn((blob) => {
      const u = `blob:http://localhost/sec-test-${++blobSeq}`;
      createdBlobs.set(u, blob);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u) => {
      revokedBlobs.push(u);
    });

    // Polyfill ResizeObserver & matchMedia if missing in happy-dom
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (typeof window.matchMedia !== "function") {
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    }
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  // 1. <script>, <img onerror>, <svg onload>, <foreignObject>, malicious SVG asset
  it("1. strips <script>, <img onerror>, <svg onload>, <foreignObject>, and sanitizes SVG assets", async () => {
    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("01-xss-chapter.epub"));
    goToFirstChapter(shadow, api);

    const story = shadow.getElementById("story");
    expect(window.__XSS_FIRED__).toBe(false);
    expect(story.querySelector("script, iframe, object, embed, svg, foreignObject")).toBeNull();
    expect(story.innerHTML).not.toMatch(/onerror|onload|onclick|javascript:/i);
    expect(story.textContent).toContain("Safe paragraph text.");

    // Verify sanitized SVG blob has zero <script>, <foreignObject>, <image>, or on* handlers
    for (const blob of createdBlobs.values()) {
      if (blob.type === "image/svg+xml") {
        const text = await blob.text();
        expect(text).not.toMatch(/<script/i);
        expect(text).not.toMatch(/foreignObject/i);
        expect(text).not.toMatch(/on(?:load|click|error)=/i);
        expect(text).not.toMatch(/evil\.example/i);
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    api.destroy();
  });

  // 2. <a href="javascript:..."> and other dangerous protocols
  it("2. blocks javascript:, data:, file:, vbscript:, tel: links and enforces rel/target on safe links", async () => {
    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("02-dangerous-links.epub"));
    goToFirstChapter(shadow, api);

    const story = shadow.getElementById("story");
    const links = [...story.querySelectorAll("a")];
    const hrefs = links.map((a) => a.getAttribute("href"));

    expect(hrefs).toEqual(["https://example.com/safe", "mailto:reader@example.com"]);
    for (const a of links) {
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toContain("noopener");
      expect(a.getAttribute("rel")).toContain("noreferrer");
    }
    expect(window.__XSS_FIRED__).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Direct unit checks on safeHref
    expect(safeHref("javascript:alert(1)")).toBe("");
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeHref("file:///etc/passwd")).toBe("");
    expect(safeHref("vbscript:msgbox(1)")).toBe("");
    expect(safeHref("tel:+123456")).toBe("");
    expect(safeHref("https://user:pass@example.com")).toBe("");

    api.destroy();
  });

  // 3. Remote image / CSS / font / YouTube request — assert ZERO outbound requests
  it("3. blocks all remote images, CSS @import, remote fonts, and YouTube by default (zero outbound requests)", async () => {
    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("03-remote-resources.epub"));
    goToFirstChapter(shadow, api);

    const img = shadow.getElementById("img");
    const art = shadow.getElementById("art");
    const story = shadow.getElementById("story");

    // Remote image must not be set on <img>
    expect(img.getAttribute("src")).toBeNull();
    // YouTube iframe must not be created when allowYoutube is false (default)
    expect(art.querySelector("iframe")).toBeNull();
    // External Google Fonts link must not be injected by default
    expect(document.head.querySelector('link[href*="fonts.googleapis.com"]')).toBeNull();
    // Remote CSS url() must be stripped from inline styles
    expect(story.innerHTML).not.toMatch(/evil\.example|url\(/i);
    expect(story.innerHTML).toMatch(/112233|rgb\(17,\s*34,\s*51\)/);
    expect(safeCss("background: url(https://evil.example/a.png); color: #112233")).toBe("color:#112233");
    expect(httpsUrl("https://evil.example/pixel.png", [])).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();

    api.destroy();
  });

  // 4. Zip bomb (high compression ratio) and excessive entry count
  it("4a. rejects zip bomb with excessive compression ratio gracefully", async () => {
    const { api } = mountReader();
    await expect(api.loadBookFromFile(makeFile("04a-zip-bomb-ratio.epub"))).rejects.toThrow(
      /compression limits|too large/i
    );
    expect(window.__XSS_FIRED__).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    api.destroy();
  });

  it("4b. rejects ZIP with excessive entry count gracefully", async () => {
    const { api } = mountReader();
    await expect(api.loadBookFromFile(makeFile("04b-excessive-entries.epub"))).rejects.toThrow(
      /too many files/i
    );
    expect(window.__XSS_FIRED__).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    api.destroy();
  });

  // 5. Path traversal entry name ../../evil.txt
  it("5. blocks zip entry path traversal (../../evil.txt, absolute paths, backslashes)", async () => {
    const { api } = mountReader();
    await expect(api.loadBookFromFile(makeFile("05-path-traversal.epub"))).rejects.toThrow(
      /invalid file path/i
    );
    expect(() => validateZipEntryPath("../../evil.txt")).toThrow(/invalid file path/i);
    expect(() => validateZipEntryPath("/etc/passwd")).toThrow(/invalid file path/i);
    expect(() => validateZipEntryPath("OEBPS\\..\\evil.txt")).toThrow(/invalid file path/i);
    expect(() => validateZipEntryPath("C:/windows/system32")).toThrow(/invalid file path/i);
    expect(() => validateZipEntryPath("OEBPS/ch1.xhtml\0.txt")).toThrow(/invalid file path/i);
    api.destroy();
  });

  // 6. XXE payload in container.xml and OPF
  it("6. rejects XXE payloads in container.xml and OPF with a clean error", async () => {
    const { api } = mountReader();
    await expect(api.loadBookFromFile(makeFile("06a-xxe-container.epub"))).rejects.toThrow(
      /disallowed XML/i
    );
    await expect(api.loadBookFromFile(makeFile("06b-xxe-opf.epub"))).rejects.toThrow(
      /disallowed XML/i
    );
    expect(() => assertSafeXml('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a/>')).toThrow(
      /disallowed XML/i
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    api.destroy();
  });

  // 7. Malicious title/author/TOC metadata with HTML payloads
  it("7. renders malicious HTML in title, author, publisher, and TOC as inert textContent", async () => {
    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("07-malicious-metadata.epub"));

    const titleEl = shadow.getElementById("readerTitle");
    expect(titleEl.querySelector("img, script, svg")).toBeNull();
    expect(titleEl.textContent).toContain("<img src=x onerror=");

    // Open TOC panel and inspect rendered DOM
    const tocBtn = shadow.getElementById("eb-toc-btn");
    tocBtn.click();
    const toc = shadow.getElementById("eb-toc");
    expect(toc.querySelector("img, script, svg[onload]")).toBeNull();
    expect(toc.textContent).toContain("TOC XSS");

    // Check Author/Info page DOM
    const art = shadow.getElementById("art");
    expect(art.querySelector("script, svg[onload]")).toBeNull();

    expect(window.__XSS_FIRED__).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    api.destroy();
  });

  // 8. Malicious annotation / highlight note text
  it("8. renders malicious annotation / highlight notes safely with textContent (no XSS)", async () => {
    const payload = '<img src=x onerror=window.__XSS_FIRED__=true><script>window.__XSS_FIRED__=true</script>';
    // Pre-populate a highlight with malicious note in namespaced storage
    const storeKey = STORAGE_PREFIX + "marks2:urn:uuid:sec-test-001:2";
    localStorage.setItem(
      storeKey,
      JSON.stringify({
        v: 2,
        byLang: {
          en: {
            bm: [],
            line: null,
            wm: [
              {
                id: "abcd1234",
                lang: "en",
                page: 1,
                block: 0,
                start: 0,
                end: 6,
                text: "Normal",
                occ: 0,
                color: "y",
                note: payload,
                ts: Date.now()
              }
            ]
          }
        }
      })
    );

    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("07-malicious-metadata.epub"));

    // Open TOC / Highlights panel
    shadow.getElementById("eb-toc-btn").click();
    const toc = shadow.getElementById("eb-toc");
    expect(toc.querySelector("img, script")).toBeNull();
    expect(toc.textContent).toContain("<img src=x onerror=");
    expect(window.__XSS_FIRED__).toBe(false);
    api.destroy();
  });

  // 9. Forged postMessage from wrong origin / wrong source / unknown action / wildcard targetOrigin
  it("9. ignores forged postMessage from wrong origin, wrong source, or unknown action and rejects wildcard send", () => {
    const trustedWin = { postMessage: vi.fn() };
    const attackerWin = { postMessage: vi.fn() };
    const actions = [];

    const bridge = createMessageBridge({
      allowedOrigins: ["https://netbook.lk"],
      trustedSource: trustedWin,
      onAction: (d) => actions.push(d)
    });

    // Wrong origin
    bridge.handleMessage({
      origin: "https://evil.example",
      source: trustedWin,
      data: { type: "nb-epub-reader", action: "nextPage" }
    });
    // Wrong source
    bridge.handleMessage({
      origin: "https://netbook.lk",
      source: attackerWin,
      data: { type: "nb-epub-reader", action: "nextPage" }
    });
    // Unknown action
    bridge.handleMessage({
      origin: "https://netbook.lk",
      source: trustedWin,
      data: { type: "nb-epub-reader", action: "evalScript", code: "alert(1)" }
    });
    // Invalid goToPage payload
    bridge.handleMessage({
      origin: "https://netbook.lk",
      source: trustedWin,
      data: { type: "nb-epub-reader", action: "goToPage", page: -5 }
    });
    expect(actions).toHaveLength(0);

    // Valid trusted message succeeds
    bridge.handleMessage({
      origin: "https://netbook.lk",
      source: trustedWin,
      data: { type: "nb-epub-reader", action: "goToPage", page: 2 }
    });
    expect(actions).toEqual([{ type: "nb-epub-reader", action: "goToPage", page: 2 }]);

    // Wildcard targetOrigin must be refused
    expect(() => bridge.send(trustedWin, { action: "close" }, "*")).toThrow(/targetOrigin/i);
    expect(trustedWin.postMessage).not.toHaveBeenCalled();

    bridge.destroy();
  });

  // 10. Tampered localStorage values
  it("10. handles tampered localStorage values safely without crashing or prototype pollution", async () => {
    localStorage.setItem(STORAGE_PREFIX + "theme", '<script>alert(1)</script>');
    localStorage.setItem(STORAGE_PREFIX + "fs", "999999");
    localStorage.setItem(STORAGE_PREFIX + "ov", "{not valid json!!!");
    localStorage.setItem(STORAGE_PREFIX + "pos:urn:uuid:sec-test-001", "i999999");
    localStorage.setItem(
      STORAGE_PREFIX + "marks2:urn:uuid:sec-test-001:2",
      '{"v":2,"byLang":{"__proto__":{"polluted":true},"constructor":{"bm":[0]},"en":{"bm":["bad",-1,9999],"wm":"not-an-array"}}}'
    );

    expect(readValidatedTheme()).toBe("");
    expect(readValidatedFontSize()).toBe(1);
    expect(readValidatedOverrides()).toEqual({ align: "", font: "", italic: false, color: "", bg: "" });
    expect(readValidatedPosition("urn:uuid:sec-test-001", [{ pageNumber: 1 }, { pageNumber: 2 }])).toBe(1);

    const { host, api } = mountReader();
    await api.loadBookFromFile(makeFile("07-malicious-metadata.epub"));

    expect(({}).polluted).toBeUndefined();
    expect(["dark", "light"]).toContain(host.dataset.theme);
    expect(window.__XSS_FIRED__).toBe(false);
    api.destroy();
  });

  // 11. Deeply nested HTML DoS & destroy() cleanup
  it("11. survives deeply nested HTML without stack overflow and revokes blob URLs on destroy()", async () => {
    const { shadow, api } = mountReader();
    await api.loadBookFromFile(makeFile("08-deep-nesting.epub"));
    goToFirstChapter(shadow, api);

    const story = shadow.getElementById("story");
    expect(story.textContent).toContain("Top text");

    // Load XSS fixture with SVG blob to verify blob URL revocation on destroy()
    await api.loadBookFromFile(makeFile("01-xss-chapter.epub"));
    const createdCount = createdBlobs.size;
    api.destroy();
    expect(revokedBlobs.length).toBeGreaterThanOrEqual(createdCount);
  });
});
