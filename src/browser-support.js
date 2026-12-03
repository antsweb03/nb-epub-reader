export function checkBrowserSupport() {
  const ok =
    typeof customElements !== "undefined" &&
    typeof CSSStyleSheet !== "undefined" &&
    typeof DecompressionStream === "function" &&
    typeof crypto !== "undefined" &&
    !!crypto.subtle;
  return {
    ok,
    message: ok
      ? ""
      : "Please update your browser to read this book. Chrome 103+, Edge 103+, Firefox 113+, or Safari 16.4+ is required."
  };
}
