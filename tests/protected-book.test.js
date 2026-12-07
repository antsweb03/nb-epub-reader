import { describe, it, expect } from "vitest";
import { webcrypto } from "node:crypto";
import {
  encryptProtectedBook,
  decryptProtectedBook,
  isProtectedBook,
  keyToHex
} from "../src/core/protected-book.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

describe("protected-book (.nbe AES-256-GCM)", () => {
  it("round-trips binary payload with raw and hex keys", async () => {
    const sample = new TextEncoder().encode("PK\x03\x04-fake-epub-bytes-" + "x".repeat(2000));
    const { bytes, key } = await encryptProtectedBook(sample);
    expect(isProtectedBook(bytes)).toBe(true);
    expect(isProtectedBook(sample)).toBe(false);
    const plain = await decryptProtectedBook(bytes, key);
    expect(plain).toEqual(sample);
    const plainHex = await decryptProtectedBook(bytes, keyToHex(key));
    expect(plainHex).toEqual(sample);
  });

  it("uses a unique 12-byte random IV for every encryption with the same key", async () => {
    const sample = new TextEncoder().encode("same plaintext");
    const key = webcrypto.getRandomValues(new Uint8Array(32));
    const a = await encryptProtectedBook(sample, key);
    const b = await encryptProtectedBook(sample, key);
    const ivA = a.bytes.subarray(4, 16);
    const ivB = b.bytes.subarray(4, 16);
    expect(ivA).not.toEqual(ivB);
  });

  it("rejects wrong key with a generic error", async () => {
    const sample = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const { bytes } = await encryptProtectedBook(sample);
    const bad = webcrypto.getRandomValues(new Uint8Array(32));
    await expect(decryptProtectedBook(bytes, bad)).rejects.toThrow(/Could not open/i);
  });

  it("rejects tampered ciphertext (GCM auth tag verification)", async () => {
    const sample = new TextEncoder().encode("sensitive epub payload");
    const { bytes, key } = await encryptProtectedBook(sample);
    const tampered = new Uint8Array(bytes);
    tampered[tampered.length - 5] ^= 0xff;
    await expect(decryptProtectedBook(tampered, key)).rejects.toThrow(/Could not open/i);
  });

  it("rejects truncated .nbe file", async () => {
    const sample = new TextEncoder().encode("truncated test");
    const { bytes, key } = await encryptProtectedBook(sample);
    const truncated = bytes.subarray(0, 20); // shorter than magic(4)+iv(12)+tag(16)
    expect(isProtectedBook(truncated)).toBe(false);
    await expect(decryptProtectedBook(truncated, key)).rejects.toThrow(/Could not open/i);
  });
});
