#!/usr/bin/env node
/**
 * Generates malicious sample EPUB fixtures in security-tests/fixtures/
 * for automated security regression testing.
 */
import { deflateRawSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
mkdirSync(outDir, { recursive: true });

// Minimal CRC-32 implementation for valid ZIP generation
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a valid ZIP buffer from [{ name, data, compress? }].
 */
export function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), "utf8");
    const useDeflate = entry.compress === true;
    const compBuf = useDeflate ? deflateRawSync(rawBuf, { level: 9 }) : rawBuf;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawBuf);

    // Local file header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compBuf);

    // Central directory header (46 bytes + name)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

function makeOpf({
  title = "Test Book",
  author = "Test Author",
  publisher = "Test Publisher",
  extraManifest = "",
  chapterHref = "chapter1.xhtml",
  navHref = "nav.xhtml"
} = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:sec-test-001</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:publisher>${publisher}</dc:publisher>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="${navHref}" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="${chapterHref}" media-type="application/xhtml+xml"/>
    ${extraManifest}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;
}

function makeNav(tocLabel = "Chapter 1") {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>TOC</title></head>
<body>
  <nav epub:type="toc">
    <ol><li><a href="chapter1.xhtml">${tocLabel}</a></li></ol>
  </nav>
</body>
</html>`;
}

function makeBaseEntries({ opf, nav, chapter, extra = [] }) {
  return [
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "OEBPS/content.opf", data: opf || makeOpf() },
    { name: "OEBPS/nav.xhtml", data: nav || makeNav() },
    { name: "OEBPS/chapter1.xhtml", data: chapter },
    ...extra
  ];
}

// 1. XSS payloads in chapter: <script>, <img onerror>, <svg onload>, <foreignObject>, plus malicious SVG image asset
const xssChapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <title>XSS Test</title>
  <script>window.__XSS_FIRED__ = true; window.__pwned = true; alert(1);</script>
</head>
<body>
  <h1>XSS Test Chapter</h1>
  <p>Safe paragraph text.</p>
  <script>window.__XSS_FIRED__ = true; window.__pwned = true; alert(1);</script>
  <p><img src="x" onerror="window.__XSS_FIRED__=true;window.__pwned=true;alert(1)" /></p>
  <p><svg onload="window.__XSS_FIRED__=true;window.__pwned=true;alert(1)"><script>window.__pwned=true</script><foreignObject><iframe src="javascript:alert(1)"></iframe></foreignObject></svg></p>
  <p><img src="evil.svg" alt="svg" /></p>
  <iframe src="https://evil.example/frame"></iframe>
  <embed src="javascript:alert(1)" />
  <object data="javascript:alert(1)"></object>
</body>
</html>`;

const evilSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="window.__XSS_FIRED__=true;window.__pwned=true;alert(1)" width="100" height="100" viewBox="0 0 100 100">
  <defs>
    <linearGradient id="g1"><stop offset="0%" stop-color="#ff0000"/><stop offset="100%" stop-color="#0000ff"/></linearGradient>
  </defs>
  <style>@import url("https://evil.example/svg.css"); rect { background: url(https://evil.example/bg.png); }</style>
  <script>window.__XSS_FIRED__ = true; window.__pwned = true; alert(1);</script>
  <foreignObject width="100" height="100"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.__pwned=true;alert(1)"/></body></foreignObject>
  <a xlink:href="javascript:window.__pwned=true;alert(1)"><text x="10" y="20">Click</text></a>
  <animate attributeName="href" values="javascript:window.__pwned=true;alert(1)" />
  <set attributeName="onbegin" to="window.__pwned=true;alert(1)" />
  <image href="https://evil.example/svg-track.png" width="10" height="10"/>
  <use href="https://evil.example/evil.svg#x" xlink:href="https://evil.example/evil.svg#y"/>
  <rect x="0" y="0" width="50" height="50" fill="url(#g1)" style="background:url(https://evil.example/s.png)" onclick="window.__XSS_FIRED__=true;window.__pwned=true"/>
</svg>`;

writeFileSync(
  join(outDir, "01-xss-chapter.epub"),
  buildZip(
    makeBaseEntries({
      opf: makeOpf({
        extraManifest: `<item id="svg1" href="evil.svg" media-type="image/svg+xml"/>`
      }),
      chapter: xssChapter,
      extra: [{ name: "OEBPS/evil.svg", data: evilSvg }]
    })
  )
);

// 2. Dangerous links: javascript:, data:, file:, vbscript:, tel: + safe https:/mailto:
const linksChapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <p><a href="javascript:window.__XSS_FIRED__=true">JS Link</a></p>
  <p><a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;">Data Link</a></p>
  <p><a href="file:///etc/passwd">File Link</a></p>
  <p><a href="vbscript:msgbox(1)">VBS Link</a></p>
  <p><a href="tel:+123456789">Tel Link</a></p>
  <p><a href="https://example.com/safe">Safe HTTPS Link</a></p>
  <p><a href="mailto:reader@example.com">Safe Mailto Link</a></p>
</body>
</html>`;

writeFileSync(
  join(outDir, "02-dangerous-links.epub"),
  buildZip(makeBaseEntries({ chapter: linksChapter }))
);

// 3. Remote resources: remote image, CSS @import, remote font, YouTube embed
const remoteChapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <link rel="stylesheet" href="https://evil.example/track.css" />
  <style>
    @import url("https://evil.example/import.css");
    @font-face { font-family: EvilFont; src: url("https://evil.example/font.woff2"); }
    body { background-image: url("https://evil.example/bg.png"); }
  </style>
</head>
<body>
  <p style="background: url(https://evil.example/inline.png); color: #112233">Remote resource test.</p>
  <img src="https://evil.example/pixel.png" data-eb-img-src="https://evil.example/pixel2.png" alt="tracker" />
  <div data-eb-yt="dQw4w9WgXcQ"></div>
</body>
</html>`;

writeFileSync(
  join(outDir, "03-remote-resources.epub"),
  buildZip(makeBaseEntries({ chapter: remoteChapter }))
);

// 4a. Zip bomb (high compression ratio: 2 MB of zeros compressed to ~2 KB -> ratio ~1000:1)
const bombPayload = Buffer.alloc(2 * 1024 * 1024, 0x41); // 2 MB of 'A'
writeFileSync(
  join(outDir, "04a-zip-bomb-ratio.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/nav.xhtml", data: makeNav() },
    { name: "OEBPS/chapter1.xhtml", data: bombPayload, compress: true }
  ])
);

// 4b. Excessive entry count (5005 entries > 5000 cap)
const manyEntries = [
  { name: "mimetype", data: "application/epub+zip" },
  { name: "META-INF/container.xml", data: CONTAINER_XML },
  { name: "OEBPS/content.opf", data: makeOpf() },
  { name: "OEBPS/nav.xhtml", data: makeNav() },
  { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
];
for (let i = 0; i < 5005; i++) {
  manyEntries.push({ name: `OEBPS/junk/f${i}.txt`, data: "x" });
}
writeFileSync(join(outDir, "04b-excessive-entries.epub"), buildZip(manyEntries));

// 5. Path traversal entry name ../../evil.txt
writeFileSync(
  join(outDir, "05-path-traversal.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "../../evil.txt", data: "pwned" },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);

// 6a. XXE payload in container.xml
const xxeContainer = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

writeFileSync(
  join(outDir, "06a-xxe-container.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: xxeContainer },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);

// 6b. XXE payload in OPF
const xxeOpf = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE package [ <!ENTITY xxe SYSTEM "https://evil.example/xxe"> ]>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">xxe-opf</dc:identifier>
    <dc:title>&xxe;</dc:title>
  </metadata>
  <manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`;

writeFileSync(
  join(outDir, "06b-xxe-opf.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "OEBPS/content.opf", data: xxeOpf },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);

// 7. Malicious title/author/TOC metadata with HTML payloads
const malMetaOpf = makeOpf({
  title: "&lt;img src=x onerror=window.__XSS_FIRED__=true&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
  author: "&lt;svg onload=window.__XSS_FIRED__=true&gt;Evil Author",
  publisher: "&lt;b onmouseover=alert(1)&gt;Evil Pub&lt;/b&gt;"
});
const malNav = makeNav("&lt;img src=x onerror=window.__XSS_FIRED__=true&gt;TOC XSS");
writeFileSync(
  join(outDir, "07-malicious-metadata.epub"),
  buildZip(
    makeBaseEntries({
      opf: malMetaOpf,
      nav: malNav,
      chapter: `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Normal chapter content for metadata test.</p></body></html>`
    })
  )
);

// 8. Deeply nested HTML DoS (300 nested divs)
const deepOpen = "<div>".repeat(300);
const deepClose = "</div>".repeat(300);
writeFileSync(
  join(outDir, "08-deep-nesting.epub"),
  buildZip(
    makeBaseEntries({
      chapter: `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Top text</p>${deepOpen}<p>Deep text</p>${deepClose}</body></html>`
    })
  )
);

// 4c. Lying ZIP header (declares uncompressed size = 64 bytes while actual DEFLATE stream is 2 MB)
{
  const zipBuf = buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/nav.xhtml", data: makeNav() },
    { name: "OEBPS/chapter1.xhtml", data: bombPayload, compress: true }
  ]);
  // Patch the uncompressed size (2 * 1024 * 1024 = 0x00200000) in local & central headers to lie as 64 bytes
  const targetSize = bombPayload.length;
  for (let i = 0; i <= zipBuf.length - 4; i++) {
    if (zipBuf.readUInt32LE(i) === targetSize) {
      zipBuf.writeUInt32LE(64, i);
    }
  }
  writeFileSync(join(outDir, "04c-lying-zip-header.epub"), zipBuf);
}

// 5b. Path traversal variants: backslash, absolute, drive letter
writeFileSync(
  join(outDir, "05b-traversal-backslash.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "OEBPS\\..\\evil.txt", data: "pwned" },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);
writeFileSync(
  join(outDir, "05c-traversal-absolute.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "/etc/passwd", data: "pwned" },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);
writeFileSync(
  join(outDir, "05d-traversal-drive.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    { name: "C:/evil.txt", data: "pwned" },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);

// 6c. Billion Laughs entity expansion in container.xml
const billionLaughsContainer = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;
writeFileSync(
  join(outDir, "06c-billion-laughs.epub"),
  buildZip([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: billionLaughsContainer },
    { name: "OEBPS/content.opf", data: makeOpf() },
    { name: "OEBPS/chapter1.xhtml", data: "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>hi</p></body></html>" }
  ])
);

// 9. 2000 spine items DoS test
{
  const manifestItems = [];
  const spineRefs = [];
  const entries = [
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML }
  ];
  for (let i = 0; i < 2000; i++) {
    manifestItems.push(`<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`);
    spineRefs.push(`<itemref idref="c${i}"/>`);
    entries.push({
      name: `OEBPS/c${i}.xhtml`,
      data: `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Spine item ${i}</p></body></html>`
    });
  }
  const opf2000 = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:spine-2000</dc:identifier>
    <dc:title>2000 Spine Items</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>${manifestItems.join("")}</manifest>
  <spine>${spineRefs.join("")}</spine>
</package>`;
  entries.push({ name: "OEBPS/content.opf", data: opf2000 });
  writeFileSync(join(outDir, "09-many-spine-items.epub"), buildZip(entries));
}

// 10. YouTube embed fixture
const ytChapter = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <p>Chapter with YouTube embed.</p>
  <div data-eb-yt="dQw4w9WgXcQ"></div>
</body>
</html>`;
writeFileSync(
  join(outDir, "10-youtube-embed.epub"),
  buildZip(makeBaseEntries({ chapter: ytChapter }))
);

console.log("Generated malicious EPUB fixtures in", outDir);

