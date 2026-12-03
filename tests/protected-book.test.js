import { describe, it, expect } from "vitest";
import { webcrypto } from "node:crypto";
import {
  encryptProtectedBook,
  decryptProtectedBook,
  isProtectedBook,
  keyToHex
} from "../src/core/protected-book.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

describe("protected-book", () => {
  it("round-trips binary payload", async () => {
    const sample = new TextEncoder().encode("PK\x03\x04-fake-epub-bytes-" + "x".repeat(2000));
    const { bytes, key } = await encryptProtectedBook(sample);
    expect(isProtectedBook(bytes)).toBe(true);
    expect(isProtectedBook(sample)).toBe(false);
    const plain = await decryptProtectedBook(bytes, key);
    expect(plain).toEqual(sample);
    const plainHex = await decryptProtectedBook(bytes, keyToHex(key));
    expect(plainHex).toEqual(sample);
  });

  it("rejects wrong key", async () => {
    const sample = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const { bytes } = await encryptProtectedBook(sample);
    const bad = webcrypto.getRandomValues(new Uint8Array(32));
    await expect(decryptProtectedBook(bytes, bad)).rejects.toThrow(/key/i);
  });
});
