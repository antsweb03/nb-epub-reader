// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReader } from "../src/core/create-reader.js";
import { createConfig } from "../src/config.js";
import { readerTemplate } from "../src/ui/template.js";

function mount() {
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.appendChild(readerTemplate());
  document.body.appendChild(host);
  const api = createReader({ root: shadow, host, config: createConfig() });
  return { shadow, api };
}

describe("EPUB text colors", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("keeps inline, class, and font colors from the book", async () => {
    const buf = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/color-text.epub"));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const { shadow, api } = mount();
    await api.loadBookFromFile({
      name: "sample.epub",
      size: ab.byteLength,
      async arrayBuffer() { return ab; }
    });
    let guard = 0;
    while (api.pageIndex === 0 && api.book?.pages?.[0]?.info && guard++ < 6) {
      shadow.getElementById("next").click();
    }
    const page = api.book.pages.find((p) => (p.html || "").includes("crimson"));
    expect(page, api.book.pages.map((p) => p.html).join("\n---\n")).toBeTruthy();
    expect(page.html).toMatch(/color:#dc143c/);
    expect(page.html).toMatch(/color:#0b7a3b/);
    expect(page.html).toMatch(/color:#005ab4/);
    expect(page.html).toMatch(/background-color:#fff3bf/);
    expect(page.html).toMatch(/color:#c2410c/);
    api.destroy();
  });
});
