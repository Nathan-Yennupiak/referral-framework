// SHA-256 and Ed25519 (RFC 8032), from the audited, dependency-free @noble libraries.
// Ed25519 signatures are deterministic: the same key and message always give the same signature.

import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, fromBase64Url, toBase64Url } from "./bytes.ts";

// @noble/ed25519 v3 needs a synchronous SHA-512 to offer synchronous sign/verify.
ed.hashes.sha512 = sha512;

/** SHA-256 of bytes, as lowercase hex. */
export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

/** The Ed25519 public key (base64url) of a 32-byte private key seed. */
export function publicKeyOf(privateKey: Uint8Array): string {
  return toBase64Url(ed.getPublicKey(privateKey));
}

/** Sign a message; returns the 64-byte signature as base64url. */
export function signMessage(privateKey: Uint8Array, message: Uint8Array): string {
  return toBase64Url(ed.sign(message, privateKey));
}

/**
 * Verify an Ed25519 signature. Returns false (never throws) for a malformed key or signature,
 * so a caller cannot mistake a parsing error for a valid signature.
 */
export function verifyMessage(publicKeyB64: string, message: Uint8Array, signatureB64: string): boolean {
  try {
    const pub = fromBase64Url(publicKeyB64);
    const sig = fromBase64Url(signatureB64);
    if (pub.length !== 32 || sig.length !== 64) return false;
    // Strict RFC 8032 verification (not the library's default ZIP-215 rules): rejects non-canonical
    // encodings, so one event cannot have two different valid signature byte strings.
    return ed.verify(sig, message, pub, { zip215: false });
  } catch {
    return false;
  }
}
