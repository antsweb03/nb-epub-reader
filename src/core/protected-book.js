/**
 * Encrypt/decrypt NB-EPUB-Reader `.nbe` containers (AES-256-GCM).
 * Format: MAGIC "NBE1" (4) | unique random IV (12) | AES-256-GCM ciphertext+tag
 *
 * Security model:
 * - Encrypts book bytes in transit/at rest; the decryption key is delivered to the authorized client.
 * - Because decryption happens in the browser, this is casual-download deterrence / obfuscation, NOT DRM.
 * - Real access control lives server-side (authenticated sessions, short-lived signed URLs,
 *   Cache-Control: no-store, never embedding keys in cacheable HTML, optional per-user watermark).
 */
const MAGIC = new TextEncoder().encode("NBE1");

export function isProtectedBook(bytes) {
  const u8 = toU8(bytes);
  if (u8.length < 4 + 12 + 16) return false;
  for (let i = 0; i < 4; i++) if (u8[i] !== MAGIC[i]) return false;
  return true;
}

export async function decryptProtectedBook(bytes, keyInput) {
  const u8 = toU8(bytes);
  if (!isProtectedBook(u8)) {
    throw new Error("Could not open this encrypted book.");
  }
  const keyBytes = await keyToBytes(keyInput);
  if (keyBytes.length !== 32) {
    throw new Error("Could not open this encrypted book.");
  }
  const iv = u8.subarray(4, 16);
  const data = u8.subarray(16);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  } catch {
    throw new Error("Could not open this encrypted book.");
  }
  return new Uint8Array(plain);
}

export async function encryptProtectedBook(epubBytes, keyBytes) {
  const plain = toU8(epubBytes);
  const keyRaw = keyBytes ? toU8(keyBytes) : crypto.getRandomValues(new Uint8Array(32));
  if (keyRaw.length !== 32) throw new Error("AES-256 key must be 32 bytes.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    "raw",
    keyRaw,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const out = new Uint8Array(4 + 12 + cipher.length);
  out.set(MAGIC, 0);
  out.set(iv, 4);
  out.set(cipher, 16);
  return { bytes: out, key: keyRaw };
}

function toU8(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new Error("Invalid binary data.");
}

async function keyToBytes(keyInput) {
  if (keyInput instanceof Uint8Array) return keyInput;
  if (keyInput instanceof ArrayBuffer) return new Uint8Array(keyInput);
  const s = String(keyInput || "").trim();
  if (!s) throw new Error("Missing book key.");
  // hex
  if (/^[0-9a-fA-F]{64}$/.test(s)) {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  // base64 / base64url
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? b64 : b64 + "=".repeat(4 - (b64.length % 4));
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function keyToHex(keyBytes) {
  return [...toU8(keyBytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function keyToBase64Url(keyBytes) {
  let s = "";
  for (const b of toU8(keyBytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
