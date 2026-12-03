const HREF =
  "https://fonts.googleapis.com/css2?family=Noto+Sans+Sinhala:wght@400;600;700&family=Noto+Serif+Sinhala:wght@400;600;700&display=swap";

export function ensureFonts() {
  if (typeof document === "undefined") return;
  if (document.querySelector(`link[data-nb-epub-fonts="1"]`)) return;
  const pre = document.createElement("link");
  pre.rel = "preconnect";
  pre.href = "https://fonts.googleapis.com";
  pre.setAttribute("data-nb-epub-fonts", "1");
  document.head.appendChild(pre);
  const pre2 = document.createElement("link");
  pre2.rel = "preconnect";
  pre2.href = "https://fonts.gstatic.com";
  pre2.crossOrigin = "";
  pre2.setAttribute("data-nb-epub-fonts", "1");
  document.head.appendChild(pre2);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = HREF;
  link.setAttribute("data-nb-epub-fonts", "1");
  document.head.appendChild(link);
}
