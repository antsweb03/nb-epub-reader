import { test, expect } from "@playwright/test";
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(rootDir, "dist");
const fixturesDir = join(rootDir, "security-tests", "fixtures");
const sriManifest = JSON.parse(readFileSync(join(distDir, "sri-manifest.json"), "utf8"));
const version = sriManifest.version;
const versionedEsFile = `nb-epub-reader-v${version}.js`;
const versionedEsSri = sriManifest.files[versionedEsFile].integrity;

const MINIMAL_CSP =
  "script-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:;";
const STRICT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none';";

function makeHarnessHtml({ cspMode = "none" } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Security E2E Harness (${cspMode})</title>
  <script type="module" src="/dist/${versionedEsFile}" integrity="${versionedEsSri}" crossorigin="anonymous"></script>
</head>
<body>
  <nb-epub-reader id="reader" allow-file-picker="true"></nb-epub-reader>
</body>
</html>`;
}

let server;
let baseUrl;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath === "/" || urlPath === "/minimal-csp" || urlPath === "/strict-csp") {
      const headers = { "Content-Type": "text/html; charset=utf-8" };
      if (urlPath === "/minimal-csp") headers["Content-Security-Policy"] = MINIMAL_CSP;
      if (urlPath === "/strict-csp") headers["Content-Security-Policy"] = STRICT_CSP;
      res.writeHead(200, headers);
      res.end(makeHarnessHtml({ cspMode: urlPath }));
      return;
    }
    if (urlPath.startsWith("/dist/")) {
      const file = join(distDir, urlPath.slice("/dist/".length));
      if (existsSync(file)) {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(readFileSync(file));
        return;
      }
    }
    if (urlPath.startsWith("/books/")) {
      const file = join(fixturesDir, urlPath.slice("/books/".length));
      if (existsSync(file)) {
        res.writeHead(200, { "Content-Type": "application/epub+zip" });
        res.end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((resolveStart) => server.listen(0, "127.0.0.1", resolveStart));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  await new Promise((resolveClose) => server.close(resolveClose));
});

/**
 * Attach universal security invariants to a Playwright page:
 * - Zero dialogs (alert/confirm/prompt)
 * - Zero uncaught page errors
 * - Zero outbound network requests outside the local test server
 */
function attachSecurityMonitors(page, { allowYoutubeIntercept = false } = {}) {
  const dialogs = [];
  const pageErrors = [];
  const unexpectedRequests = [];
  const cspViolations = [];

  page.on("dialog", async (d) => {
    dialogs.push(d.message());
    await d.dismiss();
  });
  page.on("pageerror", (err) => {
    pageErrors.push(String(err));
  });
  page.on("request", (req) => {
    const u = req.url();
    if (
      u.startsWith(baseUrl) ||
      u.startsWith("blob:") ||
      u.startsWith("data:") ||
      u === "about:blank"
    ) {
      return;
    }
    if (allowYoutubeIntercept && u.startsWith("https://www.youtube-nocookie.com/embed/")) {
      return;
    }
    unexpectedRequests.push(u);
  });

  return {
    dialogs,
    pageErrors,
    unexpectedRequests,
    cspViolations,
    async installCspListener() {
      await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener("securitypolicyviolation", (e) => {
          window.__cspViolations.push({
            directive: e.violatedDirective,
            blockedURI: e.blockedURI
          });
        });
      });
    },
    async assertClean() {
      const pwned = await page.evaluate(() => Boolean(window.__pwned || window.__XSS_FIRED__));
      expect(pwned, "XSS canary window.__pwned / __XSS_FIRED__ must never be set").toBe(false);
      expect(dialogs, "No alert/confirm/prompt dialogs may fire").toEqual([]);
      expect(unexpectedRequests, "Zero outbound requests outside test server").toEqual([]);
      expect(pageErrors, "Zero uncaught page errors").toEqual([]);
    }
  };
}

async function openFixture(page, fixtureName, { expectError = false, config = null } = {}) {
  return page.evaluate(
    async ({ name, expectErr, cfg }) => {
      const reader = document.getElementById("reader");
      await customElements.whenDefined("nb-epub-reader");
      if (cfg) reader.configure(cfg);

      let lastErr = "";
      const onErr = (e) => {
        lastErr = e.detail?.message || "";
      };
      reader.addEventListener("reader:error", onErr);

      let thrown = "";
      try {
        await reader.loadFromUrl(`/books/${name}`);
      } catch (e) {
        thrown = e?.message || String(e);
      }

      // Advance past virtual author/info page to chapter 1 if book opened
      if (!thrown && reader.shadowRoot) {
        const nextBtn = reader.shadowRoot.getElementById("next");
        for (let i = 0; i < 3; i++) {
          const ind = reader.shadowRoot.getElementById("ind")?.textContent || "";
          if (/About the author|Title/i.test(ind) && nextBtn && !nextBtn.disabled) {
            nextBtn.click();
          } else {
            break;
          }
        }
      }

      const msgEl = reader.shadowRoot?.getElementById("msg");
      reader.removeEventListener("reader:error", onErr);
      return {
        thrown,
        lastErr,
        uiMsg: msgEl?.textContent || "",
        storyHtml: reader.shadowRoot?.getElementById("story")?.innerHTML || "",
        storyText: reader.shadowRoot?.getElementById("story")?.textContent || "",
        imgSrc: reader.shadowRoot?.getElementById("img")?.getAttribute("src") || "",
        titleText: reader.shadowRoot?.getElementById("readerTitle")?.textContent || ""
      };
    },
    { name: fixtureName, expectErr: expectError, cfg: config }
  );
}

test("1. XSS chapter payloads + SVG bypass vectors + SVG blob URL opened in new Chromium tab", async ({
  page,
  context
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  const res = await openFixture(page, "01-xss-chapter.epub");

  expect(res.thrown).toBe("");
  expect(res.storyText).toContain("Safe paragraph text.");
  expect(res.storyHtml).not.toMatch(/<script|<iframe|<object|<embed|<svg|foreignObject|onerror|onload/i);

  // Advance to the next page where evil.svg is rendered as the page illustration
  const svgBlobUrl = await page.evaluate(() => {
    const sr = document.getElementById("reader").shadowRoot;
    let src = sr.getElementById("img")?.getAttribute("src") || "";
    const nextBtn = sr.getElementById("next");
    for (let i = 0; i < 4 && !src && nextBtn && !nextBtn.disabled; i++) {
      nextBtn.click();
      src = sr.getElementById("img")?.getAttribute("src") || "";
    }
    return src;
  });
  expect(svgBlobUrl).toMatch(/^blob:/);

  // Open the sanitized SVG blob: URL directly in a brand-new Chromium tab!
  const newTab = await context.newPage();
  const tabMon = attachSecurityMonitors(newTab);
  await newTab.goto(svgBlobUrl);
  await newTab.waitForTimeout(250);

  const svgCheck = await newTab.evaluate(() => ({
    rootTag: document.documentElement?.tagName?.toLowerCase() || "",
    hasDangerous: Boolean(
      document.querySelector("script, foreignObject, image, use, a, animate, set, style, iframe")
    ),
    hasSafeRect: Boolean(document.querySelector("rect")),
    rectFill: document.querySelector("rect")?.getAttribute("fill") || "",
    pwned: Boolean(window.__pwned || window.__XSS_FIRED__)
  }));

  expect(svgCheck.rootTag).toBe("svg");
  expect(svgCheck.hasDangerous).toBe(false);
  expect(svgCheck.hasSafeRect).toBe(true);
  expect(svgCheck.rectFill).toBe("url(#g1)");
  expect(svgCheck.pwned).toBe(false);
  await tabMon.assertClean();
  await newTab.close();
  await mon.assertClean();
});

test("2. Dangerous link schemes blocked; safe https:/mailto: links enforce noopener noreferrer", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  const res = await openFixture(page, "02-dangerous-links.epub");
  expect(res.thrown).toBe("");

  const links = await page.evaluate(() => {
    const story = document.getElementById("reader").shadowRoot.getElementById("story");
    return [...story.querySelectorAll("a")].map((a) => ({
      href: a.getAttribute("href"),
      target: a.getAttribute("target"),
      rel: a.getAttribute("rel")
    }));
  });

  expect(links.map((l) => l.href)).toEqual(["https://example.com/safe", "mailto:reader@example.com"]);
  for (const l of links) {
    expect(l.target).toBe("_blank");
    expect(l.rel).toContain("noopener");
    expect(l.rel).toContain("noreferrer");
  }
  await mon.assertClean();
});

test("3. Remote image, CSS @import, remote font, tracking pixel, and YouTube produce ZERO outbound requests", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  const res = await openFixture(page, "03-remote-resources.epub");
  expect(res.thrown).toBe("");
  expect(res.imgSrc).toBe("");
  expect(res.storyHtml).not.toMatch(/evil\.example|url\(/i);

  const iframeCount = await page.evaluate(
    () => document.getElementById("reader").shadowRoot.querySelectorAll("iframe").length
  );
  expect(iframeCount).toBe(0);
  await mon.assertClean();
});

test("4. Zip bomb (ratio), lying ZIP header (streaming enforcement), and excessive entries rejected gracefully", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  const ratioRes = await openFixture(page, "04a-zip-bomb-ratio.epub", { expectError: true });
  expect(ratioRes.thrown).toMatch(/compression limits|too large/i);

  const lyingRes = await openFixture(page, "04c-lying-zip-header.epub", { expectError: true });
  expect(lyingRes.thrown).toMatch(/compression limits|too large/i);

  const entriesRes = await openFixture(page, "04b-excessive-entries.epub", { expectError: true });
  expect(entriesRes.thrown).toMatch(/too many files/i);

  await mon.assertClean();
});

test("5. Path traversal (../../, backslash, absolute, drive-letter) rejected gracefully", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  for (const f of [
    "05-path-traversal.epub",
    "05b-traversal-backslash.epub",
    "05c-traversal-absolute.epub",
    "05d-traversal-drive.epub"
  ]) {
    const res = await openFixture(page, f, { expectError: true });
    expect(res.thrown, `${f} must be rejected`).toMatch(/invalid file path/i);
  }
  await mon.assertClean();
});

test("6. XXE in container.xml & OPF and Billion Laughs entity expansion rejected", async ({ page }) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  for (const f of ["06a-xxe-container.epub", "06b-xxe-opf.epub", "06c-billion-laughs.epub"]) {
    const res = await openFixture(page, f, { expectError: true });
    expect(res.thrown, `${f} must be rejected`).toMatch(/disallowed XML/i);
  }
  await mon.assertClean();
});

test("7. Malicious HTML in title, author, publisher, and TOC rendered as inert textContent", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  const res = await openFixture(page, "07-malicious-metadata.epub");
  expect(res.thrown).toBe("");
  expect(res.titleText).toContain("<img src=x onerror=");

  const domCheck = await page.evaluate(() => {
    const sr = document.getElementById("reader").shadowRoot;
    sr.getElementById("eb-toc-btn").click();
    const toc = sr.getElementById("eb-toc");
    return {
      titleHasTags: Boolean(sr.getElementById("readerTitle").querySelector("img, script, svg")),
      tocHasTags: Boolean(toc.querySelector("img, script, svg[onload]")),
      tocText: toc.textContent || ""
    };
  });
  expect(domCheck.titleHasTags).toBe(false);
  expect(domCheck.tocHasTags).toBe(false);
  expect(domCheck.tocText).toContain("TOC XSS");
  await mon.assertClean();
});

test("8. Malicious annotation/highlight note text rendered safely without XSS", async ({ page }) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  await page.evaluate(() => {
    localStorage.setItem(
      "nb-epub:marks2:urn:uuid:sec-test-001:2",
      JSON.stringify({
        v: 2,
        byLang: {
          en: {
            bm: [],
            line: null,
            wm: [
              {
                id: "note1234",
                lang: "en",
                page: 1,
                block: 0,
                start: 0,
                end: 6,
                text: "Normal",
                occ: 0,
                color: "y",
                note: '<img src=x onerror=window.__pwned=true;alert(1)><script>window.__pwned=true</script>',
                ts: Date.now()
              }
            ]
          }
        }
      })
    );
  });

  await openFixture(page, "07-malicious-metadata.epub");
  const check = await page.evaluate(() => {
    const sr = document.getElementById("reader").shadowRoot;
    sr.getElementById("eb-toc-btn").click();
    const toc = sr.getElementById("eb-toc");
    return {
      hasInjected: Boolean(toc.querySelector("img, script")),
      text: toc.textContent || ""
    };
  });
  expect(check.hasInjected).toBe(false);
  expect(check.text).toContain("<img src=x onerror=");
  await mon.assertClean();
});

test("9. Forged postMessage from wrong origin or wrong source is ignored", async ({ page }) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  await openFixture(page, "07-malicious-metadata.epub", {
    config: { allowedOrigins: [baseUrl], trustedMessageSource: null }
  });

  const result = await page.evaluate(() => {
    const reader = document.getElementById("reader");
    const sr = reader.shadowRoot;
    const beforeTheme = reader.dataset.theme;

    // Forged wrong-origin MessageEvent
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://evil.example",
        source: window,
        data: { type: "nb-epub-reader", action: "setTheme", theme: beforeTheme === "dark" ? "light" : "dark" }
      })
    );
    // Forged null-source MessageEvent
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: location.origin,
        source: null,
        data: { type: "nb-epub-reader", action: "close" }
      })
    );
    return {
      afterTheme: reader.dataset.theme,
      beforeTheme,
      stillOpen: sr.getElementById("reader-container").style.display === "flex"
    };
  });

  expect(result.afterTheme).toBe(result.beforeTheme);
  expect(result.stillOpen).toBe(true);
  await mon.assertClean();
});

test("10. Tampered localStorage (bad JSON, __proto__, constructor, huge values, invalid theme) handled safely", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  await page.evaluate(() => {
    localStorage.setItem("nb-epub:theme", '<script>window.__pwned=true</script>');
    localStorage.setItem("nb-epub:fs", "9999999");
    localStorage.setItem("nb-epub:ov", "{broken json");
    localStorage.setItem("nb-epub:pos:urn:uuid:sec-test-001", "i999999");
    localStorage.setItem(
      "nb-epub:marks2:urn:uuid:sec-test-001:2",
      '{"v":2,"byLang":{"__proto__":{"polluted":true},"constructor":{"bm":[0]},"en":{"bm":["bad",-1,9999],"wm":"not-array"}}}'
    );
  });

  await page.reload();
  await openFixture(page, "07-malicious-metadata.epub");

  const check = await page.evaluate(() => ({
    polluted: ({}).polluted,
    theme: document.getElementById("reader").dataset.theme
  }));
  expect(check.polluted).toBeUndefined();
  expect(["dark", "light"]).toContain(check.theme);
  await mon.assertClean();
});

test("11. 2000 spine items and deeply nested HTML (depth > 64) load cleanly without crash", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  const deepRes = await openFixture(page, "08-deep-nesting.epub");
  expect(deepRes.thrown).toBe("");
  expect(deepRes.storyText).toContain("Top text");

  const spineRes = await openFixture(page, "09-many-spine-items.epub");
  expect(spineRes.thrown).toBe("");
  expect(spineRes.storyText).toContain("Spine item 0");

  await mon.assertClean();
});

test("12. Empirical CSP: minimal host CSP and strict dedicated-page CSP have ZERO securitypolicyviolation events", async ({
  page
}) => {
  // Test A: Minimal host CSP
  const monMin = attachSecurityMonitors(page);
  await monMin.installCspListener();
  await page.goto(`${baseUrl}/minimal-csp`);
  const minRes = await openFixture(page, "01-xss-chapter.epub");
  expect(minRes.thrown).toBe("");
  expect(minRes.storyText).toContain("Safe paragraph text.");
  const minViolations = await page.evaluate(() => window.__cspViolations);
  expect(minViolations, "Zero CSP violations under minimal host CSP").toEqual([]);
  await monMin.assertClean();

  // Test B: Strict dedicated-page CSP
  const monStrict = attachSecurityMonitors(page);
  await page.goto(`${baseUrl}/strict-csp`);
  const strictRes = await openFixture(page, "01-xss-chapter.epub");
  expect(strictRes.thrown).toBe("");
  expect(strictRes.storyText).toContain("Safe paragraph text.");
  const strictViolations = await page.evaluate(() => window.__cspViolations);
  expect(strictViolations, "Zero CSP violations under strict dedicated-page CSP").toEqual([]);
  await monStrict.assertClean();
});

test("13. YouTube mode: allowYoutube=false produces zero iframes/requests; allowYoutube=true enforces minimal sandbox", async ({
  page
}) => {
  // Default: allowYoutube = false
  const monOff = attachSecurityMonitors(page);
  await page.goto(baseUrl);
  await openFixture(page, "10-youtube-embed.epub");
  const offFrames = await page.evaluate(
    () => document.getElementById("reader").shadowRoot.querySelectorAll("iframe").length
  );
  expect(offFrames).toBe(0);
  await monOff.assertClean();

  // Opt-in: allowYoutube = true (intercept youtube-nocookie.com so test stays offline)
  await page.route("https://www.youtube-nocookie.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>YT Mock</body></html>" })
  );
  const monOn = attachSecurityMonitors(page, { allowYoutubeIntercept: true });
  await page.goto(baseUrl);
  await openFixture(page, "10-youtube-embed.epub", { config: { allowYoutube: true } });

  const frameAttrs = await page.evaluate(() => {
    const fr = document.getElementById("reader").shadowRoot.querySelector("iframe");
    if (!fr) return null;
    return {
      src: fr.getAttribute("src"),
      sandbox: fr.getAttribute("sandbox"),
      referrerPolicy: fr.getAttribute("referrerpolicy"),
      allow: fr.getAttribute("allow"),
      loading: fr.getAttribute("loading")
    };
  });

  expect(frameAttrs).not.toBeNull();
  expect(frameAttrs.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0&playsinline=1");
  expect(frameAttrs.sandbox).toBe("allow-scripts allow-presentation allow-popups");
  expect(frameAttrs.sandbox).not.toContain("allow-same-origin");
  expect(frameAttrs.sandbox).not.toContain("allow-popups-to-escape-sandbox");
  expect(frameAttrs.sandbox).not.toContain("allow-top-navigation");
  expect(frameAttrs.referrerPolicy).toBe("no-referrer");
  expect(frameAttrs.allow).not.toMatch(/camera|microphone|geolocation/i);
  expect(frameAttrs.loading).toBe("lazy");
  await monOn.assertClean();
});

test("14. Mobile CPU throttling: near-limit / bomb EPUB fails gracefully without freezing", async ({
  page,
  context
}) => {
  const mon = attachSecurityMonitors(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });

  await page.goto(baseUrl);
  const t0 = Date.now();
  const res = await openFixture(page, "04c-lying-zip-header.epub", { expectError: true });
  const elapsed = Date.now() - t0;

  expect(res.thrown).toMatch(/compression limits|too large/i);
  expect(elapsed).toBeLessThan(10_000);
  // Page remains responsive after rejection
  const alive = await page.evaluate(() => 1 + 1);
  expect(alive).toBe(2);

  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await mon.assertClean();
});

test("15. Mount/destroy 50x leak test: Shadow DOM emptied, blob URLs revoked, DOM nodes bounded", async ({
  page
}) => {
  const mon = attachSecurityMonitors(page);
  await page.goto(baseUrl);

  const stats = await page.evaluate(async () => {
    await customElements.whenDefined("nb-epub-reader");
    const origCreate = URL.createObjectURL.bind(URL);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    let created = 0;
    let revoked = 0;
    URL.createObjectURL = (b) => {
      created++;
      return origCreate(b);
    };
    URL.revokeObjectURL = (u) => {
      revoked++;
      return origRevoke(u);
    };

    const existing = document.getElementById("reader");
    if (existing) existing.remove();

    for (let i = 0; i < 50; i++) {
      const el = document.createElement("nb-epub-reader");
      document.body.appendChild(el);
      if (i % 10 === 0) {
        await el.loadFromUrl("/books/01-xss-chapter.epub");
      }
      el.destroy();
      const shadowChildrenAfterDestroy = el.shadowRoot.childNodes.length;
      if (shadowChildrenAfterDestroy !== 0) {
        throw new Error("Shadow DOM was not emptied on destroy()");
      }
      el.remove();
    }

    return {
      created,
      revoked,
      bodyChildren: document.body.children.length
    };
  });

  expect(stats.created).toBeGreaterThan(0);
  expect(stats.revoked).toBeGreaterThanOrEqual(stats.created);
  expect(stats.bodyChildren).toBe(0);
  await mon.assertClean();
});
